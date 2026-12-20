/**
 * Admin Support AI Service (Gemini 2.5 Flash)
 *
 * Features:
 * - Strict daily quota: 20 AI questions / user / day (Asia/Tashkent UTC+5 date key in `support_usage`)
 * - Injects real-time DB context: player's language, official rules (price-free), player's league/club,
 *   current unplayed match + opponent + deadline, open vacant slots, and VIP perks/free rewards (NO prices!)
 * - Strict topic guard: only assists with EFOOTBALL SUPERLIGA, refuses unrelated topics
 * - Detects escalations (dispute, tech loss, complaint, VIP/payment request, screenshot bug, live admin request)
 * - Manages `support_tickets` so admins can reply directly in Telegram via native Reply
 */
const config = require('../config');
const db = require('../db');
const { getUserLang } = require('./i18n');
const { findUserParticipant, getUserVipStatus } = require('./leagueHelper');
const { listVacantSlots } = require('./slotService');
const { VIP_REWARDS_TEXT, VIP_REWARDS_TEXT_PT } = require('./titlesService');
const { scheduleNeonSync } = require('./neonSync');
const { escapeHtml, notifyBothPlayersOfResult } = require('./botNotifier');
const { isRoundLockedForLeague } = require('./roundManager');
const { broadcast, broadcastMatchEvent } = require('./websocket');

const DAILY_LIMIT = 20;
const HISTORY_TTL_MS = 30 * 60 * 1000;
const MAX_HISTORY_TURNS = 6;
const GEMINI_MODEL_CHAIN = ['gemini-helium', 'gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'];

// Lightweight per-user short conversation memory (non-persistent, auto-pruned)
const conversationMemory = new Map();

/**
 * Current YYYY-MM-DD date string in Asia/Tashkent (UTC+5).
 */
function getTashkentDateKey(now = new Date()) {
  const shifted = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getDailyUsage(telegramId) {
  const tgId = String(telegramId || '').trim();
  const dateKey = getTashkentDateKey();
  if (!tgId) return { count: 0, limit: DAILY_LIMIT, remaining: DAILY_LIMIT, dateKey };
  try {
    const row = db.prepare('SELECT count FROM support_usage WHERE telegram_id = ? AND date_key = ?').get(tgId, dateKey);
    const count = Number(row?.count) || 0;
    return {
      count,
      limit: DAILY_LIMIT,
      remaining: Math.max(0, DAILY_LIMIT - count),
      dateKey
    };
  } catch (e) {
    return { count: 0, limit: DAILY_LIMIT, remaining: DAILY_LIMIT, dateKey };
  }
}

function incrementDailyUsage(telegramId) {
  const tgId = String(telegramId || '').trim();
  const dateKey = getTashkentDateKey();
  if (!tgId) return { count: 0, limit: DAILY_LIMIT, remaining: DAILY_LIMIT, dateKey };

  db.prepare(`
    INSERT INTO support_usage (telegram_id, date_key, count)
    VALUES (?, ?, 1)
    ON CONFLICT(telegram_id, date_key) DO UPDATE SET count = count + 1
  `).run(tgId, dateKey);

  // Prune old usage records older than 30 days to keep DB tidy
  try {
    const cutoff = getTashkentDateKey(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
    db.prepare('DELETE FROM support_usage WHERE date_key < ?').run(cutoff);
  } catch (e) {}

  scheduleNeonSync('support_usage');
  return getDailyUsage(tgId);
}

function formatDeadlineTashkent(isoStr, lang = 'uz') {
  if (!isoStr) return lang === 'pt' ? '23:30 (horário de Tashkent)' : '23:30 (Toshkent vaqti)';
  try {
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return String(isoStr);
    const shifted = new Date(dt.getTime() + 5 * 60 * 60 * 1000);
    const dd = String(shifted.getUTCDate()).padStart(2, '0');
    const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const hh = String(shifted.getUTCHours()).padStart(2, '0');
    const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
    return `${dd}.${mm} ${hh}:${mi} (UTC+5)`;
  } catch (e) {
    return String(isoStr);
  }
}

/**
 * Gather live DB context for a player to inject into Gemini.
 */
function buildPlayerContext(telegramId, lang = 'uz') {
  const tgId = String(telegramId || '').trim();
  const participant = findUserParticipant(tgId);
  const vipInfo = getUserVipStatus(tgId);
  const rulesText = db.getRulesText(lang);

  let league = null;
  let activeMatch = null;

  if (participant && participant.league_id) {
    league = db.prepare('SELECT id, code, name, season, current_round, total_rounds, round_deadline_at, status FROM leagues WHERE id = ?').get(participant.league_id);

    activeMatch = db.prepare(`
      SELECT m.id, m.round, m.status, m.home_participant_id, m.away_participant_id,
             m.home_score, m.away_score, m.agreed_time, m.proposed_time,
             h.player_name as home_name, h.club_name as home_club, h.username as home_username,
             a.player_name as away_name, a.club_name as away_club, a.username as away_username
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE (m.home_participant_id = ? OR m.away_participant_id = ?)
        AND m.status IN ('scheduled', 'live', 'submitted', 'disputed', 'postponed')
      ORDER BY
        CASE WHEN m.round = ? THEN 0 ELSE 1 END,
        m.round ASC,
        m.id ASC
      LIMIT 1
    `).get(participant.id, participant.id, league?.current_round || 1);
  }

  let matchSummary = lang === 'pt' ? 'Nenhuma partida pendente no momento.' : "Hozirda o'ynalmagan faol o'yin yo'q.";
  if (activeMatch && participant) {
    const isHome = Number(activeMatch.home_participant_id) === Number(participant.id);
    const oppClub = isHome ? (activeMatch.away_club || activeMatch.away_name) : (activeMatch.home_club || activeMatch.home_name);
    const oppUser = isHome ? activeMatch.away_username : activeMatch.home_username;
    const oppHandle = oppUser ? `@${String(oppUser).replace(/^@+/, '')}` : (lang === 'pt' ? 'sem @username' : "@username yo'q");
    const deadlineTxt = formatDeadlineTashkent(league?.round_deadline_at, lang);
    matchSummary = lang === 'pt'
      ? `Rodada ${activeMatch.round}, status: ${activeMatch.status}, adversário: ${oppClub} (${oppHandle}), horário combinado: ${activeMatch.agreed_time || 'não definido'}, prazo: ${deadlineTxt}`
      : `${activeMatch.round}-tur, holat: ${activeMatch.status}, raqib: ${oppClub} (${oppHandle}), kelishilgan vaqt: ${activeMatch.agreed_time || 'belgilanmagan'}, dedlayn: ${deadlineTxt}`;
  }

  let vacantSlots = [];
  try {
    vacantSlots = listVacantSlots() || [];
  } catch (e) {}

  const vacantSummary = vacantSlots.length > 0
    ? `${vacantSlots.length} ta bo'sh slot: ` + vacantSlots.slice(0, 8).map(v => `${v.leagueCode} Liga — ${v.club_name || "Bo'sh o'rin"} (${v.points} ochko, ${v.remainingMatches} o'yin qolgan)`).join('; ')
    : (lang === 'pt' ? 'Nenhuma vaga aberta (slot vago) no momento.' : "Hozirda aktiv ligalarda bo'sh (vacant) slotlar yo'q.");

  const vipRewards = lang === 'pt' ? VIP_REWARDS_TEXT_PT : VIP_REWARDS_TEXT;

  // Load latest active facts learned daily from official channel, group & support
  let activeFacts = [];
  try {
    activeFacts = db.prepare(`
      SELECT id, category, fact_text, source
      FROM ai_knowledge_base
      WHERE is_active = 1
      ORDER BY id DESC
      LIMIT 40
    `).all();
  } catch (e) {}

  const knowledgeBlock = activeFacts.length > 0
    ? [
        ``,
        `ENG SO'NGGI DOLZARB BILIMLAR BAZASI (KANAL VA GURUHDAN O'RGANILGAN — JAVOB BERISHDA ALBATTA HISOBGA OL):`,
        ...activeFacts.map(f => `- [${f.category}] ${f.fact_text}`)
      ]
    : [];

  return {
    lang,
    participant,
    league,
    activeMatch,
    vipInfo,
    vacantSlots,
    activeFacts,
    contextBlock: [
      `FOYDALANUVCHI TILI: ${lang === 'pt' ? 'Português (Brasil / pt-BR)' : "O'zbek tili (uz)"}`,
      `O'YINCHI HOLATI: ${participant ? `Ro'yxatdan o'tgan | Liga: ${league?.code || 'A'} Liga (${league?.name || ''}), Joriy tur: ${league?.current_round || 1}/${league?.total_rounds || 1} | Klub: ${participant.club_name || participant.player_name} | Ism: ${participant.player_name} | VIP: ${vipInfo.isVip ? vipInfo.vipType : 'yoq'}` : "Hali ligaga ro'yxatdan o'tmagan (tomoshabin/yangi foydalanuvchi)"}`,
      `JORIY O'YNALMAGAN O'YIN: ${matchSummary}`,
      `AKTIV LIGALARDAGI BO'SH (VACANT) SLOTLAR: ${vacantSummary}`,
      `VIP IMKONIYATLARI VA BEPUL MUKOFOTLAR (NARX AYTILMAYDI!):`,
      `- Kelajak turlarni oldindan ko'rish (skrinshot bloklangan), o'yinni ko'chirish so'rovi (yarim mavsumda 2 marta / 1 mavsumda 4 marta), mavsumlararo liga va klubni birinchi bo'lib tanlash, profilda va jadvalda oltin VIP ramkasi.`,
      `- ChL g'olibi: ${vipRewards.ucl}`,
      `- Liga chempioni (A/B/C/D): ${vipRewards.league}`,
      `- Chellenj Liga g'olibi: ${vipRewards.challenge}`,
      `- Ko'chma nishon qoidasi: ${vipRewards.rotatingRule}`,
      ...knowledgeBlock,
      ``,
      `RASMIY REGLAMENT (${lang.toUpperCase()}):`,
      rulesText
    ].join('\n')
  };
}

function detectEscalationKeyword(text = '') {
  const s = String(text || '').toLowerCase();
  const patterns = [
    /\b(jonli\s*admin|admin\s*bilan|adminga\s*bog|adminga\s*yoz|adminga\s*ula|operator|falar\s*com\s*admin|admin\s*ao\s*vivo|suporte\s*humano)\b/i,
    /\b(nizo|bahsli|shikoyat|disputa|reclama[çc][aã]o|den[uú]ncia|aldamchi|aldadi|cheat|hack|trapa[çc]a)\b/i,
    /\b(texnik\s*mag|texnik\s*g['’]?alaba|3\s*:\s*0|0\s*:\s*3|w\.?o\.?|wo\b|derrota\s*t[eé]cnica|vit[oó]ria\s*t[eé]cnica)\b/i,
    /\b(vip\s*(ol|sotib|kerak|yoq|narx|to['’]?lov|comprar|ativar|pre[çc]o)|to['’]?lov|chek|karta\s*raqam|pagamento|comprovante)\b/i,
    /\b(skrinshot\s*(xato|ishlam|o['’]?qim|yuklanm)|print\s*(erro|n[aã]o\s*funciona)|ocr\s*xato|bug|xatolik\s*chiq)\b/i
  ];
  return patterns.some(re => re.test(s));
}

function sanitizeNoVipPrice(reply, lang = 'uz') {
  let out = String(reply || '').trim();
  // Strip any accidental mention of VIP monetary figures
  if (/(10[\s\u00A0]?000|20[\s\u00A0]?000|29[\s\u00A0]?000|49[\s\u00A0]?000)\s*(so['’`]?m|uzs)/i.test(out)) {
    out = out.replace(/(10[\s\u00A0]?000|20[\s\u00A0]?000|29[\s\u00A0]?000|49[\s\u00A0]?000)\s*(so['’`]?m|uzs)/gi,
      lang === 'pt' ? '(consulte o admin)' : '(admin orqali)');
  }
  return out;
}

/**
 * Unescape a JSON string body (even if truncated mid-escape) into clean readable text.
 */
function unescapeJsonFragment(str) {
  if (!str) return '';
  let s = String(str);
  // Drop a dangling trailing backslash if truncated mid-escape
  s = s.replace(/\\+$/, (m) => (m.length % 2 === 1 ? m.slice(0, -1) : m));
  // Decode \uXXXX unicode escapes
  s = s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  // Decode standard JSON escapes
  s = s
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\"/g, '"')
    .replace(/\\\//g, '/')
    .replace(/\\\\/g, '\\');
  return s;
}

/**
 * Strip any leaked JSON wrapper / escape artifacts so raw `{"reply":...` or literal `\n`
 * can NEVER reach a Telegram user.
 */
function cleanLeakedJsonArtifacts(text) {
  let s = String(text || '').trim();
  // Remove markdown code fences if present
  s = s.replace(/^```(?:json|html|text)?\s*/i, '').replace(/\s*```$/i, '').trim();

  // If still looks like raw JSON starting with {"reply":
  if (/^\{\s*"reply"\s*:/i.test(s)) {
    const m = s.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (m && m[1]) {
      s = unescapeJsonFragment(m[1]);
    } else {
      s = s.replace(/^\{\s*"reply"\s*:\s*"?/i, '');
    }
  }

  // Strip trailing leaked JSON fields if truncated before closing brace
  s = s.replace(/",?\s*"(?:escalate|summary)"\s*:[\s\S]*$/i, '');
  s = s.replace(/"\s*\}\s*$/, '');

  // Normalize any leftover literal escaped newlines/quotes
  s = s
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"')
    .replace(/\\t/g, ' ');

  // Normalize excessive whitespace while preserving clean paragraph spacing
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

/**
 * Bulletproof parser for Gemini JSON output (handles full JSON, markdown-fenced JSON,
 * and truncated JSON gracefully without EVER returning raw JSON to the player).
 */
function parseSupportAiJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // 1. Standard JSON.parse
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && typeof parsed.reply === 'string') {
      return {
        reply: cleanLeakedJsonArtifacts(parsed.reply),
        escalate: Boolean(parsed.escalate),
        summary: typeof parsed.summary === 'string' ? cleanLeakedJsonArtifacts(parsed.summary) : ''
      };
    }
  } catch (e) {}

  // 2. Try extracting JSON object substring
  const objMatch = cleaned.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try {
      const parsed = JSON.parse(objMatch[0]);
      if (parsed && typeof parsed === 'object' && typeof parsed.reply === 'string') {
        return {
          reply: cleanLeakedJsonArtifacts(parsed.reply),
          escalate: Boolean(parsed.escalate),
          summary: typeof parsed.summary === 'string' ? cleanLeakedJsonArtifacts(parsed.summary) : ''
        };
      }
    } catch (e) {}
  }

  // 3. Truncated/broken JSON recovery: extract "reply", "escalate", "summary" fields directly
  const replyMatch = cleaned.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)/);
  if (replyMatch && replyMatch[1] !== undefined) {
    const escMatch = cleaned.match(/"escalate"\s*:\s*(true|false)/i);
    const sumMatch = cleaned.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)/);
    return {
      reply: cleanLeakedJsonArtifacts(unescapeJsonFragment(replyMatch[1])),
      escalate: escMatch ? escMatch[1].toLowerCase() === 'true' : false,
      summary: sumMatch ? cleanLeakedJsonArtifacts(unescapeJsonFragment(sumMatch[1])) : ''
    };
  }

  // 4. Plain text fallback (guaranteed clean of JSON tokens)
  return {
    reply: cleanLeakedJsonArtifacts(cleaned),
    escalate: false,
    summary: ''
  };
}

/**
 * Safely format an AI response into clean Telegram HTML:
 * - Converts markdown **bold** and ### headings into <b>...</b>
 * - Escapes all untrusted HTML characters while preserving balanced <b>, <i>, <code> tags
 * - Guarantees Telegram `parse_mode: 'HTML'` will never fail on malformed/unclosed tags
 */
function formatSafeTelegramHtml(rawReply) {
  let s = cleanLeakedJsonArtifacts(rawReply);
  if (!s) return '';

  // Convert markdown headings (### Title) and **bold** into <b>...</b>
  s = s.replace(/^#{1,4}\s+(.+)$/gm, '<b>$1</b>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  // Replace leading "* " or "- " markdown list markers with clean bullet "• "
  s = s.replace(/^[\t ]*[-*]\s+/gm, '• ');

  // Protect whitelisted Telegram tags with unique placeholders before escaping HTML
  const tokens = [];
  const tokenPrefix = '\uE000TG';
  const tokenSuffix = '\uE001';
  s = s.replace(/<\/?(b|strong|i|em|code)>/gi, (match, tagName) => {
    const lower = tagName.toLowerCase();
    const normTag = lower === 'strong' ? 'b' : (lower === 'em' ? 'i' : lower);
    const isClose = match.startsWith('</');
    const idx = tokens.length;
    tokens.push({ tag: normTag, close: isClose });
    return `${tokenPrefix}${idx}${tokenSuffix}`;
  });

  // Escape all remaining raw HTML entities
  s = s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Restore ONLY properly nested & balanced tags (prevents Telegram 400 HTML parse errors)
  const openStack = [];
  s = s.replace(/\uE000TG(\d+)\uE001/g, (_, idxStr) => {
    const tok = tokens[Number(idxStr)];
    if (!tok) return '';
    if (!tok.close) {
      openStack.push(tok.tag);
      return `<${tok.tag}>`;
    }
    const topIdx = openStack.lastIndexOf(tok.tag);
    if (topIdx === -1) return ''; // Ignore orphan closing tag
    // Close any inner unclosed tags cleanly before closing target
    let closing = '';
    while (openStack.length - 1 >= topIdx) {
      closing += `</${openStack.pop()}>`;
    }
    return closing;
  });

  // Auto-close any unclosed tags at end of message
  while (openStack.length > 0) {
    s += `</${openStack.pop()}>`;
  }

  return s.replace(/\n{3,}/g, '\n\n').trim();
}

function getHistory(telegramId) {
  const entry = conversationMemory.get(String(telegramId));
  if (!entry) return [];
  if (Date.now() - entry.updatedAt > HISTORY_TTL_MS) {
    conversationMemory.delete(String(telegramId));
    return [];
  }
  return entry.messages;
}

function pushHistory(telegramId, role, text) {
  const key = String(telegramId);
  const prev = getHistory(key);
  prev.push({ role, text: String(text || '').slice(0, 600) });
  while (prev.length > MAX_HISTORY_TURNS) prev.shift();
  conversationMemory.set(key, { updatedAt: Date.now(), messages: prev });
}

function clearHistory(telegramId) {
  conversationMemory.delete(String(telegramId));
}

/**
 * Ask Gemini Support AI with daily 20-question limit and real DB context.
 */
async function askSupportAi(telegramId, userMessage, tgUser = null) {
  const tgId = String(telegramId || '').trim();
  const lang = getUserLang(db, tgId);
  const cleanMsg = String(userMessage || '').trim();

  // 1. Check daily quota (20/day in Asia/Tashkent)
  const usageBefore = getDailyUsage(tgId);
  if (usageBefore.count >= DAILY_LIMIT) {
    const limitReply = lang === 'pt'
      ? `Seu limite diário de ajuda com IA (${DAILY_LIMIT}/${DAILY_LIMIT}) acabou. Se for um assunto importante, toque no botão «👨‍💻 Admin ao vivo».`
      : `Bugungi AI yordam limitingiz (${DAILY_LIMIT}/${DAILY_LIMIT}) tugadi. Muhim masala bo'lsa «👨‍💻 Jonli admin» tugmasini bosing.`;
    return {
      limitReached: true,
      reply: limitReply,
      escalate: false,
      summary: '',
      used: usageBefore.count,
      limit: DAILY_LIMIT,
      remaining: 0,
      lang
    };
  }

  const ctxData = buildPlayerContext(tgId, lang);
  const keywordEscalate = detectEscalationKeyword(cleanMsg);

  // Increment usage count for this real question
  const usageAfter = incrementDailyUsage(tgId);

  // 2. Call Gemini API with automatic fallback chain: gemini-helium -> gemini-4-hydrogen -> gemini-2.5-flash
  let aiReply = '';
  let aiEscalate = keywordEscalate;
  let aiSummary = cleanMsg.slice(0, 140);
  let modelUsed = null;

  if (config.geminiApiKey) {
    const systemInstruction = [
      `Sen EFOOTBALL SUPERLIGA rasmiy Telegram botining samimiy va tajribali AI admin yordamchisisan.`,
      `QAT'IY QOIDALAR:`,
      `1. Javobingni FAQAT foydalanuvchining tilida yoz: ${lang === 'pt' ? 'Português do Brasil (pt-BR)' : "O'zbek tili (lotin alifbosida)"}.`,
      `2. Xuddi tirik, samimiy admin yozgandek tabiiy, lo'nda va tushunarli javob ber.`,
      `3. FORMATLASH QOIDALARI (JUDA MUHIM):`,
      `   - Sarlavha va muhim so'zlar uchun Telegram HTML <b>...</b> tegidan foydalan.`,
      `   - Har bir bo'lim va paragraf orasida albatta bo'sh qator (ikki marta Enter) qo'y — matn bir-biriga yopishib qolmasin.`,
      `   - Ro'yxatlar uchun faqat toza punkt belgisi (• ) ishlat.`,
      `   - Ortiqcha "/" (slash), markdown "###", "**", yoki texnik belgilar ishlatma.`,
      `4. FAQAT EFOOTBALL SUPERLIGA (qoidalar, jadval, o'yinlar, dedlayn, Puskas, ChL, Chellenj Liga, bo'sh slotlar, VIP imkoniyatlari, bot va Mini App) haqida yordam ber. Begona mavzularda (she'r, matematika, uy ishi, kod yozish, tarix, ob-havo va h.k.) qat'iyan rad et va aynan shunday javob ber: "${lang === 'pt' ? 'Eu ajudo apenas com assuntos da EFOOTBALL SUPERLIGA.' : "Men faqat EFOOTBALL SUPERLIGA bo'yicha yordam beraman."}"`,
      `5. VIP NARXLARINI HECH QACHON AYTMA (so'm, UZS, KGS, dollar, real narxi aytilmasin!). Agar foydalanuvchi VIP narxi yoki sotib olish haqida so'rasa, VIP imkoniyatlarini va chempionlarga bepul berilishini ayt, ulanish uchun jonli adminga yo'naltir va "escalate": true qil.`,
      `6. HECH QACHON o'zboshimchalik bilan natija o'zgartirish, 3:0 texnik g'alaba yozish, jarimani olib tashlash yoki VIP yoqishga va'da berma — buni faqat jonli Admin amalga oshirishini tushuntir.`,
      `7. Agar foydalanuvchi nizo (dispute), texnik mag'lubiyat (0:3), shikoyat, to'lov yoki VIP olish, skrinshot xatosi yoki jonli admin bilan bog'lanishni so'rasa, "escalate": true qil va "summary" maydoniga admin uchun o'zbekcha 1 jumlalik qisqa xulosa yoz.`,
      ``,
      `HOZIRGI REAL BAZA MA'LUMOTLARI:`,
      ctxData.contextBlock
    ].join('\n');

    const history = getHistory(tgId);
    const contents = [
      ...history.map(h => ({
        role: h.role === 'model' ? 'model' : 'user',
        parts: [{ text: h.text }]
      })),
      { role: 'user', parts: [{ text: cleanMsg }] }
    ];

    const basePayload = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: {
        temperature: 0.35,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            reply: { type: 'STRING' },
            escalate: { type: 'BOOLEAN' },
            summary: { type: 'STRING' }
          },
          required: ['reply', 'escalate', 'summary']
        }
      }
    };

    let lastErr = null;
    for (const modelName of GEMINI_MODEL_CHAIN) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 16000);
      try {
        const modelPayload = {
          ...basePayload,
          generationConfig: {
            ...basePayload.generationConfig,
            ...(modelName !== 'gemini-2.5-flash' ? { thinkingConfig: { thinkingBudget: 512 } } : {})
          }
        };
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify(modelPayload)
        });

        if (!response.ok) {
          const errBody = await response.text().catch(() => '');
          throw new Error(`${modelName} HTTP ${response.status}: ${errBody.slice(0, 180)}`);
        }

        const data = await response.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        // Prefer non-thought text part when thinking models return multiple parts
        const textPart = parts.find(p => p && typeof p.text === 'string' && !p.thought) || parts.find(p => p && typeof p.text === 'string');
        const rawText = textPart?.text || '';
        if (!rawText) throw new Error(`${modelName} returned empty text`);

        const parsed = parseSupportAiJson(rawText);
        if (parsed && parsed.reply) {
          aiReply = sanitizeNoVipPrice(parsed.reply, lang);
          aiEscalate = Boolean(parsed.escalate) || keywordEscalate;
          aiSummary = String(parsed.summary || cleanMsg).trim().slice(0, 220);
        }
        if (!aiReply) throw new Error(`${modelName} produced empty cleaned reply`);
        modelUsed = modelName;
        break;
      } catch (err) {
        lastErr = err;
        console.warn(`⚠️ [SupportAI] Model ${modelName} failed, trying fallback:`, err.message);
      } finally {
        clearTimeout(timer);
      }
    }

    if (!aiReply && lastErr) {
      console.error('⚠️ [SupportAI] All Gemini models failed:', lastErr.message);
      if (typeof db.logSystemError === 'function') {
        db.logSystemError('bot', 'supportAiService:gemini', lastErr.message, lastErr.stack || '');
      }
    }
  }

  // Fallback if Gemini key missing or API error
  if (!aiReply) {
    if (aiEscalate) {
      aiReply = lang === 'pt'
        ? 'Sua solicitação requer atenção de um administrador. Encaminhei sua mensagem ao admin ao vivo!'
        : "Sizning murojaatingiz jonli admin tekshiruvini talab qiladi. Xabaringiz adminga yuborildi, tez orada javob olasiz!";
    } else {
      aiReply = lang === 'pt'
        ? 'No momento o assistente de IA está temporariamente indisponível. Consulte o Regulamento Oficial ou toque em «👨‍💻 Admin ao vivo».'
        : "Hozircha AI yordamchi vaqtincha band. Rasmiy qoidalarni ko'rishingiz yoki «👨‍💻 Jonli adminga yozish» tugmasi orqali murojaat qoldirishingiz mumkin.";
    }
  }

  pushHistory(tgId, 'user', cleanMsg);
  pushHistory(tgId, 'model', aiReply);

  return {
    limitReached: false,
    reply: aiReply,
    escalate: aiEscalate,
    summary: aiSummary || cleanMsg.slice(0, 180),
    modelUsed,
    used: usageAfter.count,
    limit: DAILY_LIMIT,
    remaining: usageAfter.remaining,
    lang,
    participant: ctxData.participant,
    league: ctxData.league
  };
}

/**
 * Create a support ticket in SQLite + schedule Neon sync.
 */
function createSupportTicket({ telegramId, username = null, playerName = '', clubName = '', leagueCode = '', userMessage = '', aiSummary = '' }) {
  const tgId = String(telegramId || '').trim();
  const participant = findUserParticipant(tgId);
  let resolvedLeagueCode = leagueCode || '';
  if (!resolvedLeagueCode && participant?.league_id) {
    const l = db.prepare('SELECT code FROM leagues WHERE id = ?').get(participant.league_id);
    resolvedLeagueCode = l?.code || '';
  }

  const finalUsername = username || participant?.username || null;
  const finalPlayerName = playerName || participant?.player_name || participant?.first_name || 'Foydalanuvchi';
  const finalClubName = clubName || participant?.club_name || '';

  const info = db.prepare(`
    INSERT INTO support_tickets (
      telegram_id, username, player_name, club_name, league_code,
      user_message, ai_summary, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', CURRENT_TIMESTAMP)
  `).run(
    tgId,
    finalUsername ? String(finalUsername).replace(/^@+/, '') : null,
    String(finalPlayerName).slice(0, 100),
    String(finalClubName).slice(0, 100),
    String(resolvedLeagueCode).toUpperCase().slice(0, 10),
    String(userMessage || '').trim().slice(0, 1500),
    String(aiSummary || userMessage || '').trim().slice(0, 400)
  );

  scheduleNeonSync('create_support_ticket');
  return db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(info.lastInsertRowid);
}

function attachTicketAdminMessages(ticketId, adminMsgRefs = []) {
  const refs = Array.isArray(adminMsgRefs) ? adminMsgRefs.filter(r => r && r.messageId) : [];
  const firstMsgId = refs.length ? Number(refs[0].messageId) : null;
  db.prepare(`
    UPDATE support_tickets
    SET admin_msg_id = ?, admin_msg_ids_json = ?
    WHERE id = ?
  `).run(firstMsgId, JSON.stringify(refs), Number(ticketId));
  scheduleNeonSync('attach_ticket_admin_msgs');
}

/**
 * Find the matching support ticket when an admin replies to a ticket alert in Telegram.
 */
function findTicketByAdminReply(adminChatId, replyToMessageId, repliedText = '') {
  const msgId = Number(replyToMessageId);
  const chatIdStr = String(adminChatId || '').trim();

  // 1. Direct match on admin_msg_id
  if (Number.isFinite(msgId) && msgId > 0) {
    const direct = db.prepare('SELECT * FROM support_tickets WHERE admin_msg_id = ? ORDER BY id DESC LIMIT 1').get(msgId);
    if (direct) return direct;

    // 2. Match inside admin_msg_ids_json (for 2nd/3rd admin chat)
    const recent = db.prepare('SELECT * FROM support_tickets ORDER BY id DESC LIMIT 80').all();
    for (const t of recent) {
      try {
        const refs = JSON.parse(t.admin_msg_ids_json || '[]');
        if (Array.isArray(refs) && refs.some(r => Number(r.messageId) === msgId && (!chatIdStr || String(r.chatId) === chatIdStr))) {
          return t;
        }
      } catch (e) {}
    }
  }

  // 3. Fallback: parse "Murojaat #123" from the replied alert message text
  const m = String(repliedText || '').match(/Murojaat\s*#(\d+)/i);
  if (m) {
    const tid = parseInt(m[1], 10);
    if (Number.isFinite(tid)) {
      return db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(tid) || null;
    }
  }

  return null;
}

function markTicketAnswered(ticketId) {
  db.prepare("UPDATE support_tickets SET status = 'answered' WHERE id = ?").run(Number(ticketId));
  scheduleNeonSync('support_ticket_answered');
}

// ============================================================================
// AI-ASSISTED MATCH SCORE SUBMISSION ENGINE (UZ & PT-BR, 3 STRICT RULES)
// ============================================================================

function formatSupportPlayerMention({ username, firstName, playerName, telegramId } = {}) {
  const cleanU = username ? String(username).trim().replace(/^@+/, '') : '';
  if (cleanU && cleanU.toLowerCase() !== 'undefined' && cleanU.toLowerCase() !== 'null') {
    return `@${escapeHtml(cleanU)}`;
  }
  const safeName = escapeHtml(String(firstName || playerName || "O'yinchi").trim() || "O'yinchi");
  const cleanId = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (/^\d+$/.test(cleanId)) {
    return `<a href="tg://user?id=${cleanId}">${safeName}</a>`;
  }
  return safeName;
}

/**
 * Extract an explicit round number mentioned by the user (UZ & PT-BR).
 * Examples: "9-tur", "8 turga", "15-tur natijasi", "rodada 9", "9ª rodada".
 */
function extractRequestedRound(text = '') {
  const s = String(text || '');
  const mUz = s.match(/(?:^|[^\d])(\d{1,2})\s*[-–]?\s*tur(?:da|ga|ni|ning|i)?\b/i);
  if (mUz) {
    const n = parseInt(mUz[1], 10);
    if (Number.isFinite(n) && n >= 1 && n <= 60) return n;
  }
  const mPt1 = s.match(/\brodada\s*#?\s*(\d{1,2})\b/i);
  if (mPt1) {
    const n = parseInt(mPt1[1], 10);
    if (Number.isFinite(n) && n >= 1 && n <= 60) return n;
  }
  const mPt2 = s.match(/(?:^|[^\d])(\d{1,2})\s*[ªa°]?\s*rodada\b/i);
  if (mPt2) {
    const n = parseInt(mPt2[1], 10);
    if (Number.isFinite(n) && n >= 1 && n <= 60) return n;
  }
  return null;
}

/**
 * Detect whether a user's message is asking to submit a match score (UZ & PT-BR).
 * Deliberately ignores W.O./technical win/dispute/complaint requests so those escalate to Live Admin.
 */
function detectScoreSubmissionIntent(text = '', inPendingFlow = false) {
  const s = String(text || '').trim();
  if (!s) return false;

  // Never intercept technical win / dispute / complaint / rule questions as score entry
  const isDisputeOrWo = /\b(texnik|w\.?o\.?|wo\b|nizo|bahsli|shikoyat|rad\s*et|raqib\s*kirmadi|kirmayapti|aldamchi|disputa|reclama[çc][aã]o|derrota\s*t[eé]cnica|vit[oó]ria\s*t[eé]cnica|advers[aá]rio\s*n[aã]o\s*(entrou|apareceu))\b/i.test(s);
  if (isDisputeOrWo) return false;

  // If user is already inside Step 1 ("write your score"), check for score or affirmative/cancel
  if (inPendingFlow) {
    if (/(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/.test(s)) return true;
    if (/^(ha|xa|yes|sim|to['’]?g['’]?ri|aynan|shunday)\b/i.test(s)) return true;
    if (extractRequestedRound(s) !== null) return true;
  }

  // Question about HOW rules work (not requesting submission right now)
  const isPureQuestion = /\b(qanday\s+(kirit|yoz|o['’]?yna)|qoidalar|reglament|como\s+(funciona|registrar|enviar)|quais\s+s[aã]o\s+as\s+regras)\b/i.test(s)
    && !/(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/.test(s);
  if (isPureQuestion) return false;

  // Explicit score entry command phrases (UZ & PT-BR)
  if (/\b(natija(?:ni|m|mni)?\s*(?:kirit|yoz|qo['’]?y|saqla)|hisob(?:ni|im|imni)?\s*(?:kirit|yoz|qo['’]?y|saqla)|o['’]?yin\s*natija(?:si|sini)?\s*(?:kirit|yoz)|kiritib\s*ber|yozib\s*qo['’]?y|yozib\s*ber|registrar\s*(?:o\s*)?(?:placar|resultado)|lan[çc]ar\s*(?:o\s*)?(?:placar|resultado)|colocar\s*(?:o\s*)?(?:placar|resultado)|enviar\s*(?:o\s*)?(?:placar|resultado)|inserir\s*(?:o\s*)?(?:placar|resultado))\b/i.test(s)) {
    return true;
  }

  // Score pattern combined with match outcome or round mention (e.g., "3-1 yutdim", "2:2 durang", "9-tur 3-1", "ganhei 3-1")
  const hasScorePair = /(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/.test(s);
  if (hasScorePair) {
    const looksLikeTimeOrRange = /\b(soat|gacha|o['’]?rin|lugar|colocado|daqiqa|min|tur\s*davom|toshkent|hor[aá]rio)\b/i.test(s);
    if (!looksLikeTimeOrRange) {
      if (/\b(yutdim|yutdik|yutqazdim|yutqazdik|durang|g['’]?alaba|mag['’]?lub|o['’]?ynadik|bo['’]?ldi|hisob|natija|ganhei|venci|perdi|empatei|empate|placar|resultado|jogo|partida)\b/i.test(s) || extractRequestedRound(s) !== null) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Parse (homeScore, awayScore) accurately from player text without confusing Home vs Away.
 * Priority:
 * 1. Explicit club name order around score (e.g. "Real Madrid 3-1 Arsenal" vs "Arsenal 1-3 Real Madrid")
 * 2. Win/loss verb ("yutdim"/"ganhei" -> player has higher score; "yutqazdim"/"perdi" -> player has lower score)
 * 3. Default: first number is the sender's goals, second is opponent's goals (matches Step 1 prompt)
 */
function extractMatchScores(text = '', match = null, isHome = true) {
  const s = String(text || '');
  // Strip explicit round tokens like "9-tur" so "9-tur" is never confused with a score
  const cleaned = s
    .replace(/\b\d{1,2}\s*[-–]?\s*tur(?:da|ga|ni|ning|i)?\b/gi, ' ')
    .replace(/\b\d{1,2}\s*[ªa°]?\s*rodada\b/gi, ' ')
    .replace(/\brodada\s*#?\s*\d{1,2}\b/gi, ' ')
    .replace(/\b\d{1,2}\s*:\s*\d{2}\s*(?:gacha|da|soat|utc|h)\b/gi, ' ');

  const scoreMatch = cleaned.match(/(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/);
  if (!scoreMatch) return null;

  const n1 = parseInt(scoreMatch[1], 10);
  const n2 = parseInt(scoreMatch[2], 10);
  if (!Number.isFinite(n1) || !Number.isFinite(n2) || n1 < 0 || n2 < 0 || n1 > 30 || n2 > 30) {
    return null;
  }

  // Avoid mistaking clock times like 21:30 or 23:30 for scores
  if (n2 >= 30 && scoreMatch[0].includes(':')) return null;

  const scoreIdx = scoreMatch.index || 0;
  const lower = cleaned.toLowerCase();

  // Helper to locate a club/player name in text
  const findNameIndex = (clubName, playerName) => {
    const candidates = [clubName, playerName]
      .filter(Boolean)
      .map(v => String(v).trim().toLowerCase())
      .filter(v => v.length >= 3);
    // Also add distinctive single words >= 4 chars (e.g., "real", "arsenal", "milan", "inter", "barca")
    for (const c of [...candidates]) {
      c.split(/\s+/).forEach(w => {
        if (w.length >= 4 && !['club', 'real', 'city', 'united', 'sporting', 'atletico', 'borussia'].includes(w)) {
          candidates.push(w);
        }
      });
    }
    let best = -1;
    for (const cand of candidates) {
      const idx = lower.indexOf(cand);
      if (idx !== -1 && (best === -1 || idx < best)) {
        best = idx;
      }
    }
    return best;
  };

  if (match) {
    const homeIdx = findNameIndex(match.home_club, match.home_name);
    const awayIdx = findNameIndex(match.away_club, match.away_name);

    // 1. Both clubs mentioned -> follow exact order in user's message
    if (homeIdx !== -1 && awayIdx !== -1 && homeIdx !== awayIdx) {
      return homeIdx < awayIdx
        ? { homeScore: n1, awayScore: n2 }
        : { homeScore: n2, awayScore: n1 };
    }
    // 1b. Only one club mentioned BEFORE the score -> n1 belongs to that club
    if (homeIdx !== -1 && homeIdx < scoreIdx && awayIdx === -1) {
      return { homeScore: n1, awayScore: n2 };
    }
    if (awayIdx !== -1 && awayIdx < scoreIdx && homeIdx === -1) {
      return { homeScore: n2, awayScore: n1 };
    }
  }

  // 2. Win/Loss verbs
  const saidWon = /\b(yutdim|yutdik|g['’]?alaba|ganhei|venci)\b/i.test(lower);
  const saidLost = /\b(yutqazdim|yutqazdik|mag['’]?lub|perdi)\b/i.test(lower);

  let myScore = n1;
  let oppScore = n2;
  if (saidWon && !saidLost) {
    myScore = Math.max(n1, n2);
    oppScore = Math.min(n1, n2);
  } else if (saidLost && !saidWon) {
    myScore = Math.min(n1, n2);
    oppScore = Math.max(n1, n2);
  }

  return isHome
    ? { homeScore: myScore, awayScore: oppScore }
    : { homeScore: oppScore, awayScore: myScore };
}

function getLeagueAndParticipantForSupport(database, telegramId) {
  const tgId = String(telegramId || '').trim();
  const participant = database.prepare(`
    SELECT p.*, l.code as league_code, l.name as league_name, l.status as league_status,
           l.current_round as league_current_round, l.total_rounds as league_total_rounds,
           l.round_completed as league_round_completed, l.round_locks_json as league_round_locks_json
    FROM participants p
    JOIN leagues l ON p.league_id = l.id
    WHERE p.telegram_id = ? AND p.status = 'active' AND l.status != 'completed'
    ORDER BY CASE WHEN l.status = 'active' THEN 0 ELSE 1 END, p.id DESC
    LIMIT 1
  `).get(tgId);
  return participant || null;
}

/**
 * Evaluate a player's AI match submission request against the 3 STRICT RULES:
 *  A) Closed / unopened round (requestedRound > current_round OR round_completed === 1 OR locked) -> REJECT
 *  B) Already finished or submitted -> REJECT with existing score
 *  C) Open current round scheduled match -> Step 1 (ask score) or Step 2 (inline confirmation buttons)
 */
function evaluateAiMatchSubmission(telegramId, { rawText = '', requestedRound = null, lang = null, screenshotUrl = null, dbRef = null } = {}) {
  const database = dbRef || db;
  const tgId = String(telegramId || '').trim();
  const userLang = lang || (dbRef ? 'uz' : getUserLang(database, tgId));
  const isPt = userLang === 'pt';

  const part = getLeagueAndParticipantForSupport(database, tgId);
  if (!part) {
    return {
      ok: false,
      code: 'NOT_REGISTERED',
      stage: 'rejected',
      htmlReply: isPt
        ? `❌ <b>Você ainda não está inscrito em nenhuma liga ativa.</b>\n\nPara registrar resultados, entre primeiro em uma liga pelo Mini App.`
        : `❌ <b>Siz hali faol ligada ro'yxatdan o'tmagansiz.</b>\n\nNatija kiritish uchun avval Mini App orqali ligaga qo'shiling.`
    };
  }

  const leagueCode = String(part.league_code || 'A').toUpperCase();
  const currentRound = Number(part.league_current_round) || 1;
  const roundCompleted = Number(part.league_round_completed) === 1;
  const parsedRound = requestedRound !== null ? Number(requestedRound) : extractRequestedRound(rawText);
  const targetRound = Number.isFinite(parsedRound) && parsedRound >= 1 ? parsedRound : currentRound;

  const leagueMeta = {
    status: part.league_status,
    current_round: currentRound,
    round_locks_json: part.league_round_locks_json
  };

  // =====================================================================
  // RULE A: Closed / Unopened Round -> STRICTLY REJECT, WRITE NOTHING!
  // =====================================================================
  if (targetRound > currentRound) {
    return {
      ok: false,
      code: 'ROUND_NOT_OPEN',
      stage: 'rejected',
      requestedRound: targetRound,
      currentRound,
      htmlReply: isPt
        ? `❌ <b>A ${targetRound}ª rodada ainda não foi aberta (fechada).</b>\n\nNão é possível registrar resultado em rodada fechada! No momento apenas a <b>${currentRound}ª rodada</b> está aberta.`
        : `❌ <b>${targetRound}-tur hali ochilmagan (yopiq).</b>\n\nYopiq turga natija kiritish mumkin emas! Hozir faqat <b>${currentRound}-tur</b> ochiq.`
    };
  }

  if (part.league_status !== 'active' || roundCompleted || isRoundLockedForLeague(leagueMeta, targetRound)) {
    return {
      ok: false,
      code: 'ROUND_CLOSED',
      stage: 'rejected',
      requestedRound: targetRound,
      currentRound,
      htmlReply: isPt
        ? `❌ <b>A ${targetRound}ª rodada está fechada no momento.</b>\n\nNão é possível registrar resultado em rodada fechada! Aguarde o admin abrir a próxima rodada (rodada atual: <b>${currentRound}ª rodada</b>).`
        : `❌ <b>${targetRound}-tur hali ochilmagan (yopiq).</b>\n\nYopiq turga natija kiritish mumkin emas! Hozirgi holatda faqat faol ochiq turga natija kiritiladi (joriy tur: <b>${currentRound}-tur</b>).`
    };
  }

  // Lookup player's match for targetRound
  const match = database.prepare(`
    SELECT m.*,
      h.player_name as home_name, h.first_name as home_first_name, h.username as home_username,
      h.club_name as home_club, h.telegram_id as home_tg, h.status as home_status,
      a.player_name as away_name, a.first_name as away_first_name, a.username as away_username,
      a.club_name as away_club, a.telegram_id as away_tg, a.status as away_status,
      l.code as league_code, l.name as league_name, l.status as league_status,
      l.current_round as league_current_round, l.round_completed as league_round_completed,
      l.round_locks_json as league_round_locks_json
    FROM matches m
    JOIN leagues l ON m.league_id = l.id
    JOIN participants h ON m.home_participant_id = h.id
    JOIN participants a ON m.away_participant_id = a.id
    WHERE m.league_id = ? AND m.round = ?
      AND (m.home_participant_id = ? OR m.away_participant_id = ?)
    ORDER BY m.id ASC
    LIMIT 1
  `).get(part.league_id, targetRound, part.id, part.id);

  if (!match) {
    return {
      ok: false,
      code: 'MATCH_NOT_FOUND',
      stage: 'rejected',
      requestedRound: targetRound,
      currentRound,
      htmlReply: isPt
        ? `ℹ️ Na <b>${targetRound}ª rodada</b> você não tem partida agendada (ou está de folga nesta rodada).`
        : `ℹ️ Sizda <b>${targetRound}-tur</b> uchun belgilangan uchrashuv topilmadi (yoki bu turda dam olasiz).`
    };
  }

  const homeClub = escapeHtml(match.home_club || match.home_name || 'Mezbon');
  const awayClub = escapeHtml(match.away_club || match.away_name || 'Mehmon');

  // =====================================================================
  // RULE B: Already Finished or Submitted -> STRICTLY REJECT WITH SCORE!
  // =====================================================================
  if (match.status === 'finished' || match.status === 'confirmed') {
    return {
      ok: false,
      code: 'ALREADY_FINISHED',
      stage: 'rejected',
      match,
      htmlReply: isPt
        ? `✅ <b>O resultado da ${match.round}ª rodada já foi registrado e confirmado</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).\n\nNão é possível registrar novamente. Se houver algum erro no placar, toque no botão «👨‍💻 Falar com Admin ao vivo».`
        : `✅ <b>${match.round}-tur natijangiz allaqachon kiritilgan va tasdiqlangan</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).\n\nQayta kiritib bo'lmaydi. Agar hisobda xatolik bo'lsa, «👨‍💻 Jonli adminga yozish» tugmasini bosing.`
    };
  }

  if (match.status === 'submitted') {
    return {
      ok: false,
      code: 'ALREADY_SUBMITTED',
      stage: 'rejected',
      match,
      htmlReply: isPt
        ? `⏳ <b>O resultado da ${match.round}ª rodada</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) já foi enviado e aguarda a confirmação do adversário.`
        : `⏳ <b>${match.round}-tur natijasi</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) allaqachon kiritilgan va raqib tasdig'ini kutyapti.`
    };
  }

  if (match.status === 'disputed') {
    return {
      ok: false,
      code: 'MATCH_DISPUTED',
      stage: 'rejected',
      match,
      escalateSuggested: true,
      htmlReply: isPt
        ? `⚠️ A partida da <b>${match.round}ª rodada</b> (<b>${homeClub} vs ${awayClub}</b>) está em <b>disputa</b>.\n\nAguarde a decisão do admin ou toque em «👨‍💻 Falar com Admin ao vivo».`
        : `⚠️ <b>${match.round}-tur</b> uchrashuvi (<b>${homeClub} vs ${awayClub}</b>) hozir <b>bahsli (nizo)</b> holatda.\n\nYechim uchun «👨‍💻 Jonli adminga yozish» tugmasini bosing.`
    };
  }

  if (match.status === 'cancelled') {
    return {
      ok: false,
      code: 'MATCH_CANCELLED',
      stage: 'rejected',
      match,
      htmlReply: isPt
        ? `🚫 A partida da <b>${match.round}ª rodada</b> (<b>${homeClub} vs ${awayClub}</b>) foi cancelada.`
        : `🚫 <b>${match.round}-tur</b> uchrashuvi (<b>${homeClub} vs ${awayClub}</b>) bekor qilingan.`
    };
  }

  // Strictly enforce match.round === currentRound and match.status === 'scheduled'
  if (match.round !== currentRound) {
    return {
      ok: false,
      code: 'ROUND_NOT_CURRENT',
      stage: 'rejected',
      requestedRound: match.round,
      currentRound,
      htmlReply: isPt
        ? `❌ <b>A ${match.round}ª rodada já foi encerrada (fechada).</b>\n\nNo momento apenas a <b>${currentRound}ª rodada</b> está aberta para envio de placar. Se precisar ajustar uma rodada anterior, toque em «👨‍💻 Falar com Admin ao vivo».`
        : `❌ <b>${match.round}-tur yopilgan.</b>\n\nHozir faqat joriy <b>${currentRound}-tur</b> ochiq. Eski tur bo'yicha yordam kerak bo'lsa «👨‍💻 Jonli adminga yozish» tugmasini bosing.`
    };
  }

  if (match.status !== 'scheduled') {
    return {
      ok: false,
      code: 'MATCH_NOT_SCHEDULED',
      stage: 'rejected',
      match,
      htmlReply: isPt
        ? `ℹ️ Esta partida da <b>${match.round}ª rodada</b> está com status <b>${escapeHtml(match.status)}</b>. Para alterar, fale com o admin ao vivo.`
        : `ℹ️ <b>${match.round}-tur</b> o'yiningiz hozir <b>${escapeHtml(match.status)}</b> holatida. Zarur bo'lsa «👨‍💻 Jonli adminga yozish» tugmasini bosing.`
    };
  }

  // =====================================================================
  // RULE C: Open current round scheduled match -> Step 1 or Step 2
  // =====================================================================
  const isHome = Number(match.home_participant_id) === Number(part.id);
  const myClub = escapeHtml(isHome ? (match.home_club || match.home_name) : (match.away_club || match.away_name));
  const oppClub = escapeHtml(isHome ? (match.away_club || match.away_name) : (match.home_club || match.home_name));
  const oppMention = formatSupportPlayerMention(isHome
    ? { username: match.away_username, firstName: match.away_first_name, playerName: match.away_name, telegramId: match.away_tg }
    : { username: match.home_username, firstName: match.home_first_name, playerName: match.home_name, telegramId: match.home_tg }
  );

  const scores = extractMatchScores(rawText, match, isHome);

  // Step 1: Ask player to confirm opponent & enter score
  if (!scores) {
    const screenshotLine = screenshotUrl
      ? (isPt ? `\n\n📸 <i>Print recebido e salvo para esta partida!</i>` : `\n\n📸 <i>Skrinshot qabul qilindi va ushbu o'yinga biriktirildi!</i>`)
      : '';
    const htmlReply = isPt
      ? `Siz <b>Liga ${escapeHtml(leagueCode)} — ${myClub}</b>.`
          .replace('Siz ', 'Você joga pela ') +
        `\n\nSeu adversário na <b>${match.round}ª rodada</b> atual: <b>${oppClub}</b> (${oppMention}).${screenshotLine}\n\n` +
        `A partida foi mesmo contra esse adversário? Se <b>Sim</b>, escreva o placar (exemplo: <code>3-1</code> — primeiro os seus gols, ou <code>${homeClub} 3-1 ${awayClub}</code>).`
      : `Siz <b>${escapeHtml(leagueCode)} Liga — ${myClub}</b> jamoasisiz.\n\n` +
        `Joriy <b>${match.round}-tur</b>dagi raqibingiz: <b>${oppClub}</b> (${oppMention}).${screenshotLine}\n\n` +
        `O'yin aynan shu raqib bilan bo'ldimi? Agar <b>Ha</b> bo'lsa, hisobni yozing (masalan: <code>3-1</code> — birinchi sizning golingiz, yoki <code>${homeClub} 3-1 ${awayClub}</code>).`;

    return {
      ok: true,
      code: 'NEED_SCORE',
      stage: 'need_score',
      match,
      isHome,
      leagueCode,
      htmlReply
    };
  }

  // Step 2: Show Home vs Away scoreboard clearly with inline confirmation buttons!
  const { homeScore, awayScore } = scores;
  const screenshotTag = screenshotUrl
    ? (isPt ? `\n📸 <i>Print anexado</i>\n` : `\n📸 <i>Skrinshot biriktirilgan</i>\n`)
    : '';

  const htmlReply = isPt
    ? `📋 <b>Confira e confirme (${match.round}ª rodada):</b>\n\n` +
      `<b>${homeClub}</b>  <b>${homeScore} : ${awayScore}</b>  <b>${awayClub}</b>\n${screenshotTag}\n` +
      `Posso registrar este resultado no sistema?`
    : `📋 <b>Tekshirib tasdiqlang (${match.round}-tur):</b>\n\n` +
      `<b>${homeClub}</b>  <b>${homeScore} : ${awayScore}</b>  <b>${awayClub}</b>\n${screenshotTag}\n` +
      `Natijani bazaga kiritaymi?`;

  return {
    ok: true,
    code: 'CONFIRM_SCORE',
    stage: 'confirm_score',
    match,
    isHome,
    homeScore,
    awayScore,
    leagueCode,
    callbackYes: `ai_submit_match_yes:${match.id}:${homeScore}:${awayScore}`,
    callbackNo: `ai_submit_match_no:${match.id}`,
    htmlReply
  };
}

/**
 * Step 3: Atomically re-validate and save the score as 'submitted' (NEVER 'finished' without opponent!).
 * Sends official opponent confirmation DM, schedules Neon sync, and broadcasts WebSocket event.
 */
async function commitAiMatchSubmission(telegramId, matchId, homeScore, awayScore, { lang = null, screenshotUrl = null, dbRef = null, skipSideEffects = false } = {}) {
  const database = dbRef || db;
  const tgId = String(telegramId || '').trim();
  const userLang = lang || (dbRef ? 'uz' : getUserLang(database, tgId));
  const isPt = userLang === 'pt';

  const mId = parseInt(matchId, 10);
  const hScore = parseInt(homeScore, 10);
  const aScore = parseInt(awayScore, 10);

  if (!Number.isFinite(mId) || !Number.isFinite(hScore) || !Number.isFinite(aScore) || hScore < 0 || aScore < 0 || hScore > 30 || aScore > 30) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      htmlReply: isPt
        ? '❌ Placar ou partida inválidos.'
        : "❌ Noto'g'ri hisob yoki uchrashuv raqami."
    };
  }

  let committedMatch = null;
  let finalScreenshot = screenshotUrl || null;

  const txResult = database.transaction(() => {
    const match = database.prepare(`
      SELECT m.*,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username,
        h.club_name as home_club, h.telegram_id as home_tg, h.status as home_status,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username,
        a.club_name as away_club, a.telegram_id as away_tg, a.status as away_status,
        l.code as league_code, l.name as league_name, l.status as league_status,
        l.current_round as league_current_round, l.round_completed as league_round_completed,
        l.round_locks_json as league_round_locks_json
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(mId);

    if (!match) {
      return {
        ok: false,
        code: 'MATCH_NOT_FOUND',
        htmlReply: isPt ? '❌ Partida não encontrada.' : '❌ Uchrashuv topilmadi.'
      };
    }

    const isHome = String(match.home_tg) === tgId && match.home_status === 'active';
    const isAway = String(match.away_tg) === tgId && match.away_status === 'active';
    if (!isHome && !isAway) {
      return {
        ok: false,
        code: 'NOT_PARTICIPANT',
        htmlReply: isPt
          ? '⛔ Apenas os dois jogadores desta partida podem registrar o placar.'
          : '⛔ Faqat shu uchrashuv ishtirokchilari natija kirita oladi.'
      };
    }

    const homeClub = escapeHtml(match.home_club || match.home_name || 'Mezbon');
    const awayClub = escapeHtml(match.away_club || match.away_name || 'Mehmon');
    const curRound = Number(match.league_current_round) || 1;
    const roundCompleted = Number(match.league_round_completed) === 1;
    const leagueMeta = {
      status: match.league_status,
      current_round: curRound,
      round_locks_json: match.league_round_locks_json
    };

    // Race-condition re-check: Round must still be active & open and equal to current_round
    if (match.league_status !== 'active' || roundCompleted || match.round !== curRound || isRoundLockedForLeague(leagueMeta, match.round)) {
      return {
        ok: false,
        code: 'ROUND_NOT_OPEN',
        htmlReply: isPt
          ? `❌ <b>A ${match.round}ª rodada está fechada.</b>\n\nNão é possível registrar resultado em rodada fechada! Rodada aberta atual: <b>${curRound}ª rodada</b>.`
          : `❌ <b>${match.round}-tur hali ochilmagan (yopiq).</b>\n\nYopiq turga natija kiritish mumkin emas! Hozir faqat <b>${curRound}-tur</b> ochiq.`
      };
    }

    // Race-condition re-check: Match must still be 'scheduled'
    if (match.status === 'finished' || match.status === 'confirmed') {
      return {
        ok: false,
        code: 'ALREADY_FINISHED',
        htmlReply: isPt
          ? `✅ <b>O resultado da ${match.round}ª rodada já foi confirmado</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).`
          : `✅ <b>${match.round}-tur natijangiz allaqachon kiritilgan va tasdiqlangan</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).`
      };
    }

    if (match.status === 'submitted') {
      return {
        ok: false,
        code: 'ALREADY_SUBMITTED',
        htmlReply: isPt
          ? `⏳ <b>O resultado da ${match.round}ª rodada</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) já foi enviado e aguarda a confirmação do adversário.`
          : `⏳ <b>${match.round}-tur natijasi</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) allaqachon kiritilgan va raqib tasdig'ini kutyapti.`
      };
    }

    if (match.status !== 'scheduled') {
      return {
        ok: false,
        code: 'MATCH_NOT_SCHEDULED',
        htmlReply: isPt
          ? `❌ Esta partida não está mais disponível para envio (status: ${escapeHtml(match.status)}).`
          : `❌ Bu uchrashuvga natija kiritib bo'lmaydi (holat: ${escapeHtml(match.status)}).`
      };
    }

    const uploaderParticipantId = isHome ? match.home_participant_id : match.away_participant_id;
    finalScreenshot = screenshotUrl || match.screenshot_url || null;

    database.prepare(`
      UPDATE matches
      SET home_score = ?,
          away_score = ?,
          screenshot_url = ?,
          uploader_participant_id = ?,
          status = 'submitted',
          home_confirmed = ?,
          away_confirmed = ?,
          home_postpone_req = 0,
          away_postpone_req = 0,
          dispute_reason = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      hScore,
      aScore,
      finalScreenshot,
      uploaderParticipantId,
      isHome ? 1 : 0,
      isAway ? 1 : 0,
      mId
    );

    committedMatch = match;
    return {
      ok: true,
      code: 'SUBMITTED',
      matchId: mId,
      round: match.round,
      homeScore: hScore,
      awayScore: aScore,
      status: 'submitted',
      screenshotUrl: finalScreenshot,
      htmlReply: isPt
        ? `✅ <b>Resultado da ${match.round}ª rodada</b> (<b>${homeClub} ${hScore}:${aScore} ${awayClub}</b>) registrado!\n\nAssim que seu adversário confirmar, o placar entrará automaticamente na tabela.`
        : `✅ <b>${match.round}-tur natijasi</b> (<b>${homeClub} ${hScore}:${aScore} ${awayClub}</b>) kiritildi!\n\nRaqibingiz tasdiqlashi bilan turnir jadvaliga tushadi.`
    };
  })();

  if (!txResult.ok) {
    return txResult;
  }

  // Official side effects: opponent Telegram confirmation DM + Neon sync + WebSocket broadcast
  if (!skipSideEffects && committedMatch) {
    try {
      await notifyBothPlayersOfResult(committedMatch, tgId, `${hScore}:${aScore}`, finalScreenshot);
    } catch (e) {
      console.warn('⚠️ [SupportAI] Opponent notify warning:', e.message);
    }
    try {
      scheduleNeonSync('ai_support_submit_match');
    } catch (e) {}
    try {
      broadcast({ type: 'match_event', leagueId: committedMatch.league_id, matchId: committedMatch.id, reason: 'ai_support_submitted' });
      if (typeof broadcastMatchEvent === 'function') {
        broadcastMatchEvent(committedMatch.id, {
          status: 'submitted',
          home_score: hScore,
          away_score: aScore,
          screenshot_url: finalScreenshot
        });
      }
    } catch (e) {}
  }

  return txResult;
}

module.exports = {
  DAILY_LIMIT,
  GEMINI_MODEL_CHAIN,
  getTashkentDateKey,
  getDailyUsage,
  incrementDailyUsage,
  buildPlayerContext,
  detectEscalationKeyword,
  detectScoreSubmissionIntent,
  extractRequestedRound,
  extractMatchScores,
  evaluateAiMatchSubmission,
  commitAiMatchSubmission,
  parseSupportAiJson,
  cleanLeakedJsonArtifacts,
  formatSafeTelegramHtml,
  askSupportAi,
  clearHistory,
  createSupportTicket,
  attachTicketAdminMessages,
  findTicketByAdminReply,
  markTicketAnswered
};
