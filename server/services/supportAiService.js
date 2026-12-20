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

  return {
    lang,
    participant,
    league,
    activeMatch,
    vipInfo,
    vacantSlots,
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

module.exports = {
  DAILY_LIMIT,
  GEMINI_MODEL_CHAIN,
  getTashkentDateKey,
  getDailyUsage,
  incrementDailyUsage,
  buildPlayerContext,
  detectEscalationKeyword,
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
