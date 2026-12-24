/**
 * Admin Boss / Operator AI + Dynamic Live Skill Loader Service
 *
 * Allows verified league admins to operate the tournament from Bot DM in plain natural language:
 * - Dynamic Live Skills (`ai_skills` table): add, list, toggle, delete skills without code deploys
 * - Match Score & Technical Win updates (`set_match_score`)
 * - Round Control (`next_round`, `lock_round`, `unlock_round`)
 * - Channel Post Writer in learned Ilyos style (`channel_post`)
 * - Penalty Deduction (`deduct_penalty`) & Slot Vacating (`vacate_slot`)
 * - Knowledge Base & Learning triggers (`add_knowledge`, `delete_knowledge`, `analyze_style`, `run_learning`)
 *
 * SAFETY:
 * - STRICTLY Admin-only (checked at planning AND execution)
 * - Every mutating / channel-publishing action requires explicit `✅ Tasdiqlash` / `❌ Bekor qilish`
 * - Zero VIP prices ever output; every write triggers `scheduleNeonSync` + cache invalidation
 */
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');
const { escapeHtml, getBotInstance, sendTelegramNotification } = require('./botNotifier');
const { scheduleNeonSync } = require('./neonSync');
const { callGeminiGenerateContent, GEMINI_MODEL_CHAIN } = require('./geminiClient');
const { broadcast, broadcastMatchEvent } = require('./websocket');
const { vacateLeagueSlot } = require('./slotService');
const { checkAndAdvanceRound } = require('./roundManager');
const { calculateStandings } = require('./fixtureGenerator');
const {
  updateTrustScore,
  getPlayoffAnalysisContext,
  detectPlayoffAnalysisIntent
} = require('./aiAnalyticsService');

const BOSS_ACTION_TTL_MS = 15 * 60 * 1000;
const BOSS_MEMORY_TTL_MS = 30 * 60 * 1000;
const BOSS_MAX_HISTORY = 6;
const adminBossMemory = new Map(); // adminId -> { updatedAt, messages: [] }
const BOSS_FLASH_MODELS = [
  'gemini-2.5-flash',
  'gemini-flash-lite-latest',
  'gemini-3-flash-preview',
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-flash-latest'
];

// token -> { token, adminId, actionType, params, previewHtml, createdAt }
const pendingBossActions = new Map();

function prunePendingActions() {
  const now = Date.now();
  for (const [k, item] of pendingBossActions.entries()) {
    if (now - (item.createdAt || 0) > BOSS_ACTION_TTL_MS) {
      pendingBossActions.delete(k);
    }
  }
}

function createPendingAction(adminId, actionType, params, previewHtml) {
  prunePendingActions();
  const token = crypto.randomBytes(6).toString('hex');
  const record = {
    token,
    adminId: String(adminId),
    actionType,
    params: params || {},
    previewHtml,
    createdAt: Date.now()
  };
  pendingBossActions.set(token, record);
  return record;
}

function getPendingAction(token) {
  prunePendingActions();
  return pendingBossActions.get(String(token || '')) || null;
}

function cancelPendingAction(token, adminId) {
  const rec = getPendingAction(token);
  if (!rec) return { ok: false, message: 'So‘rov muddati tugagan yoki topilmadi.' };
  if (String(rec.adminId) !== String(adminId)) {
    return { ok: false, message: 'Bu amalni faqat uni yaratgan admin bekor qila oladi.' };
  }
  pendingBossActions.delete(rec.token);
  return { ok: true, actionType: rec.actionType };
}

function sanitizeNoVipPrice(text = '') {
  return String(text || '')
    .replace(/(10[\s\u00A0,.]?000|20[\s\u00A0,.]?000|29[\s\u00A0,.]?000|49[\s\u00A0,.]?000)\s*(so['’`]?m|som|uzs|kgs|руб)/gi, '(admin orqali)')
    .trim();
}

function getChannelHandle(database = db) {
  try {
    const row = database.prepare("SELECT value FROM system_settings WHERE key = 'sub_channel_id'").get();
    if (row && String(row.value || '').trim()) return String(row.value).trim();
  } catch (e) {}
  return config.requiredChannel || '@efootballleagueuz';
}

function safeInvalidateAiCache() {
  try {
    const { invalidateAiContextCache } = require('./supportAiService');
    if (typeof invalidateAiContextCache === 'function') invalidateAiContextCache();
  } catch (e) {}
}

/**
 * Detect whether an admin's Reply to a `#ticket` alert is actually an INTERNAL admin command
 * (e.g. "ovozini tashlab ber", "rasmini ko'rsat", "yozishmalarini tashla", "tarjima qil", "blokla")
 * that must NEVER be forwarded to the player!
 */
const ADMIN_INTERNAL_TICKET_CMD_REGEX = /(ovoz|golos|audio|voice|rasm|skrinshot|screenshot|photo|chat|yozishma|tarix|tarjima\s*qil|blokla|tashla|yubor\s*menga|menga\s*yubor|ko['‘’`]?rsat)/i;

function isAdminInternalTicketCommand(rawText = '') {
  const s = String(rawText || '').trim();
  if (!s) return false;
  return ADMIN_INTERNAL_TICKET_CMD_REGEX.test(s);
}

/**
 * Detect whether a private DM from an admin is an operational Boss AI / Skill command.
 */
function detectAdminBossIntent(rawText = '') {
  const s = String(rawText || '').trim();
  if (!s || s.length < 3) return false;

  const patterns = [
    // Dynamic live skill management
    /\b(yangi\s*skill|skill\s*qo['’`]?sh|ko['’`]?nikma\s*qo['’`]?sh|skill\s*yukla|skill\s*saqla|skillar(?:ni)?|skill\s*ro['’`]?yxat|skill\s*#?\d+|#\d+\s*skill|\d+\s*[-–]?\s*skill)/i,
    /^skill\s*:/i,
    // Knowledge base manual add / delete
    /\b(bilim\s*qo['’`]?sh|fakt\s*qo['’`]?sh|bilim\s*#?\d+\s*(?:ni\s*)?(?:o['’`]?chir|olib\s*tashla)|fakt\s*#?\d+\s*(?:ni\s*)?o['’`]?chir)/i,
    // Channel post generation & style analysis
    /\b(kanalga\s*(?:post|e['’`]?lon|xabar)|post\s*(?:yoz|tayyorla|chiqar)|e['’`]?lon\s*(?:yoz|tayyorla|chiqar)|kanal\s*uslubi(?:ni)?|ilyos\s*uslubi|kunlik\s*(?:tahlil|o['’`]?rganish)(?:ni)?\s*(?:ishga\s*tushir|boshla|yurit))/i,
    // Round control (open/close/advance)
    /\b([a-f]\s*liga(?:ni|da|ning)?\s*(?:keyingi\s*tur|\d{1,2}\s*[-–]?\s*tur(?:ni|ini)?\s*(?:yop|och|qulfla))|keyingi\s*tur(?:ga|ni)\s*(?:o['’`]?tkaz|och)|turni\s*(?:yop|och|o['’`]?tkaz))/i,
    // Admin match score override / technical win
    /\b([a-f]\s*liga(?:da|ning)?\s+.*\d{1,2}\s*[:\-–]\s*\d{1,2}|hisob(?:ni|ini)?\s*(?:o['’`]?zgartir|yoz|qo['’`]?y|qil)|texnik\s*(?:g['’`]?alaba|mag['’`]?lubiyat|win)\s*(?:yoz|ber|qo['’`]?y|qil)|3\s*[:\-]\s*0\s*(?:yoz|ber|qo['’`]?y|qil))/i,
    // Penalty & vacate slot
    /\b(jarima\s*(?:ber|yoz|qo['’`]?y|ayir)|-\s*\d+\s*ochko\s*(?:ayir|ber|jarima)|slot(?:ni|ini)?\s*bo['’`]?shat|o['’`]?rnini\s*bo['’`]?shat|bo['’`]?shatib\s*qo['’`]?y|bo['’`]?shat\b)/i,
    // Ticket media retrieval (voice / photo / screenshot) — deterministic, never falls to LLM
    /(ovoz|golos|audio|voice|rasm|skrinshot|screenshot|photo).*(tashla|yubor|ber|ko['‘’`]?rsat|och|eshit|qani|olay)|(tashla|yubor|ko['‘’`]?rsat).*(ovoz|golos|audio|voice|rasm|skrinshot|screenshot|photo)|\b(ovozli\s*xabar(?:ni|ini)?|ovozini|golosini|rasmini|skrinshotini)\b/i,
    // Support chat history & recent tickets
    /(yozishma|chat(?:i|ini|lar|tarix)?|tarix|nima\s*(?:yoz|de|gaplash)|kimlar\s*(?:yoz|gaplash)|suhbat|oxirgi\s*murojaatlar|ochiq\s*murojaatlar|murojaatlar\s*ro['‘’`]?yxati)/i
  ];
  return patterns.some((re) => re.test(s));
}

function extractLeagueCode(text = '') {
  const m = String(text || '').match(/\b([A-F])\s*[-–]?\s*liga(?:da|ga|ni|ning|si)?\b/i);
  if (m) return m[1].toUpperCase();
  const m2 = String(text || '').match(/\bliga\s*([A-F])\b/i);
  if (m2) return m2[1].toUpperCase();
  return null;
}

function extractRoundNum(text = '') {
  const m = String(text || '').match(/(?:^|[^\d])(\d{1,2})\s*[-–]?\s*tur(?:da|ga|ni|ini|ning|i)?\b/i);
  if (m) {
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n >= 1 && n <= 60) return n;
  }
  return null;
}

function normalizeName(s = '') {
  return String(s || '')
    .toLowerCase()
    .replace(/['’`‘ʼ\-_.@]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function findLeagueByCode(database, code) {
  if (code) {
    const row = database.prepare("SELECT * FROM leagues WHERE UPPER(code) = ? AND status != 'completed' ORDER BY id DESC LIMIT 1").get(code.toUpperCase());
    if (row) return row;
  }
  return database.prepare("SELECT * FROM leagues WHERE status = 'active' ORDER BY id ASC LIMIT 1").get()
    || database.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id ASC LIMIT 1").get()
    || null;
}

/**
 * Find matching participant(s) inside a league (or across all active leagues) mentioned in admin text.
 */
function findParticipantsMentionedInText(database, rawText, leagueId = null) {
  const normText = normalizeName(rawText);
  const query = leagueId
    ? "SELECT p.*, l.code as league_code, l.name as league_name, l.current_round FROM participants p JOIN leagues l ON p.league_id = l.id WHERE p.league_id = ? AND p.status IN ('active','withdrawn','vacant')"
    : "SELECT p.*, l.code as league_code, l.name as league_name, l.current_round FROM participants p JOIN leagues l ON p.league_id = l.id WHERE l.status != 'completed' AND p.status IN ('active','withdrawn','vacant')";
  const rows = leagueId ? database.prepare(query).all(leagueId) : database.prepare(query).all();

  const matches = [];
  for (const p of rows) {
    const candidates = [
      p.club_name,
      p.username ? `@${p.username}` : '',
      p.username,
      p.player_name
    ].filter(Boolean);

    let bestIdx = -1;
    let bestLen = 0;
    for (const c of candidates) {
      const nc = normalizeName(c);
      if (nc.length < 3) continue;
      const idx = normText.indexOf(nc);
      if (idx !== -1 && (nc.length > bestLen || (nc.length === bestLen && idx < bestIdx))) {
        bestIdx = idx;
        bestLen = nc.length;
      }
    }
    if (bestIdx !== -1) {
      matches.push({ participant: p, index: bestIdx, matchLen: bestLen });
    }
  }

  matches.sort((a, b) => a.index - b.index || b.matchLen - a.matchLen);
  return matches;
}

/**
 * Parse a structured or semi-structured dynamic skill command deterministically first.
 */
function parseStructuredSkillInput(rawText = '') {
  const s = String(rawText || '').trim();
  const stripped = s
    .replace(/^\/skill\s*(?:add|yangi)?\s*/i, '')
    .replace(/^(?:yangi\s*skill\s*(?:qo['’`]?sh|yukla|saqla)?|skill\s*(?:qo['’`]?sh|yukla|saqla)|ko['’`]?nikma\s*qo['’`]?sh|shu\s*skillni\s*(?:qo['’`]?sh|yukla|saqla))[:\-\s]*/i, '')
    .replace(/^skill\s*:\s*/i, '')
    .trim();

  if (!stripped) return null;

  // Format A: "Nomi: ... | Qachon: ... | Qoida/Matn: ..." or newline-separated labeled fields
  const nameMatch = stripped.match(/(?:nomi|name|sarlavha)\s*[:\-]\s*([^\n|]+)/i);
  const triggerMatch = stripped.match(/(?:qachon|trigger|kalit|so['’`]?zlar|when)\s*[:\-]\s*([^\n|]+)/i);
  const instMatch = stripped.match(/(?:qoida|qoidalar|ko['’`]?rsatma|matn|javob|instructions?|vazifa)\s*[:\-]\s*([\s\S]+)/i);

  if (nameMatch && instMatch) {
    return {
      name: nameMatch[1].trim().slice(0, 100),
      trigger_hint: triggerMatch ? triggerMatch[1].trim().slice(0, 200) : '',
      instructions: instMatch[1].trim().slice(0, 2000)
    };
  }

  // Format B: pipe-separated "Name | trigger | instructions" or "Name | instructions"
  if (stripped.includes('|')) {
    const parts = stripped.split('|').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 3) {
      return {
        name: parts[0].slice(0, 100),
        trigger_hint: parts[1].slice(0, 200),
        instructions: parts.slice(2).join(' | ').slice(0, 2000)
      };
    }
    if (parts.length === 2) {
      return {
        name: parts[0].slice(0, 100),
        trigger_hint: '',
        instructions: parts[1].slice(0, 2000)
      };
    }
  }

  // Format C: "Title: detailed instructions..." (single colon separating short title from body)
  const colonIdx = stripped.indexOf(':');
  if (colonIdx > 2 && colonIdx <= 48 && stripped.length - colonIdx > 12) {
    return {
      name: stripped.slice(0, colonIdx).trim().slice(0, 100),
      trigger_hint: '',
      instructions: stripped.slice(colonIdx + 1).trim().slice(0, 2000)
    };
  }

  // Fallback: auto-derive concise title from first 4-5 words
  const words = stripped.split(/\s+/).filter(Boolean);
  const autoName = words.slice(0, Math.min(4, words.length)).join(' ').replace(/[,.;:!?]+$/, '');
  if (stripped.length >= 10) {
    return {
      name: autoName.slice(0, 80) || 'Maxsus Skill',
      trigger_hint: '',
      instructions: stripped.slice(0, 2000)
    };
  }
  return null;
}

/**
 * Use fast Flash Gemini to cleanly structure a natural-language skill description (with deterministic fallback).
 */
async function extractSkillWithGemini(rawText, options = {}) {
  const fallback = parseStructuredSkillInput(rawText);
  const apiKey = options.apiKey !== undefined ? options.apiKey : config.geminiApiKey;
  if (!apiKey || options.skipGemini) return fallback;

  // If already explicitly labeled (Nomi: ... | Qoida: ...), skip LLM for instant speed!
  if (/(?:nomi|name)\s*:/i.test(rawText) && /(?:qoida|ko['’`]?rsatma|instructions?)\s*:/i.test(rawText)) {
    return fallback;
  }

  try {
    const payload = {
      contents: [{
        role: 'user',
        parts: [{
          text: [
            `Admin EFOOTBALL SUPERLIGA botiga yangi AI skill (ko'nikma) qo'shmoqchi.`,
            `Quyidagi matndan aniq JSON ajrat: { "name": "qisqa aniq nom (2-5 so'z)", "trigger_hint": "qaysi mavzu/savollarda ishlasin (vergul bilan 3-6 kalit so'z)", "instructions": "AI qanday javob berishi kerakligi haqida aniq ko'rsatma" }.`,
            `VIP narxlarini HECH QACHON yozma.`,
            ``,
            `ADMIN MATNI: ${rawText}`
          ].join('\n')
        }]
      }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 512,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING' },
            trigger_hint: { type: 'STRING' },
            instructions: { type: 'STRING' }
          },
          required: ['name', 'trigger_hint', 'instructions']
        }
      }
    };
    const res = await callGeminiGenerateContent(payload, {
      apiKey,
      models: BOSS_FLASH_MODELS,
      thinkingBudget: 0,
      timeoutMs: 8000,
      recoveryRetries: 0,
      tag: 'BossSkillExtract',
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      silent: Boolean(options.silent)
    });
    const parsed = JSON.parse(res.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, ''));
    if (parsed && parsed.name && parsed.instructions) {
      return {
        name: sanitizeNoVipPrice(parsed.name).slice(0, 100),
        trigger_hint: sanitizeNoVipPrice(parsed.trigger_hint || '').slice(0, 200),
        instructions: sanitizeNoVipPrice(parsed.instructions).slice(0, 2000)
      };
    }
  } catch (e) {}
  return fallback;
}

/**
 * Draft a channel post matching the learned Ilyos writing style (`ai_channel_style_profile`).
 */
async function draftChannelPostInIlyosStyle(topicText, options = {}) {
  const database = options.dbRef || db;
  const styleProfile = typeof db.getChannelStyleProfile === 'function'
    ? db.getChannelStyleProfile(database)
    : '';
  const channelHandle = getChannelHandle(database);
  const cleanTopic = sanitizeNoVipPrice(
    String(topicText || '')
      .replace(/^(?:kanalga\s*(?:post|e['’`]?lon|xabar)\s*(?:yoz|tayyorla|chiqar)?|post\s*(?:yoz|tayyorla|chiqar)|e['’`]?lon\s*(?:yoz|tayyorla|chiqar))[:\-\s]*/i, '')
      .trim()
  );

  const fallbackPost =
    `🔥 <b>EFOOTBALL SUPERLIGA</b>\n\n` +
    `${escapeHtml(cleanTopic || 'Muhim yangilik!')}\n\n` +
    `${escapeHtml(channelHandle)}`;

  const apiKey = options.apiKey !== undefined ? options.apiKey : config.geminiApiKey;
  if (!apiKey || options.skipGemini || !cleanTopic) {
    return { postHtml: fallbackPost, usedStyle: Boolean(styleProfile), usedAi: false };
  }

  try {
    const styleSection = styleProfile
      ? `KANAL EGASI (ILYOS) YOZISH USLUBI (AYNAN SHU USLUBDA YOZ):\n${styleProfile}`
      : `USLUB: Qisqa, jonli, samimiy, o'zbekcha sport kanali uslubi, ortiqcha kirish gapisiz.`;

    const payload = {
      systemInstruction: {
        parts: [{
          text: [
            `Sen ${channelHandle} (EFOOTBALL SUPERLIGA) kanalining muallifi (Ilyos) uslubida post yozuvchi yordamchisan.`,
            styleSection,
            `QAT'IY QOIDALAR:`,
            `- Maksimal 550 belgi (qisqa va lo'nda).`,
            `- Faqat Telegram HTML (<b>, <i>) ishlat, Markdown (** / ###) ishlatma.`,
            `- VIP narxlarini HECH QACHON yozma.`,
            `- Oxirida ${channelHandle} imzosini qo'y.`
          ].join('\n')
        }]
      },
      contents: [{ role: 'user', parts: [{ text: `Shu mavzuda tayyor kanal posti yoz:\n${cleanTopic}` }] }],
      generationConfig: {
        temperature: 0.55,
        maxOutputTokens: 700
      }
    };

    const res = await callGeminiGenerateContent(payload, {
      apiKey,
      models: BOSS_FLASH_MODELS,
      thinkingBudget: 0,
      timeoutMs: 9000,
      recoveryRetries: 0,
      tag: 'BossChannelPost',
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      silent: Boolean(options.silent)
    });
    const clean = sanitizeNoVipPrice(
      String(res.text || '')
        .trim()
        .replace(/^```(?:html)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    );
    if (clean.length >= 20) {
      return { postHtml: clean.slice(0, 1200), usedStyle: Boolean(styleProfile), usedAi: true };
    }
  } catch (e) {}

  return { postHtml: fallbackPost, usedStyle: Boolean(styleProfile), usedAi: false };
}

/**
 * Plan an Admin Boss AI command.
 * Returns:
 *  - `{ handled: false }` if not a Boss command (caller falls back to regular AI)
 *  - `{ handled: true, requiresConfirm: false, htmlReply }` for read-only / instant answers (like listing skills)
 *  - `{ handled: true, requiresConfirm: true, pendingToken, htmlReply, confirmLabel }` for mutating actions
 */
async function planAdminBossAction(adminId, rawText, options = {}) {
  const database = options.dbRef || db;
  const text = String(rawText || '').trim();
  if (!text) return { handled: false };

  // =========================================================================
  // 0. DETERMINISTIC MEDIA, CHAT HISTORY & TICKET-REPLY ROUTER (BEFORE GEMINI!)
  // Handles:
  //  - Voice / Photo retrieval (`ovozli xabarni tashla`, `@user ovozini yubor`, `#13 ovozini tashlab ber`,
  //    or Admin replying to `#ticket` with `ovozini tashlab ber` / `rasmini ko'rsat`)
  //  - Chat history (`@user nima yozdi, yozishmalarini tashla`, `oxirgi yozishmalar`, `#13 tarixi`)
  //    + automatically attaches any voice/photo files from that chat (`extraMediaToSend`)!
  //  - Ticket translation (`tarjima qil` replied on a `#ticket`)
  // NEVER lets Gemini lie ("Yuboryapman..." or "Men matnli AIman")!
  // =========================================================================
  const repliedTicket = options.repliedTicket || null;

  // 0.0 Direct Translate Command on Replied Ticket ("tarjima qil")
  if (repliedTicket && /\btarjima(?:\s*qil(?:ib\s*ber)?)?\b/i.test(text) && !/\b(ovoz|golos|audio|rasm|skrinshot|yozishma|chat|tarix)\b/i.test(text)) {
    let translated = String(repliedTicket.translated_uz || '').trim();
    if (!translated && repliedTicket.user_message) {
      try {
        const { translateTextWithGemini } = require('./supportAiService');
        const tr = await translateTextWithGemini(repliedTicket.user_message, 'uz', { force: true, silent: true });
        if (tr && tr.translated) translated = tr.translated;
      } catch (e) {}
    }
    return {
      handled: true,
      requiresConfirm: false,
      actionType: 'translate_ticket',
      htmlReply: translated
        ? `🇺🇿 <b>Murojaat #${repliedTicket.id} tarjimasi:</b>\n\n${escapeHtml(translated)}`
        : `ℹ️ <b>Murojaat #${repliedTicket.id}</b> uchun tarjima qilinadigan matn topilmadi.`
    };
  }

  // 0.1 Recent Tickets list only ("oxirgi murojaatlar" / "ochiq murojaatlar")
  const wantsTicketListOnly = /\b(oxirgi\s*murojaatlar|ochiq\s*murojaatlar|murojaatlar\s*ro['‘’`]?yxati)\b/i.test(text)
    && !/(yozishma|chat|tarix|gaplash|nima\s*yoz|ovoz|golos|rasm|skrinshot)/i.test(text);

  if (wantsTicketListOnly) {
    const tickets = database.prepare('SELECT * FROM support_tickets ORDER BY id DESC LIMIT 10').all();
    if (tickets.length === 0) {
      return {
        handled: true,
        requiresConfirm: false,
        actionType: 'view_chat_history',
        htmlReply: '📋 <b>Murojaatlar ro‘yxati bo‘sh.</b>'
      };
    }
    const rowsHtml = tickets.map((tk) => {
      const stIcon = tk.status === 'answered' ? '✅' : '🚨';
      const medIcon = tk.media_type === 'voice' ? ' 🎙️' : (tk.media_type === 'photo' ? ' 📸' : '');
      const langTag = tk.detected_lang && tk.detected_lang !== 'uz' ? ` [${String(tk.detected_lang).toUpperCase()}]` : '';
      const who = tk.username ? `@${escapeHtml(tk.username)}` : escapeHtml(tk.player_name || tk.telegram_id);
      const preview = escapeHtml(String(tk.translated_uz || tk.ai_summary || tk.user_message || '').slice(0, 110));
      return `${stIcon} <b>#${tk.id}</b>${medIcon}${langTag} • ${who}${tk.club_name ? ` (${escapeHtml(tk.club_name)})` : ''}\n   └ <i>${preview}</i>`;
    }).join('\n\n');
    return {
      handled: true,
      requiresConfirm: false,
      actionType: 'view_chat_history',
      htmlReply:
        `📋 <b>Oxirgi Murojaatlar (${tickets.length} ta):</b>\n\n${rowsHtml}\n\n` +
        `<i>Ovoz/rasmni olish: <code>#ID ovozini tashlab ber</code> • Tarix: <code>#ID murojaat tarixi</code></i>`
    };
  }

  // Extract common target identifiers from text OR repliedTicket
  const ticketIdMatch0 = text.match(/(?:murojaat\s*#?(\d+)|#(\d+)|(\d+)\s*[-–]?\s*murojaat)/i);
  const explicitTicketId = ticketIdMatch0 ? parseInt(ticketIdMatch0[1] || ticketIdMatch0[2] || ticketIdMatch0[3], 10) : null;
  const resolvedTicketId = explicitTicketId || (repliedTicket ? Number(repliedTicket.id) : null);
  const userMatch0 = text.match(/@([a-zA-Z0-9_]{3,40})/);
  const wantedUsername0 = userMatch0 ? userMatch0[1].toLowerCase() : null;

  const hasMediaWord = /(ovoz|golos|audio|voice|rasm|skrinshot|screenshot|photo)/i.test(text);
  const hasFetchVerb = /(tashla|yubor|ber|ko['‘’`]?rsat|och|eshit|olay|qani|topib|keltir|olib)/i.test(text)
    || /\b(ovozini|ovozli\s*xabar(?:ni|ini)?|golosini|rasmini|skrinshotini)\b/i.test(text)
    || Boolean(repliedTicket);
  const wantsChatHistory = /(yozishma|chat(?:i|ini|lar|tarix)?|tarix|nima\s*(?:yoz|de|gaplash)|kimlar\s*(?:yoz|gaplash)|suhbat|dialog)/i.test(text);
  const wantsMediaSend = hasMediaWord && hasFetchVerb && !/\b(kanalga|post|e['’`]?lon|poster)\b/i.test(text);

  // 0A. VIEW CHAT HISTORY (`view_chat_history`) — ALSO sends any voice/photo files found in that conversation!
  if (wantsChatHistory) {
    let logs = [];
    let targetTgId = null;
    let targetUsername = wantedUsername0;
    let targetTicket = repliedTicket || null;
    let title = '💬 <b>Oxirgi O‘yinchi ↔ AI Yozishmalari</b>';

    if (Number.isFinite(resolvedTicketId) && resolvedTicketId > 0 && !wantedUsername0) {
      targetTicket = targetTicket && Number(targetTicket.id) === resolvedTicketId
        ? targetTicket
        : database.prepare('SELECT * FROM support_tickets WHERE id = ?').get(resolvedTicketId);
      if (!targetTicket) {
        return { handled: true, requiresConfirm: false, actionType: 'view_chat_history', htmlReply: `⚠️ <b>Murojaat #${resolvedTicketId}</b> topilmadi.` };
      }
      targetTgId = String(targetTicket.telegram_id || '').trim();
      targetUsername = targetTicket.username ? String(targetTicket.username).replace(/^@+/, '').toLowerCase() : null;
      logs = db.getSupportChatHistory({ telegramId: targetTgId, limit: 15, dbRef: database });
      const who = targetUsername ? `@${escapeHtml(targetUsername)}` : escapeHtml(targetTicket.player_name || targetTgId);
      title = `💬 <b>Murojaat #${targetTicket.id} — Chat Tarixi</b> (${who}${targetTicket.club_name ? ` • ${escapeHtml(targetTicket.club_name)}` : ''})`;
    } else if (wantedUsername0) {
      logs = db.getSupportChatHistory({ username: wantedUsername0, limit: 15, dbRef: database });
      if (logs.length === 0) {
        // Resolve telegram_id from participants / bot_users / support_tickets if username changed
        const uRow = database.prepare("SELECT telegram_id FROM participants WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? LIMIT 1").get(wantedUsername0)
          || database.prepare("SELECT telegram_id FROM bot_users WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? LIMIT 1").get(wantedUsername0)
          || database.prepare("SELECT telegram_id FROM support_tickets WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? ORDER BY id DESC LIMIT 1").get(wantedUsername0);
        if (uRow?.telegram_id) {
          targetTgId = String(uRow.telegram_id);
          logs = db.getSupportChatHistory({ telegramId: targetTgId, limit: 15, dbRef: database });
        }
      } else {
        targetTgId = String(logs[logs.length - 1].telegram_id || '');
      }
      title = `💬 <b>@${escapeHtml(wantedUsername0)} ↔ AI Yozishmalari</b>`;
    } else {
      logs = db.getSupportChatHistory({ limit: 15, dbRef: database });
    }

    // Collect real media files (`voice` / `photo`) from this conversation to forward immediately after the transcript!
    const extraMediaToSend = [];
    const seenFileIds = new Set();
    const pushExtraMedia = (type, fileId, whoLabel, transUz) => {
      const fid = String(fileId || '').trim();
      if (!fid || seenFileIds.has(fid) || extraMediaToSend.length >= 5) return;
      seenFileIds.add(fid);
      const mType = type === 'photo' ? 'photo' : 'voice';
      const icon = mType === 'photo' ? '📸' : '🎙️';
      const cap = `${icon} ${whoLabel}${transUz ? `\n🇺🇿 <b>Tarjima/Matn:</b> ${escapeHtml(String(transUz).slice(0, 600))}` : ''}`.slice(0, 1020);
      extraMediaToSend.push({ type: mType, fileId: fid, caption: cap });
    };

    for (const row of logs) {
      if (row.media_file_id) {
        const whoLbl = row.username ? `@${escapeHtml(row.username)}` : escapeHtml(row.player_name || row.telegram_id);
        pushExtraMedia(row.message_type, row.media_file_id, whoLbl, row.translated_uz || row.text);
      }
    }
    if (targetTicket && targetTicket.media_file_id) {
      const whoLbl = targetTicket.username ? `@${escapeHtml(targetTicket.username)}` : escapeHtml(targetTicket.player_name || targetTicket.telegram_id);
      pushExtraMedia(targetTicket.media_type, targetTicket.media_file_id, `<b>Murojaat #${targetTicket.id}</b> • ${whoLbl}`, targetTicket.translated_uz || targetTicket.ai_summary);
    }

    if (logs.length === 0) {
      // Fallback: if ticket itself exists even without chat logs (pre-upgrade ticket), show ticket details cleanly!
      if (targetTicket) {
        const who = targetTicket.username ? `@${escapeHtml(targetTicket.username)}` : escapeHtml(targetTicket.player_name || targetTicket.telegram_id);
        const transLine = targetTicket.translated_uz ? `\n🇺🇿 <b>Tarjima:</b> ${escapeHtml(targetTicket.translated_uz)}` : '';
        return {
          handled: true,
          requiresConfirm: false,
          actionType: 'view_chat_history',
          extraMediaToSend,
          htmlReply:
            `${title}\n━━━━━━━━━━━━━━━━━━\n` +
            `👤 <b>${who}</b>: ${escapeHtml(targetTicket.user_message || '')}${transLine}\n` +
            `🤖 <b>AI xulosasi:</b> ${escapeHtml(targetTicket.ai_summary || '—')}\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `<i>Eski murojaat (yangilanishdan oldin kelgan) — batafsil chat tarixi endi avtomatik yozib boriladi.</i>`
        };
      }
      return {
        handled: true,
        requiresConfirm: false,
        actionType: 'view_chat_history',
        htmlReply: `${title}\n\n<i>Bu foydalanuvchi bo‘yicha bazada hali saqlangan yozishmalar yo‘q. Bundan keyingi barcha xabarlar avtomatik saqlanadi.</i>`
      };
    }

    const fmtClock = (ts) => {
      if (!ts) return '';
      try {
        const dt = new Date(String(ts).includes('T') ? ts : `${String(ts).replace(' ', 'T')}Z`);
        if (Number.isNaN(dt.getTime())) return '';
        const shifted = new Date(dt.getTime() + 5 * 60 * 60 * 1000);
        return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
      } catch (e) {
        return '';
      }
    };

    const transcriptLines = logs.map((row) => {
      const tm = fmtClock(row.created_at);
      const timeTag = tm ? `[${tm}] ` : '';
      const who = row.role === 'assistant'
        ? '🤖 <b>AI</b>'
        : `👤 <b>${row.username ? `@${escapeHtml(row.username)}` : escapeHtml(row.player_name || row.telegram_id)}</b>`;
      const mTag = row.message_type === 'voice'
        ? ' 🎙️'
        : (row.message_type === 'photo' ? ' 📸' : '');
      const body = escapeHtml(String(row.text || '').replace(/<[^>]+>/g, '').slice(0, 220));
      const trans = row.translated_uz && row.translated_uz !== row.text
        ? `\n   🇺🇿 <i>${escapeHtml(String(row.translated_uz).slice(0, 200))}</i>`
        : '';
      return `${timeTag}${who}${mTag}: ${body}${trans}`;
    });

    const mediaNote = extraMediaToSend.length > 0
      ? `\n📎 <i>Suhbatdagi ${extraMediaToSend.length} ta media fayl ketidan yuborilmoqda...</i>`
      : (wantsMediaSend
        ? `\nℹ️ <i>Bu foydalanuvchining/eski murojaatning ovoz/rasm fayli bazada saqlanmagan (yangilanishdan oldin kelgan). Bundan keyingi barcha ovozli xabarlar avtomatik saqlanadi va istalgan payt yuboriladi.</i>`
        : '');

    const cardHtml =
      `${title}\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `${transcriptLines.join('\n\n')}\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `<i>Jami ko‘rsatildi: ${logs.length} ta xabar</i>${mediaNote}`;

    return {
      handled: true,
      requiresConfirm: false,
      actionType: 'view_chat_history',
      extraMediaToSend,
      htmlReply: cardHtml.slice(0, 3950)
    };
  }

  // 0B. SEND TICKET / CHAT MEDIA (`send_ticket_media` — Voice / Photo direct file delivery!)
  if (wantsMediaSend) {
    const requestedType = /(ovoz|golos|audio|voice)/i.test(text)
      ? 'voice'
      : (/(rasm|skrinshot|photo|screenshot)/i.test(text) ? 'photo' : '');

    const ticketId = resolvedTicketId;
    const wantedUsername = wantedUsername0;

    let mediaRecord = null;
    let sourceLabel = '';

    // 1. By explicit @username (highest specificity if written!)
    if (wantedUsername) {
      const logRow = requestedType
        ? database.prepare("SELECT * FROM support_chat_logs WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? AND media_file_id != '' AND message_type = ? ORDER BY id DESC LIMIT 1").get(wantedUsername, requestedType)
        : database.prepare("SELECT * FROM support_chat_logs WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? AND media_file_id != '' ORDER BY id DESC LIMIT 1").get(wantedUsername);
      const tk = requestedType
        ? database.prepare("SELECT * FROM support_tickets WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? AND media_file_id != '' AND media_type = ? ORDER BY id DESC LIMIT 1").get(wantedUsername, requestedType)
        : database.prepare("SELECT * FROM support_tickets WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? AND media_file_id != '' ORDER BY id DESC LIMIT 1").get(wantedUsername);

      if (logRow && logRow.media_file_id) {
        mediaRecord = {
          fileId: logRow.media_file_id,
          type: logRow.message_type || requestedType || 'voice',
          username: logRow.username || wantedUsername,
          playerName: logRow.player_name || wantedUsername,
          clubName: tk?.club_name || '',
          translatedUz: logRow.translated_uz || tk?.translated_uz || '',
          text: logRow.text || '',
          createdAt: logRow.created_at || '',
          ticketId: tk?.id || null
        };
        sourceLabel = `@${wantedUsername}`;
      } else if (tk && tk.media_file_id) {
        mediaRecord = {
          fileId: tk.media_file_id,
          type: tk.media_type || requestedType || 'voice',
          username: tk.username || wantedUsername,
          playerName: tk.player_name || tk.club_name || wantedUsername,
          clubName: tk.club_name || '',
          translatedUz: tk.translated_uz || tk.ai_summary || '',
          text: tk.user_message || '',
          createdAt: tk.created_at || '',
          ticketId: tk.id
        };
        sourceLabel = `Murojaat #${tk.id}`;
      } else {
        // Fallback: resolve telegram_id from participants / bot_users in case username was updated later
        const uRow = database.prepare("SELECT telegram_id FROM participants WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? LIMIT 1").get(wantedUsername)
          || database.prepare("SELECT telegram_id FROM bot_users WHERE LOWER(REPLACE(COALESCE(username,''),'@','')) = ? LIMIT 1").get(wantedUsername);
        if (uRow?.telegram_id) {
          const byTg = requestedType
            ? database.prepare("SELECT * FROM support_chat_logs WHERE telegram_id = ? AND media_file_id != '' AND message_type = ? ORDER BY id DESC LIMIT 1").get(String(uRow.telegram_id), requestedType)
            : database.prepare("SELECT * FROM support_chat_logs WHERE telegram_id = ? AND media_file_id != '' ORDER BY id DESC LIMIT 1").get(String(uRow.telegram_id));
          if (byTg && byTg.media_file_id) {
            mediaRecord = {
              fileId: byTg.media_file_id,
              type: byTg.message_type || requestedType || 'voice',
              username: byTg.username || wantedUsername,
              playerName: byTg.player_name || wantedUsername,
              clubName: '',
              translatedUz: byTg.translated_uz || '',
              text: byTg.text || '',
              createdAt: byTg.created_at || '',
              ticketId: null
            };
            sourceLabel = `@${wantedUsername}`;
          }
        }
      }
    }

    // 2. By explicit Ticket #ID or Replied Ticket
    if (!mediaRecord && Number.isFinite(ticketId) && ticketId > 0) {
      const tk = repliedTicket && Number(repliedTicket.id) === ticketId
        ? repliedTicket
        : database.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId);
      if (tk && tk.media_file_id && (!requestedType || tk.media_type === requestedType)) {
        mediaRecord = {
          fileId: tk.media_file_id,
          type: tk.media_type || requestedType || 'voice',
          username: tk.username || '',
          playerName: tk.player_name || tk.club_name || tk.telegram_id,
          clubName: tk.club_name || '',
          translatedUz: tk.translated_uz || tk.ai_summary || '',
          text: tk.user_message || '',
          createdAt: tk.created_at || '',
          ticketId: tk.id
        };
        sourceLabel = `Murojaat #${tk.id}`;
      } else if (tk) {
        const logRow = requestedType
          ? database.prepare("SELECT * FROM support_chat_logs WHERE telegram_id = ? AND media_file_id != '' AND message_type = ? ORDER BY id DESC LIMIT 1").get(tk.telegram_id, requestedType)
          : database.prepare("SELECT * FROM support_chat_logs WHERE telegram_id = ? AND media_file_id != '' ORDER BY id DESC LIMIT 1").get(tk.telegram_id);
        if (logRow && logRow.media_file_id) {
          mediaRecord = {
            fileId: logRow.media_file_id,
            type: logRow.message_type || requestedType || 'voice',
            username: logRow.username || tk.username || '',
            playerName: logRow.player_name || tk.player_name || tk.telegram_id,
            clubName: tk.club_name || '',
            translatedUz: logRow.translated_uz || tk.translated_uz || '',
            text: logRow.text || '',
            createdAt: logRow.created_at || '',
            ticketId: tk.id
          };
          sourceLabel = `Murojaat #${tk.id}`;
        }
      }
    }

    // 3. Latest voice/photo across support_chat_logs & support_tickets (when no user or ticket was specified)
    if (!mediaRecord && !ticketId && !wantedUsername) {
      const tk = requestedType
        ? database.prepare("SELECT * FROM support_tickets WHERE media_file_id != '' AND media_type = ? ORDER BY id DESC LIMIT 1").get(requestedType)
        : database.prepare("SELECT * FROM support_tickets WHERE media_file_id != '' ORDER BY id DESC LIMIT 1").get();
      const logRow = requestedType
        ? database.prepare("SELECT * FROM support_chat_logs WHERE media_file_id != '' AND message_type = ? ORDER BY id DESC LIMIT 1").get(requestedType)
        : database.prepare("SELECT * FROM support_chat_logs WHERE media_file_id != '' ORDER BY id DESC LIMIT 1").get();

      const tkTime = tk?.created_at ? new Date(tk.created_at).getTime() : 0;
      const logTime = logRow?.created_at ? new Date(logRow.created_at).getTime() : 0;

      if (logRow && logRow.media_file_id && logTime >= tkTime) {
        mediaRecord = {
          fileId: logRow.media_file_id,
          type: logRow.message_type || requestedType || 'voice',
          username: logRow.username || '',
          playerName: logRow.player_name || logRow.telegram_id,
          clubName: '',
          translatedUz: logRow.translated_uz || '',
          text: logRow.text || '',
          createdAt: logRow.created_at || '',
          ticketId: null
        };
        sourceLabel = `Oxirgi ${mediaRecord.type === 'photo' ? 'rasm' : 'ovozli xabar'}`;
      } else if (tk && tk.media_file_id) {
        mediaRecord = {
          fileId: tk.media_file_id,
          type: tk.media_type || requestedType || 'voice',
          username: tk.username || '',
          playerName: tk.player_name || tk.club_name || tk.telegram_id,
          clubName: tk.club_name || '',
          translatedUz: tk.translated_uz || tk.ai_summary || '',
          text: tk.user_message || '',
          createdAt: tk.created_at || '',
          ticketId: tk.id
        };
        sourceLabel = `Murojaat #${tk.id}`;
      }
    }

    if (!mediaRecord) {
      const mediaNoun = requestedType === 'photo' ? 'rasm' : 'ovoz';
      const pluralNoun = requestedType === 'photo' ? 'rasmlar' : 'ovozli xabarlar';
      const targetHint = ticketId
        ? `<b>Murojaat #${ticketId}</b>`
        : (wantedUsername ? `<b>@${escapeHtml(wantedUsername)}</b>` : 'Bu foydalanuvchi');
      return {
        handled: true,
        requiresConfirm: false,
        actionType: 'send_ticket_media',
        mediaNotFound: true,
        htmlReply:
          `ℹ️ ${targetHint}: Bu foydalanuvchining/eski murojaatning ${mediaNoun} fayli bazada saqlanmagan (yangilanishdan oldin kelgan).\n\n` +
          `Bundan keyingi barcha ${pluralNoun} avtomatik saqlanadi va istalgan payt yuboriladi.`
      };
    }

    const icon = mediaRecord.type === 'photo' ? '📸' : '🎙️';
    const handle = mediaRecord.username ? `@${escapeHtml(mediaRecord.username)}` : escapeHtml(mediaRecord.playerName);
    const clubTag = mediaRecord.clubName ? ` (${escapeHtml(mediaRecord.clubName)})` : '';
    const transBlock = mediaRecord.translatedUz
      ? `\n🇺🇿 <b>O‘zbekcha transkripsiya / tarjima:</b> ${escapeHtml(mediaRecord.translatedUz.slice(0, 600))}`
      : '';
    const caption = `${icon} <b>${escapeHtml(sourceLabel)}</b> • ${handle}${clubTag}${transBlock}`.slice(0, 1020);

    return {
      handled: true,
      requiresConfirm: false,
      actionType: 'send_ticket_media',
      mediaToSend: {
        type: mediaRecord.type === 'photo' ? 'photo' : 'voice',
        fileId: mediaRecord.fileId,
        caption
      },
      htmlReply: caption
    };
  }

  // =========================================================================
  // 1. LIST SKILLS (Read-only instant reply)
  // =========================================================================
  if (/^(?:\/skills\b|skillar(?:ni\s*ko['’`]?rsat)?|skill\s*ro['’`]?yxat)/i.test(text)) {
    const skills = db.listAiSkills({ activeOnly: false, dbRef: database });
    if (skills.length === 0) {
      return {
        handled: true,
        requiresConfirm: false,
        htmlReply:
          `🧩 <b>Jonli AI Skillar ro'yxati bo'sh.</b>\n\n` +
          `Yangi skill qo'shish uchun oddiy xabar yuboring:\n` +
          `<code>Yangi skill qo'sh: Nomi: ... | Qachon: ... | Qoida: ...</code>`
      };
    }
    const lines = skills.map((sk) => {
      const icon = Number(sk.is_active) === 1 ? '🟢' : '⚪️';
      const trig = sk.trigger_hint ? ` <i>(${escapeHtml(sk.trigger_hint)})</i>` : '';
      return `${icon} <b>#${sk.id} ${escapeHtml(sk.name)}</b>${trig}\n   └ ${escapeHtml(String(sk.instructions).slice(0, 140))}`;
    }).join('\n\n');
    return {
      handled: true,
      requiresConfirm: false,
      htmlReply:
        `🧩 <b>Yuklangan Jonli AI Skillar (${skills.length} ta):</b>\n\n` +
        `${lines}\n\n` +
        `<i>O'chirish: <code>skill #ID o'chir</code> • Yangi qo'shish: <code>Yangi skill qo'sh: ...</code></i>`
    };
  }

  // =========================================================================
  // 2. DELETE / TOGGLE SKILL (Requires confirmation)
  // =========================================================================
  const delSkillMatch = text.match(/(?:skill\s*#?(\d+)|#(\d+)\s*skill|(\d+)\s*[-–]?\s*skill(?:ni)?)\s*(?:ni\s*)?(o['’`]?chir|olib\s*tashla|delete|remove|yoq|faollashtir)/i);
  if (delSkillMatch) {
    const skillId = parseInt(delSkillMatch[1] || delSkillMatch[2] || delSkillMatch[3], 10);
    const verb = String(delSkillMatch[4] || '').toLowerCase();
    const skill = database.prepare('SELECT * FROM ai_skills WHERE id = ?').get(skillId);
    if (!skill) {
      return {
        handled: true,
        requiresConfirm: false,
        htmlReply: `⚠️ <b>#${skillId}</b> raqamli skill topilmadi. Ro'yxat uchun <code>skillar</code> deb yozing.`
      };
    }
    const isEnable = /yoq|faollashtir/.test(verb);
    const actionType = isEnable ? 'toggle_skill' : 'delete_skill';
    const previewHtml = isEnable
      ? `🧩 <b>Skillni faollashtirish (#${skill.id})</b>\n\n📌 Nomi: <b>${escapeHtml(skill.name)}</b>\n\nTasdiqlaysizmi?`
      : `🗑 <b>Skillni o'chirish (#${skill.id})</b>\n\n📌 Nomi: <b>${escapeHtml(skill.name)}</b>\n📝 ${escapeHtml(String(skill.instructions).slice(0, 180))}\n\nUshbu skill bazadan o'chirilsinmi?`;
    const pending = createPendingAction(adminId, actionType, { skillId, isActive: isEnable }, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  // =========================================================================
  // 3. ADD DYNAMIC LIVE SKILL (`ai_skills` — Requirement #8)
  // =========================================================================
  if (/^(?:\/skill\b|yangi\s*skill|skill\s*qo['’`]?sh|ko['’`]?nikma\s*qo['’`]?sh|skill\s*yukla|skill\s*saqla|shu\s*skillni|skill\s*:)/i.test(text)) {
    const parsedSkill = await extractSkillWithGemini(text, options);
    if (!parsedSkill || !parsedSkill.instructions) {
      return {
        handled: true,
        requiresConfirm: false,
        htmlReply:
          `⚠️ Skill ko'rsatmasini tushuna olmadim.\n\nNamuna:\n` +
          `<code>Yangi skill qo'sh: Nomi: Puskas yo'riqnomasi | Qachon: puskas, gol video | Qoida: Puskas videosi 20 soniyadan oshmasligini va Profil -> Puskas orqali yuklanishini tushuntir.</code>`
      };
    }
    const previewHtml =
      `🧩 <b>Yangi Jonli AI Skill qo'shish (Tasdiqlash)</b>\n\n` +
      `📌 <b>Nomi:</b> ${escapeHtml(parsedSkill.name)}\n` +
      (parsedSkill.trigger_hint ? `🎯 <b>Qachon ishlaydi:</b> ${escapeHtml(parsedSkill.trigger_hint)}\n` : '') +
      `📋 <b>Ko'rsatma:</b>\n${escapeHtml(parsedSkill.instructions)}\n\n` +
      `<i>Tasdiqlashingiz bilan ushbu skill bazaga saqlanadi va keyingi barcha AI javoblarida darhol ishlay boshlaydi!</i>`;

    const pending = createPendingAction(adminId, 'add_skill', parsedSkill, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  // =========================================================================
  // 4. CHANNEL STYLE ANALYSIS / DAILY LEARNING TRIGGER
  // =========================================================================
  if (/\b(kanal\s*uslubi(?:ni)?|ilyos\s*uslubi)\s*(?:o['’`]?rgan|analiz|tahlil|yangila|ko['’`]?r)/i.test(text)) {
    const { analyzeChannelWritingStyle } = require('./aiLearningService');
    const res = await analyzeChannelWritingStyle({ dbRef: options.dbRef || null, skipSync: Boolean(options.skipSync), skipGemini: Boolean(options.skipGemini) });
    safeInvalidateAiCache();
    return {
      handled: true,
      requiresConfirm: false,
      htmlReply: res.profile
        ? `✍️ <b>Kanal yozish uslubi (Ilyos profili) yangilandi (${res.postsAnalyzed} ta post asosida):</b>\n\n<i>${escapeHtml(res.profile)}</i>`
        : `ℹ️ Kanalda hali yetarli postlar yig'ilmagan. Kanalga postlar tushishi bilan uslub avtomatik tahlil qilinadi.`
    };
  }

  if (/\b(kunlik\s*(?:tahlil|o['’`]?rganish)|21:00\s*(?:hisobot|tahlil))\s*(?:ni\s*)?(?:ishga\s*tushir|boshla|yurit)/i.test(text)) {
    const { runDailyAiLearning } = require('./aiLearningService');
    const res = await runDailyAiLearning({ trigger: 'manual', notifyAdmins: false, dbRef: options.dbRef || null, skipSync: Boolean(options.skipSync) });
    safeInvalidateAiCache();
    return {
      handled: true,
      requiresConfirm: false,
      htmlReply: res.reportHtml || res.message || '✅ Kunlik AI o‘rganish bajarildi.'
    };
  }

  // =========================================================================
  // 5. CHANNEL POST GENERATOR IN ILYOS'S STYLE (`channel_post`)
  // =========================================================================
  if (/\b(kanalga\s*(?:post|e['’`]?lon|xabar)|post\s*(?:yoz|tayyorla|chiqar)|e['’`]?lon\s*(?:yoz|tayyorla|chiqar))/i.test(text)) {
    const drafted = await draftChannelPostInIlyosStyle(text, options);
    const channelHandle = getChannelHandle(database);
    const previewHtml =
      `📢 <b>Kanal posti qoralamasi (${escapeHtml(channelHandle)})${drafted.usedStyle ? ' • Ilyos uslubi' : ''}</b>\n` +
      `━━━━━━━━━━━━━━━━━━\n\n` +
      `${drafted.postHtml}\n\n` +
      `━━━━━━━━━━━━━━━━━━\n` +
      `<i>Kanalga chiqaraymi?</i>`;
    const pending = createPendingAction(adminId, 'channel_post', {
      postHtml: drafted.postHtml,
      channelHandle
    }, previewHtml);
    return {
      handled: true,
      requiresConfirm: true,
      pendingToken: pending.token,
      htmlReply: previewHtml,
      confirmLabel: '✅ Tasdiqlash (Kanalga chiqarish)'
    };
  }

  // =========================================================================
  // 6. KNOWLEDGE BASE MANUAL ADD / DELETE
  // =========================================================================
  const delKnowMatch = text.match(/\b(?:bilim|fakt)\s*#?(\d+)\s*(?:ni\s*)?(?:o['’`]?chir|olib\s*tashla)/i);
  if (delKnowMatch) {
    const factId = parseInt(delKnowMatch[1], 10);
    const row = database.prepare('SELECT * FROM ai_knowledge_base WHERE id = ? AND is_active = 1').get(factId);
    if (!row) {
      return { handled: true, requiresConfirm: false, htmlReply: `⚠️ Faol <b>#${factId}</b> bilim topilmadi.` };
    }
    const previewHtml =
      `🗑 <b>Bilimni o'chirish (#${row.id})</b>\n\n` +
      `📝 ${escapeHtml(row.fact_text)}\n\n` +
      `AI bilim bazasidan o'chirilsinmi?`;
    const pending = createPendingAction(adminId, 'delete_knowledge', { factId }, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  const addKnowMatch = text.match(/^(?:bilim|fakt)\s*qo['’`]?sh[:\-\s]+([\s\S]+)/i);
  if (addKnowMatch) {
    const factText = sanitizeNoVipPrice(addKnowMatch[1].trim());
    const previewHtml =
      `📚 <b>Yangi bilim qo'shish (Tasdiqlash)</b>\n\n` +
      `📝 ${escapeHtml(factText)}\n\n` +
      `AI bilim bazasiga saqlansinmi?`;
    const pending = createPendingAction(adminId, 'add_knowledge', { factText }, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  // =========================================================================
  // 7. ROUND CONTROL: NEXT ROUND / LOCK ROUND / UNLOCK ROUND
  // =========================================================================
  const isNextRound = /\b(keyingi\s*tur(?:ga|ni)\s*(?:o['’`]?tkaz|och)|yangi\s*turni\s*och)\b/i.test(text);
  const lockRoundMatch = text.match(/\b(\d{1,2})\s*[-–]?\s*tur(?:ni|ini)?\s*(yop|qulfla|och)\b/i);

  if (isNextRound) {
    const lgCode = extractLeagueCode(text);
    const league = findLeagueByCode(database, lgCode);
    if (!league) {
      return { handled: true, requiresConfirm: false, htmlReply: '⚠️ Faol liga topilmadi.' };
    }
    const curR = Number(league.current_round) || 1;
    const totR = Number(league.total_rounds) || curR;
    if (curR >= totR) {
      return {
        handled: true,
        requiresConfirm: false,
        htmlReply: `ℹ️ <b>${escapeHtml(league.name)}</b> allaqachon oxirgi <b>${curR}/${totR}-turda</b>.`
      };
    }
    const nextR = curR + 1;
    const unplayedCount = database.prepare("SELECT COUNT(*) as c FROM matches WHERE league_id = ? AND round = ? AND status NOT IN ('finished','cancelled','postponed')").get(league.id, curR)?.c || 0;
    const warnLine = unplayedCount > 0 ? `\n⚠️ <i>Diqqat: ${curR}-turda hali ${unplayedCount} ta tugamagan o'yin bor.</i>` : '';
    const previewHtml =
      `⏭ <b>Keyingi turni ochish (Tasdiqlash)</b>\n\n` +
      `🏆 Liga: <b>${escapeHtml(league.name)}</b>\n` +
      `📅 Tur: <b>${curR}-tur → ${nextR}-tur</b> (jami ${totR} tur)${warnLine}\n\n` +
      `Tasdiqlaysizmi?`;
    const pending = createPendingAction(adminId, 'next_round', { leagueId: league.id, leagueName: league.name, nextRound: nextR }, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  if (lockRoundMatch) {
    const rNum = parseInt(lockRoundMatch[1], 10);
    const shouldLock = /yop|qulfla/i.test(lockRoundMatch[2]);
    const lgCode = extractLeagueCode(text);
    const league = findLeagueByCode(database, lgCode);
    if (!league) {
      return { handled: true, requiresConfirm: false, htmlReply: '⚠️ Faol liga topilmadi.' };
    }
    const previewHtml =
      `${shouldLock ? '🔒' : '🔓'} <b>Turni ${shouldLock ? 'yopish' : 'ochish'} (Tasdiqlash)</b>\n\n` +
      `🏆 Liga: <b>${escapeHtml(league.name)}</b>\n` +
      `📅 Tur: <b>${rNum}-tur</b>\n\n` +
      `Tasdiqlaysizmi?`;
    const pending = createPendingAction(adminId, shouldLock ? 'lock_round' : 'unlock_round', {
      leagueId: league.id,
      leagueName: league.name,
      round: rNum
    }, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  // =========================================================================
  // 8. DEDUCT PENALTY (`-3 ochko jarima`)
  // =========================================================================
  if (/\b(jarima\s*(?:ber|yoz|qo['’`]?y|ayir)|-\s*\d+\s*ochko)/i.test(text)) {
    const ptsMatch = text.match(/[-–]?\s*(\d{1,2})\s*(?:ochko|ball|pts)?/i);
    const points = ptsMatch ? Math.max(1, Math.min(15, parseInt(ptsMatch[1], 10))) : 3;
    const lgCode = extractLeagueCode(text);
    const league = lgCode ? findLeagueByCode(database, lgCode) : null;
    const found = findParticipantsMentionedInText(database, text, league?.id || null);
    if (found.length === 0) {
      return {
        handled: true,
        requiresConfirm: false,
        htmlReply: `⚠️ Jarima beriladigan o'yinchi/klub topilmadi. Masalan: <code>A ligada Arsenalga -3 ochko jarima ber</code>`
      };
    }
    const target = found[0].participant;
    const reasonMatch = text.match(/[:\-]\s*([^:\n]{3,140})$/);
    const reason = reasonMatch ? reasonMatch[1].trim() : 'Admin qarori (reglament buzilishi)';
    const previewHtml =
      `⚠️ <b>Jarima yozish (Tasdiqlash)</b>\n\n` +
      `🏆 Liga: <b>${escapeHtml(target.league_name || `${target.league_code} Liga`)}</b>\n` +
      `⚽ Klub: <b>${escapeHtml(target.club_name || target.player_name)}</b> (${escapeHtml(target.player_name)})\n` +
      `📉 Jarima: <b>-${points} ochko</b>\n` +
      `📝 Sabab: <i>${escapeHtml(reason)}</i>\n\n` +
      `Tasdiqlaysizmi?`;
    const pending = createPendingAction(adminId, 'deduct_penalty', {
      participantId: target.id,
      leagueId: target.league_id,
      clubName: target.club_name || target.player_name,
      points,
      reason
    }, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  // =========================================================================
  // 9. VACATE SLOT (`C ligada Real Betisni bo'shat`)
  // =========================================================================
  if (/\b(slot(?:ni|ini)?\s*bo['’`]?shat|o['’`]?rnini\s*bo['’`]?shat|bo['’`]?shatib\s*qo['’`]?y|bo['’`]?shat\b)/i.test(text)) {
    const lgCode = extractLeagueCode(text);
    const league = lgCode ? findLeagueByCode(database, lgCode) : null;
    const found = findParticipantsMentionedInText(database, text, league?.id || null);
    if (found.length === 0) {
      return {
        handled: true,
        requiresConfirm: false,
        htmlReply: `⚠️ Bo'shatiladigan jamoa topilmadi. Masalan: <code>C ligada Real Betisni bo'shat</code>`
      };
    }
    const target = found[0].participant;
    const previewHtml =
      `🔓 <b>Slotni bo'shatish (Tasdiqlash)</b>\n\n` +
      `🏆 Liga: <b>${escapeHtml(target.league_name || `${target.league_code} Liga`)}</b>\n` +
      `⚽ Jamoa: <b>${escapeHtml(target.club_name || target.player_name)}</b> (${escapeHtml(target.player_name)})\n` +
      `📌 Oldingi o'yinlar va ochkolar saqlanadi, o'rin yangi o'yinchi uchun ochiladi.\n\n` +
      `Tasdiqlaysizmi?`;
    const pending = createPendingAction(adminId, 'vacate_slot', {
      participantId: target.id,
      leagueId: target.league_id,
      clubName: target.club_name || target.player_name
    }, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  // =========================================================================
  // 10. SET MATCH SCORE / TECHNICAL WIN (`A liga 15-tur Arsenal 3-1 Milan yoz`)
  // =========================================================================
  const cleanedForScore = text
    .replace(/\b\d{1,2}\s*[-–]?\s*tur(?:da|ga|ni|ini|ning|i)?\b/gi, ' ')
    .replace(/\b\d{1,2}\s*:\s*\d{2}\s*(?:gacha|da|soat)\b/gi, ' ');
  const scoreMatch = cleanedForScore.match(/(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/);
  const isTechWin = /\b(texnik|w\.?o\.?|walkover)\b/i.test(text);

  if (scoreMatch || isTechWin) {
    const lgCode = extractLeagueCode(text);
    const league = lgCode ? findLeagueByCode(database, lgCode) : null;
    const roundNum = extractRoundNum(text);
    const found = findParticipantsMentionedInText(database, text, league?.id || null);

    if (found.length === 0) {
      return {
        handled: true,
        requiresConfirm: false,
        htmlReply: `⚠️ O'yin jamoalari topilmadi. Masalan: <code>A liga 15-turda Arsenal 3-1 Milan yoz</code>`
      };
    }

    const p1 = found[0].participant;
    const p2 = found.length >= 2 ? found[1].participant : null;
    const targetLeagueId = league?.id || p1.league_id;
    const targetRound = roundNum || Number(p1.current_round) || 1;

    let match = null;
    if (p2 && p1.league_id === p2.league_id) {
      match = database.prepare(`
        SELECT m.*,
          l.code as league_code, l.name as league_name,
          h.club_name as home_club, h.player_name as home_name, h.telegram_id as home_tg, COALESCE(h.tech_losses,0) as home_tl,
          a.club_name as away_club, a.player_name as away_name, a.telegram_id as away_tg, COALESCE(a.tech_losses,0) as away_tl
        FROM matches m
        JOIN leagues l ON m.league_id = l.id
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.league_id = ?
          AND ((m.home_participant_id = ? AND m.away_participant_id = ?) OR (m.home_participant_id = ? AND m.away_participant_id = ?))
        ORDER BY CASE WHEN m.round = ? THEN 0 ELSE 1 END, m.round ASC
        LIMIT 1
      `).get(targetLeagueId, p1.id, p2.id, p2.id, p1.id, targetRound);
    } else {
      match = database.prepare(`
        SELECT m.*,
          l.code as league_code, l.name as league_name,
          h.club_name as home_club, h.player_name as home_name, h.telegram_id as home_tg, COALESCE(h.tech_losses,0) as home_tl,
          a.club_name as away_club, a.player_name as away_name, a.telegram_id as away_tg, COALESCE(a.tech_losses,0) as away_tl
        FROM matches m
        JOIN leagues l ON m.league_id = l.id
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.league_id = ? AND m.round = ?
          AND (m.home_participant_id = ? OR m.away_participant_id = ?)
        LIMIT 1
      `).get(targetLeagueId, targetRound, p1.id, p1.id);
    }

    if (!match) {
      return {
        handled: true,
        requiresConfirm: false,
        htmlReply: `⚠️ <b>${escapeHtml(p1.club_name || p1.player_name)}</b> uchun <b>${targetRound}-tur</b> o'yini topilmadi.`
      };
    }

    const p1IsHome = Number(match.home_participant_id) === Number(p1.id);
    let hScore;
    let aScore;
    if (scoreMatch) {
      const n1 = parseInt(scoreMatch[1], 10);
      const n2 = parseInt(scoreMatch[2], 10);
      const saidLoss = /\b(texnik\s*mag['’`]?lubiyat|yutqazdi)\b/i.test(text);
      if (saidLoss && !p2) {
        hScore = p1IsHome ? Math.min(n1, n2) : Math.max(n1, n2);
        aScore = p1IsHome ? Math.max(n1, n2) : Math.min(n1, n2);
      } else {
        hScore = p1IsHome ? n1 : n2;
        aScore = p1IsHome ? n2 : n1;
      }
    } else {
      // Pure technical win/loss mention without digits -> 3:0
      const saidLoss = /\b(texnik\s*mag['’`]?lubiyat)\b/i.test(text);
      if (saidLoss) {
        hScore = p1IsHome ? 0 : 3;
        aScore = p1IsHome ? 3 : 0;
      } else {
        hScore = p1IsHome ? 3 : 0;
        aScore = p1IsHome ? 0 : 3;
      }
    }

    const oldScore = (match.home_score !== null && match.away_score !== null)
      ? `${match.home_score}:${match.away_score} (${match.status})`
      : match.status;

    const previewHtml =
      `⚽ <b>Hisobni o'zgartirish (Tasdiqlash)</b>\n\n` +
      `🏆 Liga: <b>${escapeHtml(match.league_name)}</b> • <b>${match.round}-tur</b>\n` +
      `⚔️ <b>${escapeHtml(match.home_club || match.home_name)}</b> vs <b>${escapeHtml(match.away_club || match.away_name)}</b>\n` +
      `📌 Oldingi holat: <i>${escapeHtml(oldScore)}</i>\n` +
      `✅ Yangi hisob: <b>${hScore} : ${aScore}</b>${isTechWin ? ' (Texnik natija)' : ''}\n\n` +
      `Jadvalni yangilab saqlaymi?`;

    const pending = createPendingAction(adminId, 'set_match_score', {
      matchId: match.id,
      leagueId: match.league_id,
      round: match.round,
      homeClub: match.home_club || match.home_name,
      awayClub: match.away_club || match.away_name,
      homeScore: hScore,
      awayScore: aScore,
      isTechWin
    }, previewHtml);
    return { handled: true, requiresConfirm: true, pendingToken: pending.token, htmlReply: previewHtml };
  }

  return { handled: false };
}

/**
 * Execute a previously confirmed Boss AI action atomically & sync to Neon.
 */
async function executeAdminBossAction(token, adminId, options = {}) {
  const database = options.dbRef || db;
  const rec = getPendingAction(token);
  if (!rec) {
    return { ok: false, htmlReply: '⚠️ Tasdiqlash muddati tugagan yoki amal topilmadi.' };
  }
  if (String(rec.adminId) !== String(adminId)) {
    return { ok: false, htmlReply: '⛔ Bu amalni faqat uni yaratgan admin tasdiqlay oladi.' };
  }

  pendingBossActions.delete(rec.token);
  const { actionType, params } = rec;
  const skipSync = Boolean(options.skipSync || options.dbRef);
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);

  try {
    if (actionType === 'add_skill') {
      const created = db.addAiSkill({
        name: params.name,
        triggerHint: params.trigger_hint || '',
        instructions: params.instructions,
        createdBy: String(adminId),
        dbRef: database
      });
      if (!skipSync) scheduleNeonSync('boss_add_ai_skill');
      safeInvalidateAiCache();
      return {
        ok: true,
        result: created,
        htmlReply:
          `✅ <b>Yangi AI Skill saqlandi (#${created.id})!</b>\n\n` +
          `🧩 <b>${escapeHtml(created.name)}</b>\n` +
          `Endi bot barcha keyingi javoblarda ushbu skillni avtomatik qo'llaydi.`
      };
    }

    if (actionType === 'delete_skill') {
      const removed = db.deleteAiSkill(params.skillId, database);
      if (!skipSync) scheduleNeonSync('boss_delete_ai_skill');
      safeInvalidateAiCache();
      return {
        ok: removed,
        htmlReply: removed
          ? `✅ <b>Skill #${params.skillId}</b> bazadan o'chirildi va kesh yangilandi.`
          : `⚠️ Skill #${params.skillId} topilmadi.`
      };
    }

    if (actionType === 'toggle_skill') {
      const updated = db.toggleAiSkill(params.skillId, params.isActive, database);
      if (!skipSync) scheduleNeonSync('boss_toggle_ai_skill');
      safeInvalidateAiCache();
      return {
        ok: Boolean(updated),
        htmlReply: updated
          ? `✅ <b>Skill #${updated.id} (${escapeHtml(updated.name)})</b> ${params.isActive ? 'yoqildi' : "o'chirildi"}.`
          : `⚠️ Skill #${params.skillId} topilmadi.`
      };
    }

    if (actionType === 'add_knowledge') {
      const { addKnowledgeFact } = require('./aiLearningService');
      const inserted = addKnowledgeFact({
        category: 'general',
        factText: params.factText,
        source: 'support',
        dbRef: database,
        skipSync
      });
      safeInvalidateAiCache();
      return {
        ok: Boolean(inserted),
        htmlReply: inserted
          ? `✅ <b>Bilim qo'shildi (#${inserted.id}):</b>\n${escapeHtml(inserted.fact_text)}`
          : `ℹ️ Bu bilim allaqachon bazada mavjud yoki cheklovga tushdi.`
      };
    }

    if (actionType === 'delete_knowledge') {
      const { deactivateKnowledgeFact } = require('./aiLearningService');
      const changed = deactivateKnowledgeFact(params.factId, { dbRef: database, skipSync });
      safeInvalidateAiCache();
      return {
        ok: changed,
        htmlReply: changed
          ? `✅ <b>Bilim #${params.factId}</b> o'chirildi va AI keshi yangilandi.`
          : `⚠️ Bilim #${params.factId} topilmadi.`
      };
    }

    if (actionType === 'set_match_score') {
      const { matchId, leagueId, homeScore, awayScore, isTechWin, homeClub, awayClub, round } = params;
      const reasonTxt = isTechWin ? `Admin Boss AI: Texnik natija ${homeScore}:${awayScore}` : null;
      const matchRow = database.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
      if (!matchRow) return { ok: false, htmlReply: '⚠️ Uchrashuv topilmadi.' };

      database.prepare(`
        UPDATE matches
        SET home_score = ?, away_score = ?, status = 'finished',
            home_confirmed = 1, away_confirmed = 1,
            dispute_reason = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(homeScore, awayScore, reasonTxt, matchId);

      if (isTechWin && homeScore !== awayScore) {
        const loserId = homeScore > awayScore ? matchRow.away_participant_id : matchRow.home_participant_id;
        database.prepare('UPDATE participants SET tech_losses = COALESCE(tech_losses, 0) + 1 WHERE id = ?').run(loserId);
        if (!skipSideEffects) {
          try { updateTrustScore(loserId, -15, 'tech_loss'); } catch (e) {}
        }
      }

      if (!skipSideEffects) {
        try {
          const { settlePredictions } = require('../routes/results');
          if (typeof settlePredictions === 'function') settlePredictions(matchId, homeScore, awayScore);
        } catch (e) {}
        try {
          broadcastMatchEvent(matchId, { status: 'finished', home_score: homeScore, away_score: awayScore, home_confirmed: 1, away_confirmed: 1 });
          broadcast({ type: 'standings_updated', leagueId });
          checkAndAdvanceRound(leagueId);
        } catch (e) {}
      }
      if (!skipSync) scheduleNeonSync('boss_set_match_score');
      safeInvalidateAiCache();

      return {
        ok: true,
        htmlReply:
          `✅ <b>Hisob saqlandi (${round}-tur)!</b>\n\n` +
          `⚽ <b>${escapeHtml(homeClub)}</b> <b>${homeScore} : ${awayScore}</b> <b>${escapeHtml(awayClub)}</b>\n` +
          `📊 Turnir jadvali yangilandi.`
      };
    }

    if (actionType === 'next_round') {
      const { leagueId, leagueName, nextRound } = params;
      database.prepare(`
        UPDATE leagues
        SET current_round = ?, round_completed = 0, status = 'active', updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(nextRound, leagueId);

      if (!skipSideEffects) {
        try { broadcast({ type: 'round_advanced', leagueId, round: nextRound }); } catch (e) {}
      }
      if (!skipSync) scheduleNeonSync('boss_next_round');
      safeInvalidateAiCache();

      return {
        ok: true,
        htmlReply: `✅ <b>${escapeHtml(leagueName)}</b> endi <b>${nextRound}-tur</b>ga o'tkazildi!`
      };
    }

    if (actionType === 'lock_round' || actionType === 'unlock_round') {
      const { leagueId, leagueName, round } = params;
      const lg = database.prepare('SELECT round_locks_json FROM leagues WHERE id = ?').get(leagueId);
      let locks = {};
      try { locks = JSON.parse(lg?.round_locks_json || '{}'); } catch (e) { locks = {}; }
      const locked = actionType === 'lock_round';
      locks[String(round)] = locked;

      database.prepare('UPDATE leagues SET round_locks_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(JSON.stringify(locks), leagueId);

      if (!skipSideEffects) {
        try { broadcast({ type: 'round_updated', leagueId, round, locked }); } catch (e) {}
      }
      if (!skipSync) scheduleNeonSync(`boss_${actionType}`);
      safeInvalidateAiCache();

      return {
        ok: true,
        htmlReply: `✅ <b>${escapeHtml(leagueName)} — ${round}-tur</b> ${locked ? 'yopildi (🔒)' : 'ochildi (🔓)'}!`
      };
    }

    if (actionType === 'deduct_penalty') {
      const { participantId, leagueId, clubName, points, reason } = params;
      database.prepare('UPDATE participants SET penalty_points = COALESCE(penalty_points, 0) + ? WHERE id = ?')
        .run(points, participantId);
      const p = database.prepare('SELECT telegram_id, penalty_points FROM participants WHERE id = ?').get(participantId);

      if (!skipSideEffects) {
        try { broadcast({ type: 'standings_updated', leagueId }); } catch (e) {}
        if (p?.telegram_id && /^\d+$/.test(String(p.telegram_id))) {
          sendTelegramNotification(
            String(p.telegram_id),
            `⚠️ <b>Jarima: -${points} ochko ayirildi!</b>\n⚽ Klub: <b>${escapeHtml(clubName)}</b>\n📝 Sabab: <i>${escapeHtml(reason)}</i>\n📊 Jami jarimalar: <b>-${p.penalty_points} ochko</b>`
          ).catch(() => {});
        }
      }
      if (!skipSync) scheduleNeonSync('boss_deduct_penalty');
      safeInvalidateAiCache();

      return {
        ok: true,
        htmlReply: `✅ <b>${escapeHtml(clubName)}</b> dan <b>-${points} ochko</b> jarima ayirildi (jami: -${p?.penalty_points || points}).`
      };
    }

    if (actionType === 'vacate_slot') {
      const { participantId, leagueId, clubName } = params;
      if (options.dbRef) {
        database.prepare("UPDATE participants SET status = 'vacant', telegram_id = 'vacant_' || id, username = NULL, first_name = 'Bo''sh o''rin', player_name = 'Bo''sh o''rin', club_locked = 0, vacated_at = CURRENT_TIMESTAMP WHERE id = ?").run(participantId);
      } else {
        vacateLeagueSlot(participantId);
        try { broadcast({ type: 'standings_updated', leagueId }); } catch (e) {}
      }
      if (!skipSync) scheduleNeonSync('boss_vacate_slot');
      safeInvalidateAiCache();

      return {
        ok: true,
        htmlReply: `✅ <b>${escapeHtml(clubName)}</b> sloti bo'shatildi — yangi o'yinchilar kirishi mumkin!`
      };
    }

    if (actionType === 'channel_post') {
      const { postHtml, channelHandle } = params;
      const safePost = sanitizeNoVipPrice(postHtml);
      if (!skipSideEffects) {
        const bot = getBotInstance();
        if (!bot || !bot.telegram) {
          return { ok: false, htmlReply: '⚠️ Telegram bot ulanmagan.' };
        }
        try {
          await bot.telegram.sendMessage(channelHandle, safePost, {
            parse_mode: 'HTML',
            disable_web_page_preview: true
          });
        } catch (err) {
          if (String(err.message || '').toLowerCase().includes('parse')) {
            await bot.telegram.sendMessage(channelHandle, safePost.replace(/<[^>]+>/g, ''), { disable_web_page_preview: true });
          } else {
            throw err;
          }
        }
      }
      try {
        database.prepare(`
          INSERT INTO ai_channel_drafts (draft_type, title, post_html, status, created_at, published_at)
          VALUES ('boss_post', 'Admin Boss AI Post', ?, 'published', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `).run(safePost.slice(0, 3900));
      } catch (e) {}
      if (!skipSync) scheduleNeonSync('boss_channel_post');

      return {
        ok: true,
        htmlReply: `✅ Post <b>${escapeHtml(channelHandle)}</b> kanaliga muvaffaqiyatli chiqarildi!`
      };
    }

    return { ok: false, htmlReply: '⚠️ Noma’lum amal turi.' };
  } catch (err) {
    console.error('⚠️ [BossAI] Execute error:', err.message);
    return { ok: false, htmlReply: `❌ Amalni bajarishda xatolik: ${escapeHtml(err.message)}` };
  }
}

function getAdminBossHistory(adminId) {
  const key = String(adminId || '');
  const entry = adminBossMemory.get(key);
  if (!entry) return [];
  if (Date.now() - entry.updatedAt > BOSS_MEMORY_TTL_MS) {
    adminBossMemory.delete(key);
    return [];
  }
  return entry.messages;
}

function pushAdminBossHistory(adminId, role, text) {
  const key = String(adminId || '');
  const prev = getAdminBossHistory(key);
  prev.push({ role, text: String(text || '').slice(0, 700) });
  while (prev.length > BOSS_MAX_HISTORY) prev.shift();
  adminBossMemory.set(key, { updatedAt: Date.now(), messages: prev });
}

/**
 * Build full real-time tournament snapshot for Admin Boss AI (Sections 1 & 2):
 * - All divisions (A/B/C/D) live standings & round status
 * - Complete ChL (UCL) & Challenge (CHALLENGE) playoff brackets + Poisson stats (`getPlayoffAnalysisContext`)
 * - Recent open support tickets (with media & translation info)
 * - Recent player <-> AI chat logs
 * - Season passes & active AI skills
 */
function buildAdminBossContext(database = db) {
  const divisionsLines = [];
  try {
    const leagues = database.prepare(`
      SELECT * FROM leagues
      WHERE id IN (SELECT MAX(id) FROM leagues GROUP BY UPPER(COALESCE(code, 'A')))
      ORDER BY UPPER(COALESCE(code, 'A')) ASC
    `).all();

    for (const lg of leagues) {
      const parts = database.prepare("SELECT * FROM participants WHERE league_id = ? AND status IN ('active','withdrawn','vacant')").all(lg.id);
      const finished = database.prepare("SELECT * FROM matches WHERE league_id = ? AND status = 'finished'").all(lg.id);
      const activeCount = parts.filter(p => p.status === 'active').length;
      const standings = calculateStandings(parts, finished);
      const top4 = standings.slice(0, 4).map(s => `${s.rank}.${s.club_name || s.player_name}(${s.points}och)`).join(', ');
      divisionsLines.push(
        `- ${lg.name} [${lg.status.toUpperCase()}]: ${activeCount}/${lg.participant_limit} jamoa, ${lg.current_round}/${lg.total_rounds}-tur${top4 ? ` | Top 4: ${top4}` : ''}`
      );
    }
  } catch (e) {}

  let playoffCtx = { hasPlayoffs: false, brackets: {}, contextText: '', formatHtml: () => '' };
  try {
    playoffCtx = getPlayoffAnalysisContext({ dbRef: database });
  } catch (e) {}

  let ticketsLines = [];
  try {
    const openTickets = database.prepare("SELECT * FROM support_tickets ORDER BY id DESC LIMIT 8").all();
    ticketsLines = openTickets.map(tk => {
      const who = tk.username ? `@${tk.username}` : (tk.player_name || tk.telegram_id);
      const med = tk.media_type ? ` [${tk.media_type.toUpperCase()}]` : '';
      const langTag = tk.detected_lang && tk.detected_lang !== 'uz' ? ` [${tk.detected_lang}]` : '';
      const body = String(tk.translated_uz || tk.ai_summary || tk.user_message || '').slice(0, 120);
      return `- #${tk.id} (${tk.status})${med}${langTag} ${who}${tk.club_name ? ` (${tk.club_name})` : ''}: ${body}`;
    });
  } catch (e) {}

  let chatSummaryLines = [];
  try {
    const recentLogs = db.getSupportChatHistory({ limit: 10, dbRef: database });
    chatSummaryLines = recentLogs.map(r => {
      const who = r.role === 'assistant' ? 'AI' : (r.username ? `@${r.username}` : (r.player_name || r.telegram_id));
      const mTag = r.message_type !== 'text' ? `[${r.message_type}] ` : '';
      return `- ${who}: ${mTag}${String(r.translated_uz || r.text || '').replace(/<[^>]+>/g, '').slice(0, 110)}`;
    });
  } catch (e) {}

  let passCount = 0;
  try {
    passCount = database.prepare('SELECT COUNT(*) as c FROM season_passes').get()?.c || 0;
  } catch (e) {}

  let skillsCount = 0;
  try {
    skillsCount = db.listAiSkills({ activeOnly: true, dbRef: database }).length;
  } catch (e) {}

  const contextText = [
    `HOZIRGI LIGA HOLATI (BARCHA DIVIZIONLAR):`,
    ...(divisionsLines.length > 0 ? divisionsLines : ['- Faol ligalar topilmadi']),
    ``,
    playoffCtx.contextText || 'PLEY-OFF SETKALARI: Hali shakllantirilmagan.',
    ``,
    `OXIRGI MUROJAATLAR (support_tickets):`,
    ...(ticketsLines.length > 0 ? ticketsLines : ['- Murojaatlar yo‘q']),
    ``,
    `OXIRGI O‘YINCHI ↔ AI YOZISHMALARI (support_chat_logs):`,
    ...(chatSummaryLines.length > 0 ? chatSummaryLines : ['- Yozishmalar yo‘q']),
    ``,
    `QO‘SHIMCHA: 2-Mavsum chiptalari (season_passes): ${passCount} ta | Faol Jonli AI Skillar: ${skillsCount} ta.`
  ].join('\n');

  return {
    playoffCtx,
    contextText,
    divisionsCount: divisionsLines.length,
    openTicketsCount: ticketsLines.length
  };
}

/**
 * 100% Priority Admin Boss AI Entrypoint (`askAdminBossAi`) — Sections 1 & 2.
 * Handles ALL private DM messages from verified admins (text, voice, photo):
 *  1) First attempts structured operational commands via `planAdminBossAction`
 *     (skills, channel posts, score overrides, round control, penalties, vacate slot,
 *     `send_ticket_media`, `view_chat_history`).
 *  2) For ALL other questions, analyses (including ChL & Challenge playoffs!), voice notes,
 *     or photos: answers directly as the League Admin's AI Boss Assistant using live DB data.
 *  - ZERO `X/20` quota limit, ZERO `supportSessions`, ZERO `#ticket` creation, ZERO VIP prices!
 */
async function askAdminBossAi(adminId, rawText = '', options = {}) {
  const database = options.dbRef || db;
  const text = String(rawText || '').trim();
  const rawImageBase64 = options.imageBase64 ? String(options.imageBase64).replace(/^data:[^;]+;base64,/i, '').trim() : '';
  const hasImage = rawImageBase64.length > 32;
  const imageMimeType = String(options.imageMimeType || 'image/jpeg').trim() || 'image/jpeg';
  const rawAudioBase64 = options.audioBase64 ? String(options.audioBase64).replace(/^data:[^;]+;base64,/i, '').trim() : '';
  const hasAudio = rawAudioBase64.length > 32;
  const audioMimeType = String(options.audioMimeType || 'audio/ogg').trim() || 'audio/ogg';

  // 1. Operational / Read-Only Boss Commands (when text is provided)
  if (text) {
    const plan = await planAdminBossAction(adminId, text, options);
    if (plan && plan.handled) {
      return {
        ...plan,
        isAdminBoss: true
      };
    }
  }

  // 2. Conversational Admin Boss AI (ChL/Challenge Analysis, Strategy, Voice/Photo Inspection, Q&A)
  const bossCtx = buildAdminBossContext(database);
  const promptText = text
    || (hasAudio ? "Admin yuborgan ovozli xabarni tinglab, unga aniq va lo'nda operatsion javob bering." : '')
    || (hasImage ? "Admin yuborgan rasm/skrinshotni diqqat bilan tahlil qilib, aniq xulosa va tavsiya bering." : 'Liga va pley-offning joriy holatini qisqacha xulosa qilib bering.');

  const apiKey = options.apiKey !== undefined ? options.apiKey : config.geminiApiKey;
  if (apiKey && !options.skipGemini) {
    const systemInstruction = [
      `Sen EFOOTBALL SUPERLIGA bosh adminining shaxsiy "ADMIN BOSS AI" operatsion yordamchisi va bosh tahlilchisisan.`,
      `Sen hozir oddiy o'yinchi bilan EMAS, balki TURNIR ADMINI bilan gaplashyapsan!`,
      ``,
      `QAT'IY QOIDALAR:`,
      `- Har doim O'zbek tilida (lotin), qisqa, aniq, tahliliy va hurmatli ohangda javob ber.`,
      `- Faqat Telegram HTML (<b>, <i>, <code>) va punktlar (• ) ishlat; Markdown (** / ###) ishlatma.`,
      `- VIP narxlarini HECH QACHON aytma!`,
      `- HECH QACHON "Jonli adminga yozing", "Bugungi AI savollar: X/20", "faqat liga o'yinlariga moslashtirilgan", "Men matnli AIman, ovoz/rasm yubora olmayman" yoki yolg'ondan "Hozir yuboryapman" deb yozma!`,
      `- ChL (Chempionlar Ligasi) va Chellenj Liga tahlili so'ralganda: pastdagi PLEY-OFF SETKALARI VA REAL STATISTIKA blokidagi haqiqiy o'rinlar, ochkolar, gollar, forma va Poisson foizlari asosida har bir juftlikdagi favorit, kuchli/kuchsiz tomonlar va taxminiy hisobni batafsil va aniq chiqarib ber!`,
      `- Agar admin ovozli xabar yoki skrinshot yuborsa, uni to'liq tushunib to'g'ridan-to'g'ri admin uchun professional tahlil va keyingi qadam tavsiyasini ber.`,
      ``,
      `JONLI BAZA MA'LUMOTLARI:`,
      bossCtx.contextText
    ].join('\n');

    const history = getAdminBossHistory(adminId);
    const userParts = [{ text: promptText }];
    if (hasImage) userParts.push({ inlineData: { mimeType: imageMimeType, data: rawImageBase64 } });
    if (hasAudio) userParts.push({ inlineData: { mimeType: audioMimeType, data: rawAudioBase64 } });

    const contents = [
      ...history.map(h => ({ role: h.role === 'model' ? 'model' : 'user', parts: [{ text: h.text }] })),
      { role: 'user', parts: userParts }
    ];

    const isMultimodal = hasImage || hasAudio;
    try {
      const res = await callGeminiGenerateContent({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents,
        generationConfig: {
          temperature: 0.35,
          maxOutputTokens: isMultimodal ? 3072 : 2048
        }
      }, {
        apiKey,
        models: isMultimodal ? [...GEMINI_MODEL_CHAIN, 'gemini-2.5-flash'] : BOSS_FLASH_MODELS,
        thinkingBudget: isMultimodal ? 256 : 0,
        timeoutMs: isMultimodal ? 22000 : 12000,
        recoveryRetries: 1,
        tag: 'AdminBossAI',
        fetchImpl: options.fetchImpl,
        sleepImpl: options.sleepImpl,
        silent: Boolean(options.silent)
      });

      const { formatSafeTelegramHtml } = require('./supportAiService');
      const cleaned = sanitizeNoVipPrice(formatSafeTelegramHtml(res.text || ''));
      if (cleaned) {
        pushAdminBossHistory(adminId, 'user', hasAudio ? `[Admin golos] ${promptText}` : (hasImage ? `[Admin rasm] ${promptText}` : promptText));
        pushAdminBossHistory(adminId, 'model', cleaned);
        return {
          handled: true,
          requiresConfirm: false,
          isAdminBoss: true,
          modelUsed: res.modelUsed,
          htmlReply: cleaned.slice(0, 3950)
        };
      }
    } catch (err) {
      if (!options.silent) {
        console.warn('⚠️ [AdminBossAI] Gemini fallback:', err.message);
      }
    }
  }

  // Deterministic Fallback (0 downtime — works even without Gemini!)
  if (detectPlayoffAnalysisIntent(promptText) || /\b(chl|chempionlar|chellenj|challenge|pley-?off)\b/i.test(promptText)) {
    return {
      handled: true,
      requiresConfirm: false,
      isAdminBoss: true,
      htmlReply: bossCtx.playoffCtx.formatHtml('ALL', null, promptText)
    };
  }

  return {
    handled: true,
    requiresConfirm: false,
    isAdminBoss: true,
    htmlReply:
      `🛡️ <b>Admin Boss AI tayyor!</b>\n\n` +
      `Tezkor buyruqlar:\n` +
      `• <code>ChL'ni analiz qil</code> / <code>Chellenj 1/8 finalini tahlil qil</code>\n` +
      `• <code>Oxirgi yozishmalar</code> / <code>@username bilan AI nima gaplashdi</code>\n` +
      `• <code>#13 murojaat ovozini tashlab ber</code> / <code>Oxirgi ovozli xabarni yubor</code>\n` +
      `• <code>A liga 15-tur Arsenal 3-1 Milan yoz</code>\n` +
      `• <code>Kanalga post yoz: ...</code> • <code>Skillar</code>`
  };
}

module.exports = {
  BOSS_ACTION_TTL_MS,
  ADMIN_INTERNAL_TICKET_CMD_REGEX,
  isAdminInternalTicketCommand,
  pendingBossActions,
  detectAdminBossIntent,
  parseStructuredSkillInput,
  draftChannelPostInIlyosStyle,
  buildAdminBossContext,
  getPlayoffAnalysisContext,
  planAdminBossAction,
  askAdminBossAi,
  executeAdminBossAction,
  getPendingAction,
  cancelPendingAction
};
