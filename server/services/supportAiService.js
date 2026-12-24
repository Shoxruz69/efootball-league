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
const { VIP_REWARDS_TEXT, VIP_REWARDS_TEXT_EN, VIP_REWARDS_TEXT_PT, listReigningTitles } = require('./titlesService');
const { calculateStandings } = require('./fixtureGenerator');
const { scheduleNeonSync } = require('./neonSync');
const { escapeHtml, notifyBothPlayersOfResult, sendTelegramNotification, createAppButton } = require('./botNotifier');
const { isRoundLockedForLeague } = require('./roundManager');
const { broadcast, broadcastMatchEvent } = require('./websocket');
const { GEMINI_MODEL_CHAIN, callGeminiGenerateContent } = require('./geminiClient');
const {
  detectAnalyticsIntent,
  detectPlayoffAnalysisIntent,
  buildAnalyticsContextForPlayer,
  getPlayoffAnalysisContext,
  calculateQualificationPath,
  updateTrustScore
} = require('./aiAnalyticsService');
const { getLeagueRecords } = require('./aiMediaService');
const { sendMatchmakerInvites } = require('./matchmakerService');

const DAILY_LIMIT = 20;
const HISTORY_TTL_MS = 30 * 60 * 1000;
const MAX_HISTORY_TURNS = 6;
const AI_PING_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes per match anti-spam
const AI_CONTEXT_CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute RAM cache for shared league context
const FAST_SUPPORT_MODEL_CHAIN = [
  'gemini-2.5-flash',
  'gemini-flash-lite-latest',
  'gemini-3-flash-preview',
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-flash-latest'
];
const VALID_ACTION_TYPES = ['none', 'ping_opponent', 'show_match_card', 'start_matchmaker'];
const aiPingMatchCooldowns = new Map(); // matchId -> lastPingTimestamp
const lateWarningAppliedMap = new Map(); // `${participantId}:${dateKey}` -> true
const sharedContextCache = {
  loadedAt: 0,
  rulesByLang: {},
  vacantSlots: [],
  activeFacts: [],
  activeSkills: [],
  channelStyleProfile: '',
  reigningTitles: []
};

function invalidateAiContextCache() {
  sharedContextCache.loadedAt = 0;
  sharedContextCache.rulesByLang = {};
}

function getCachedSharedContext(lang = 'uz') {
  const now = Date.now();
  const isStale = !sharedContextCache.loadedAt || (now - sharedContextCache.loadedAt > AI_CONTEXT_CACHE_TTL_MS);
  if (isStale) {
    sharedContextCache.rulesByLang = {};
    try {
      sharedContextCache.vacantSlots = listVacantSlots() || [];
    } catch (e) {
      sharedContextCache.vacantSlots = [];
    }
    try {
      sharedContextCache.activeFacts = db.prepare(`
        SELECT id, category, fact_text, source
        FROM ai_knowledge_base
        WHERE is_active = 1
        ORDER BY id DESC
        LIMIT 50
      `).all();
    } catch (e) {
      sharedContextCache.activeFacts = [];
    }
    try {
      sharedContextCache.activeSkills = typeof db.listAiSkills === 'function'
        ? db.listAiSkills({ activeOnly: true })
        : [];
    } catch (e) {
      sharedContextCache.activeSkills = [];
    }
    try {
      sharedContextCache.channelStyleProfile = typeof db.getChannelStyleProfile === 'function'
        ? db.getChannelStyleProfile()
        : '';
    } catch (e) {
      sharedContextCache.channelStyleProfile = '';
    }
    try {
      sharedContextCache.reigningTitles = listReigningTitles({ includeTelegramId: false }) || [];
    } catch (e) {
      sharedContextCache.reigningTitles = [];
    }
    sharedContextCache.loadedAt = now;
  }

  if (!sharedContextCache.rulesByLang[lang]) {
    try {
      sharedContextCache.rulesByLang[lang] = db.getRulesText(lang);
    } catch (e) {
      sharedContextCache.rulesByLang[lang] = '';
    }
  }

  return {
    rulesText: sharedContextCache.rulesByLang[lang] || '',
    vacantSlots: sharedContextCache.vacantSlots,
    activeFacts: sharedContextCache.activeFacts,
    activeSkills: sharedContextCache.activeSkills,
    channelStyleProfile: sharedContextCache.channelStyleProfile,
    reigningTitles: sharedContextCache.reigningTitles,
    cacheAgeMs: now - sharedContextCache.loadedAt
  };
}

const VALID_VERDICT_TYPES = [
  'info',
  'wait_deadline',
  'tech_win_approved_guide',
  'resume_match',
  'wrong_screenshot',
  'warning',
  'escalate_admin'
];
const PES_COMMAND_REGEX = /^\/pes(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]+))?$/i;
const NATURAL_HEY_PES_REGEX = /^(?:(?:hey|ey|salom|assalomu\s*alaykum|allo|yo|hi|ola|ol[aá])\s+pes|pes\s+(?:aka|bot|bro|brat|admin|yordam)|pes\s*[,:!?])(?:\s*[,:!\-]?\s*([\s\S]*))?$/i;

/**
 * Parse a group `/pes <problem>` command (text or caption, case-insensitive, supports `@BotUsername`).
 */
function parsePesCommand(rawText = '') {
  const s = String(rawText || '').trim();
  if (!s) return { matched: false, query: '' };
  const m = s.match(PES_COMMAND_REGEX);
  if (!m) return { matched: false, query: '' };
  return {
    matched: true,
    query: String(m[1] || '').trim()
  };
}

/**
 * Parse ALL group AI triggers:
 * 1) `/pes <query>`
 * 2) Natural slash-free calls: `Hey pes ...`, `ey pes ...`, `salom pes ...`, `pes aka ...`, `pes, ...`
 * 3) Bot `@username` mention
 * 4) Direct Reply to any bot message
 */
function parseGroupAiTrigger(rawText = '', { botUsername = '', isReplyToBot = false } = {}) {
  const s = String(rawText || '').trim();

  // 1. Slash `/pes`
  const slash = parsePesCommand(s);
  if (slash.matched) {
    return { matched: true, triggerType: 'slash_pes', query: slash.query };
  }

  // 2. Natural slash-free "Hey pes ..." / "pes aka ..." / "pes, ..."
  if (s) {
    const nat = s.match(NATURAL_HEY_PES_REGEX);
    if (nat) {
      return { matched: true, triggerType: 'hey_pes', query: String(nat[1] || '').trim() };
    }
    // Also match "hey pes" anywhere inside a short message (<= 160 chars)
    if (s.length <= 160 && /\b(?:hey|ey)\s+pes\b/i.test(s)) {
      const stripped = s.replace(/\b(?:hey|ey)\s+pes\b[,:!\-\s]*/i, '').trim();
      return { matched: true, triggerType: 'hey_pes', query: stripped };
    }
  }

  // 3. Direct @BotUsername mention
  const cleanBot = String(botUsername || '').trim().replace(/^@+/, '');
  if (s && cleanBot) {
    const mentionRe = new RegExp(`@${cleanBot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[,:!\\-\\s]*`, 'i');
    if (mentionRe.test(s)) {
      return { matched: true, triggerType: 'mention', query: s.replace(mentionRe, '').trim() };
    }
  }

  // 4. Direct Reply to a bot message (ignores slash commands intended for other commands)
  if (isReplyToBot && !s.startsWith('/')) {
    return { matched: true, triggerType: 'reply_to_bot', query: s };
  }

  return { matched: false, triggerType: 'none', query: '' };
}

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

function getTashkentClockLabel(now = new Date()) {
  const shifted = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${y}-${mo}-${d} ${hh}:${mi} (Asia/Tashkent UTC+5)`;
}

function formatDeadlineTashkent(isoStr, lang = 'uz') {
  if (!isoStr) {
    if (lang === 'pt') return '23:30 (horário de Tashkent)';
    if (lang === 'en') return '23:30 (Tashkent time)';
    return '23:30 (Toshkent vaqti)';
  }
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
 * Uses 5-minute RAM cache for shared league data (rules, knowledge base, active skills, vacant slots).
 */
function buildPlayerContext(telegramId, lang = 'uz', userMessage = '') {
  const tgId = String(telegramId || '').trim();
  const participant = findUserParticipant(tgId);
  const vipInfo = getUserVipStatus(tgId);
  const cached = getCachedSharedContext(lang);
  const rulesText = cached.rulesText;

  let league = null;
  let activeMatch = null;

  if (participant && participant.league_id) {
    league = db.prepare('SELECT id, code, name, season, current_round, total_rounds, round_deadline_at, status FROM leagues WHERE id = ?').get(participant.league_id);

    activeMatch = db.prepare(`
      SELECT m.id, m.round, m.status, m.home_participant_id, m.away_participant_id,
             m.home_score, m.away_score, m.agreed_time, m.proposed_time,
             h.player_name as home_name, h.club_name as home_club, h.username as home_username, h.telegram_id as home_tg,
             a.player_name as away_name, a.club_name as away_club, a.username as away_username, a.telegram_id as away_tg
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

  let matchSummary = lang === 'pt'
    ? 'Nenhuma partida pendente no momento.'
    : (lang === 'en' ? 'No pending active match right now.' : "Hozirda o'ynalmagan faol o'yin yo'q.");
  if (activeMatch && participant) {
    const isHome = Number(activeMatch.home_participant_id) === Number(participant.id);
    const oppClub = isHome ? (activeMatch.away_club || activeMatch.away_name) : (activeMatch.home_club || activeMatch.home_name);
    const oppUser = isHome ? activeMatch.away_username : activeMatch.home_username;
    const oppHandle = oppUser
      ? `@${String(oppUser).replace(/^@+/, '')}`
      : (lang === 'pt' ? 'sem @username' : (lang === 'en' ? 'no @username' : "@username yo'q"));
    const deadlineTxt = formatDeadlineTashkent(league?.round_deadline_at, lang);
    matchSummary = lang === 'pt'
      ? `Rodada ${activeMatch.round}, status: ${activeMatch.status}, adversário: ${oppClub} (${oppHandle}), horário combinado: ${activeMatch.agreed_time || 'não definido'}, prazo: ${deadlineTxt}`
      : (lang === 'en'
        ? `Round ${activeMatch.round}, status: ${activeMatch.status}, opponent: ${oppClub} (${oppHandle}), agreed time: ${activeMatch.agreed_time || 'not set'}, deadline: ${deadlineTxt}`
        : `${activeMatch.round}-tur, holat: ${activeMatch.status}, raqib: ${oppClub} (${oppHandle}), kelishilgan vaqt: ${activeMatch.agreed_time || 'belgilanmagan'}, dedlayn: ${deadlineTxt}`);
  }

  const vacantSlots = cached.vacantSlots || [];
  const vacantSummary = vacantSlots.length > 0
    ? (lang === 'en'
      ? `${vacantSlots.length} open slot(s): ` + vacantSlots.slice(0, 8).map(v => `League ${v.leagueCode} — ${v.club_name || 'Open spot'} (${v.points} pts, ${v.remainingMatches} matches left)`).join('; ')
      : `${vacantSlots.length} ta bo'sh slot: ` + vacantSlots.slice(0, 8).map(v => `${v.leagueCode} Liga — ${v.club_name || "Bo'sh o'rin"} (${v.points} ochko, ${v.remainingMatches} o'yin qolgan)`).join('; '))
    : (lang === 'pt'
      ? 'Nenhuma vaga aberta (slot vago) no momento.'
      : (lang === 'en' ? 'No open vacant slots right now.' : "Hozirda aktiv ligalarda bo'sh (vacant) slotlar yo'q."));

  const vipRewards = lang === 'pt'
    ? VIP_REWARDS_TEXT_PT
    : (lang === 'en' ? VIP_REWARDS_TEXT_EN : VIP_REWARDS_TEXT);

  const activeFacts = cached.activeFacts || [];
  const knowledgeBlock = activeFacts.length > 0
    ? [
        ``,
        `ENG SO'NGGI DOLZARB BILIMLAR BAZASI (KANAL VA GURUHDAN O'RGANILGAN — JAVOB BERISHDA ALBATTA HISOBGA OL):`,
        ...activeFacts.map(f => `- [${f.category}] ${f.fact_text}`)
      ]
    : [];

  const activeSkills = cached.activeSkills || [];
  const dynamicSkillsBlock = activeSkills.length > 0
    ? [
        ``,
        `ADMIN YUKLAGAN JONLI MAXSUS SKILLAR (MOS MAVZUDA ALBATTA QO'LLA):`,
        ...activeSkills.map(s => `- [Skill #${s.id}: ${s.name}]${s.trigger_hint ? ` (Qachon: ${s.trigger_hint})` : ''}: ${s.instructions}`)
      ]
    : [];

  const langDisplay = lang === 'pt'
    ? 'Português (Brasil / pt-BR)'
    : (lang === 'en' ? 'English (en)' : "O'zbek tili (uz)");

  // Compute real-time pre-match Poisson analytics, Player DNA & ChL Qualification Path
  let analytics = { hasAnalytics: false, contextText: '', fallbackHtml: '' };
  if (participant) {
    try {
      analytics = buildAnalyticsContextForPlayer(tgId, userMessage);
    } catch (e) {}
  }

  const analyticsBlock = analytics.hasAnalytics && analytics.contextText
    ? ['', analytics.contextText]
    : [];

  let recordsBlock = [];
  if (league && league.id) {
    try {
      const rec = getLeagueRecords(league.id);
      if (rec && rec.summaryText) {
        recordsBlock = ['', `LIGA REKORDLAR KITOBI (MAVSUM REKORDLARI):`, rec.summaryText];
      }
    } catch (e) {}
  }

  let playoffCtx = { hasPlayoffs: false, brackets: {}, contextText: '', formatHtml: () => '' };
  try {
    playoffCtx = getPlayoffAnalysisContext({ dbRef: db });
  } catch (e) {}
  const playoffBlock = playoffCtx && playoffCtx.contextText
    ? ['', playoffCtx.contextText]
    : [];

  return {
    lang,
    participant,
    league,
    activeMatch,
    vipInfo,
    vacantSlots,
    activeFacts,
    activeSkills,
    analytics,
    playoffCtx,
    contextBlock: [
      `HOZIRGI REAL TOSHKENT VAQTI: ${getTashkentClockLabel()}`,
      `FOYDALANUVCHI TILI: ${langDisplay}`,
      `O'YINCHI HOLATI: ${participant ? `Ro'yxatdan o'tgan | Liga: ${league?.code || 'A'} Liga (${league?.name || ''}), Joriy tur: ${league?.current_round || 1}/${league?.total_rounds || 1} | Klub: ${participant.club_name || participant.player_name} | Ism: ${participant.player_name} | Ishonch balli (Trust Score): ${participant.trust_score ?? 100}/100 | VIP: ${vipInfo.isVip ? vipInfo.vipType : 'yoq'}` : "Hali ligaga ro'yxatdan o'tmagan (tomoshabin/yangi foydalanuvchi)"}`,
      `JORIY O'YNALMAGAN O'YIN: ${matchSummary}`,
      `AKTIV LIGALARDAGI BO'SH (VACANT) SLOTLAR: ${vacantSummary}`,
      `VIP IMKONIYATLARI VA BEPUL MUKOFOTLAR (NARX AYTILMAYDI!):`,
      `- Kelajak turlarni oldindan ko'rish (skrinshot bloklangan), o'yinni ko'chirish so'rovi (yarim mavsumda 2 marta / 1 mavsumda 4 marta), mavsumlararo liga va klubni birinchi bo'lib tanlash, profilda va jadvalda oltin VIP ramkasi.`,
      `- ChL g'olibi: ${vipRewards.ucl}`,
      `- Liga chempioni (A/B/C/D): ${vipRewards.league}`,
      `- Chellenj Liga g'olibi: ${vipRewards.challenge}`,
      `- Ko'chma nishon qoidasi: ${vipRewards.rotatingRule}`,
      ...analyticsBlock,
      ...playoffBlock,
      ...recordsBlock,
      ...knowledgeBlock,
      ...dynamicSkillsBlock,
      ``,
      `RASMIY REGLAMENT (${lang.toUpperCase()}):`,
      rulesText
    ].join('\n')
  };
}

function matchesCustomSkillTrigger(userMessage = '', activeSkills = []) {
  if (!Array.isArray(activeSkills) || activeSkills.length === 0) return false;
  const lower = String(userMessage || '').toLowerCase();
  for (const sk of activeSkills) {
    const hints = String(sk.trigger_hint || '').split(/[,;|]+/).map(h => h.trim().toLowerCase()).filter(h => h.length >= 3);
    if (hints.some(h => lower.includes(h))) return true;
  }
  return false;
}

/**
 * 0.2s Instant Fast-Path Engine (ZERO Gemini calls, <10ms SQLite lookup)
 * Covers the 7 Player Skills for clear deterministic queries:
 *  1) Match & Opponent Lookup
 *  2) Live Standings, Rank & ChL/Challenge Qualification
 *  3) Pre-Match Tactical Analysis & Player DNA
 *  5) Opponent Ping / Matchmaker
 *  6) Rules & Deadline Quick Card
 *  7) Vacant Slots, League Records & Hall of Champions
 *
 * Returns null if the question needs full Gemini reasoning (complex questions, disputes, custom skills, media).
 */
function tryInstantFastPath(telegramId, userMessage, { lang = 'uz', isGroup = false, hasMedia = false } = {}) {
  try {
    if (hasMedia) return null;
    const msg = String(userMessage || '').trim();
    if (!msg || msg.length > 140) return null;

    // Never intercept disputes, complaints, VIP questions, or score submissions on fast-path
    if (detectEscalationKeyword(msg)) return null;
    if (detectScoreSubmissionIntent(msg, false)) return null;
    if (/\b(texnik|w\.?o\.?|internet\s*uzil|svet\s*o['’`]?ch|rad\s*et|tasdiqlamayapti)\b/i.test(msg)) return null;

    const cached = getCachedSharedContext(lang);
    // If an admin-loaded dynamic skill matches this message's trigger_hint, let Gemini run that skill!
    if (matchesCustomSkillTrigger(msg, cached.activeSkills)) return null;

    const tgId = String(telegramId || '').trim();
    const pick = (uz, en, pt) => (lang === 'pt' ? pt : (lang === 'en' ? en : uz));
    const lower = msg.toLowerCase();

    // Quick Greeting (DM only — instant friendly greeting without wasting LLM latency!)
    if (!isGroup && /^(salom|assalomu\s*alaykum|assalom|hello|hi|hey|ol[aá]|qalaysan|qalesan|nima\s*gap)[\s!?.]*$/i.test(msg)) {
      return {
        fastPath: true,
        skill: 'greeting',
        reply: pick(
          `👋 <b>Assalomu alaykum!</b> Men <b>EFOOTBALL SUPERLIGA</b> AI yordamchisiman.\n\nTezkor savol bering:\n• <code>Bugun kim bilan o'ynayman?</code>\n• <code>Jadvalda nechanchi o'rindaman?</code>\n• <code>O'yinimni analiz qil</code>\n• <code>Qoidalar / Dedlayn / Bo'sh o'rinlar</code>\n• Yoki <b>skrinshot / golos</b> yuboring — darhol yechim beraman!`,
          `👋 <b>Hello!</b> I'm the <b>EFOOTBALL SUPERLIGA</b> AI Assistant.\n\nAsk me anything:\n• <code>Who do I play today?</code>\n• <code>What's my rank?</code>\n• <code>Analyze my match</code>\n• <code>Rules / Deadline / Open slots</code>`,
          `👋 <b>Olá!</b> Sou o assistente de IA da <b>EFOOTBALL SUPERLIGA</b>.\n\nPergunte agora:\n• <code>Quem é meu adversário?</code>\n• <code>Qual minha posição na tabela?</code>\n• <code>Analise minha partida</code>\n• <code>Regras / Prazo / Vagas abertas</code>`
        ),
        action: { type: 'none' },
        escalate: false,
        verdictType: 'info',
        summary: 'Fast greeting',
        lang
      };
    }

    const participant = findUserParticipant(tgId);
    const league = participant?.league_id
      ? db.prepare('SELECT id, code, name, season, current_round, total_rounds, round_deadline_at, status FROM leagues WHERE id = ?').get(participant.league_id)
      : null;

    // SKILL 5A: Instant Matchmaker trigger
    if (!isGroup && participant && detectMatchmakerIntent(msg)) {
      return {
        fastPath: true,
        skill: 'matchmaker',
        reply: pick(
          `⏰ <b>Vaqt kelishish boshlandi!</b>`,
          `⏰ <b>Matchmaker started!</b>`,
          `⏰ <b>Combinando horário da partida!</b>`
        ),
        action: { type: 'start_matchmaker', note: 'Instant matchmaker' },
        escalate: false,
        verdictType: 'info',
        summary: 'Instant matchmaker',
        participant,
        league,
        lang
      };
    }

    // SKILL 5B: Instant Opponent Ping trigger
    if (!isGroup && participant && detectPingOpponentIntent(msg)) {
      return {
        fastPath: true,
        skill: 'ping_opponent',
        reply: pick(
          `🔔 <b>Raqibingizga eslatma yuborilmoqda...</b>`,
          `🔔 <b>Sending a reminder to your opponent...</b>`,
          `🔔 <b>Enviando lembrete ao seu adversário...</b>`
        ),
        action: { type: 'ping_opponent', note: 'Instant opponent ping' },
        escalate: false,
        verdictType: 'info',
        summary: 'Instant ping',
        participant,
        league,
        lang
      };
    }

    // SKILL 3: Pre-Match Tactical Analysis & Player DNA (instant Poisson + DNA!)
    // IMPORTANT: Never hijack ChL/Challenge playoff analysis requests with league-only fast-path!
    if (participant && detectAnalyticsIntent(msg) && !detectPlayoffAnalysisIntent(msg)) {
      const an = buildAnalyticsContextForPlayer(tgId, msg);
      if (an && an.hasAnalytics && an.fallbackHtml) {
        return {
          fastPath: true,
          skill: 'match_analytics',
          reply: an.fallbackHtml,
          action: { type: 'none' },
          escalate: false,
          verdictType: 'info',
          summary: 'Instant match analytics',
          participant,
          league,
          lang
        };
      }
    }

    // SKILL 1: Match & Opponent Lookup ("bugun kim bilan o'ynayman", "raqibim kim", "keyingi o'yinim")
    if (/\b(kim\s*bilan\s*o['’`]?yna|raqibim\s*kim|keyingi\s*o['’`]?yinim|bugungi\s*o['’`]?yinim|mening\s*o['’`]?yinim|o['’`]?yinim\s*qaysi|who\s*do\s*i\s*play|my\s*(?:next\s*)?(?:match|opponent)|quem\s*[eé]\s*meu\s*advers[aá]rio|minha\s*pr[oó]xima\s*partida)\b/i.test(lower)) {
      if (!participant || !league) {
        return {
          fastPath: true,
          skill: 'next_match',
          reply: pick(
            `ℹ️ Siz hali faol ligada ro'yxatdan o'tmagansiz. Mini App orqali ligaga qo'shiling!`,
            `ℹ️ You are not registered in an active league yet. Join via the Mini App!`,
            `ℹ️ Você ainda não está inscrito em uma liga ativa. Entre pelo Mini App!`
          ),
          action: { type: 'none' },
          escalate: false,
          verdictType: 'info',
          summary: 'Unregistered match check',
          lang
        };
      }
      const m = db.prepare(`
        SELECT m.*,
          h.club_name as home_club, h.player_name as home_name, h.username as home_username, h.telegram_id as home_tg,
          a.club_name as away_club, a.player_name as away_name, a.username as away_username, a.telegram_id as away_tg
        FROM matches m
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE (m.home_participant_id = ? OR m.away_participant_id = ?)
          AND m.status IN ('scheduled', 'live', 'submitted', 'disputed', 'postponed')
        ORDER BY CASE WHEN m.round = ? THEN 0 ELSE 1 END, m.round ASC, m.id ASC
        LIMIT 1
      `).get(participant.id, participant.id, league.current_round || 1);

      if (!m) {
        return {
          fastPath: true,
          skill: 'next_match',
          reply: pick(
            `✅ <b>${escapeHtml(league.name)}</b> da hozircha o'ynalmagan faol o'yiningiz yo'q!`,
            `✅ You have no pending active matches in <b>${escapeHtml(league.name)}</b> right now!`,
            `✅ Você não tem partidas pendentes na <b>${escapeHtml(league.name)}</b> no momento!`
          ),
          action: { type: 'none' },
          escalate: false,
          verdictType: 'info',
          summary: 'No pending match',
          participant,
          league,
          lang
        };
      }

      const isHome = Number(m.home_participant_id) === Number(participant.id);
      const myClub = escapeHtml(isHome ? (m.home_club || m.home_name) : (m.away_club || m.away_name));
      const oppClub = escapeHtml(isHome ? (m.away_club || m.away_name) : (m.home_club || m.home_name));
      const oppUser = isHome ? m.away_username : m.home_username;
      const oppTag = oppUser ? `@${escapeHtml(String(oppUser).replace(/^@+/, ''))}` : pick("@username yo'q", 'no @username', 'sem @username');
      const dl = escapeHtml(formatDeadlineTashkent(league.round_deadline_at, lang));
      const timeRow = m.agreed_time ? `\n✅ Kelishilgan vaqt: <b>${escapeHtml(m.agreed_time)}</b>` : '';

      return {
        fastPath: true,
        skill: 'next_match',
        reply: pick(
          `⚔️ <b>${escapeHtml(league.name)} • ${m.round}-tur o'yiningiz</b>\n\n` +
          `🏟 <b>${myClub}</b> vs <b>${oppClub}</b> (${oppTag})\n` +
          `📌 Holat: <b>${escapeHtml(String(m.status).toUpperCase())}</b>${timeRow}\n` +
          `⏰ Muddat: <b>${dl}</b>`,
          `⚔️ <b>${escapeHtml(league.name)} • Round ${m.round}</b>\n\n` +
          `🏟 <b>${myClub}</b> vs <b>${oppClub}</b> (${oppTag})\n` +
          `📌 Status: <b>${escapeHtml(String(m.status).toUpperCase())}</b>${timeRow}\n` +
          `⏰ Deadline: <b>${dl}</b>`,
          `⚔️ <b>${escapeHtml(league.name)} • ${m.round}ª rodada</b>\n\n` +
          `🏟 <b>${myClub}</b> vs <b>${oppClub}</b> (${oppTag})\n` +
          `📌 Status: <b>${escapeHtml(String(m.status).toUpperCase())}</b>${timeRow}\n` +
          `⏰ Prazo: <b>${dl}</b>`
        ),
        action: isGroup ? { type: 'none' } : { type: 'show_match_card', note: 'Instant match card' },
        escalate: false,
        verdictType: 'info',
        summary: 'Instant next match lookup',
        participant,
        league,
        activeMatch: m,
        lang
      };
    }

    // SKILL 2: Live Standings, Rank & ChL Path ("jadvalda nechanchi", "o'rnim", "necha ochko")
    if (participant && league && /\b(jadvalda\s*nechanchi|o['’`]?rnim|necha\s*ochko|ochkoyim|mening\s*o['’`]?rnim|my\s*rank|my\s*points|minha\s*posi[çc][aã]o|meus\s*pontos)\b/i.test(lower)) {
      const parts = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status IN ('active','withdrawn','vacant')").all(league.id);
      const ms = db.prepare("SELECT * FROM matches WHERE league_id = ? AND status = 'finished'").all(league.id);
      const standings = calculateStandings(parts, ms);
      const me = standings.find(s => Number(s.participant_id || s.id) === Number(participant.id));
      if (me) {
        const qual = calculateQualificationPath(league.id, participant.id);
        const gdStr = me.goal_diff >= 0 ? `+${me.goal_diff}` : String(me.goal_diff);
        const zone = me.rank <= 4 ? '🏆 ChL zonasi (Top 1–4)' : (me.rank <= 8 ? '🥈 Chellenj zonasi (5–8)' : '📉 Pley-offdan tashqarida');
        return {
          fastPath: true,
          skill: 'standings_rank',
          reply:
            `📊 <b>${escapeHtml(league.name)} — Sizning holatingiz</b>\n\n` +
            `⚽ Klub: <b>${escapeHtml(me.club_name || me.player_name)}</b>\n` +
            `🏅 O'rin: <b>#${me.rank}</b> • <b>${me.points} ochko</b> (${zone})\n` +
            `📈 O'yin: <b>${me.played}</b> | G'-D-M: <b>${me.won}-${me.drawn}-${me.lost}</b> | TF: <b>${gdStr}</b>\n` +
            (qual?.uclSummary ? `\n🎯 ${escapeHtml(qual.uclSummary)}` : ''),
          action: { type: 'none' },
          escalate: false,
          verdictType: 'info',
          summary: 'Instant rank & ChL lookup',
          participant,
          league,
          lang
        };
      }
    }

    // SKILL 7A: Vacant / Open Slots ("bo'sh joy bormi", "bo'sh o'rin", "vakant")
    if (/\b(bo['’`]?sh\s*(?:joy|o['’`]?rin|slot)|vakant|vacant|open\s*slot|vaga\s*aberta)\b/i.test(lower)) {
      const slots = cached.vacantSlots || [];
      if (slots.length === 0) {
        return {
          fastPath: true,
          skill: 'vacant_slots',
          reply: pick(
            `ℹ️ Hozircha faol ligalarda bo'sh (vacant) o'rin yo'q. Mini App → <b>Kutuv zali</b>ga yozilib qo'ysangiz, joy bo'shashi bilan xabar beramiz!`,
            `ℹ️ No open slots right now. Join the <b>Waiting Room</b> in the Mini App to get notified first!`,
            `ℹ️ Nenhuma vaga aberta no momento. Entre na <b>Sala de Espera</b> no Mini App para ser avisado primeiro!`
          ),
          action: { type: 'none' },
          escalate: false,
          verdictType: 'info',
          summary: 'Vacant slots empty',
          lang
        };
      }
      const lines = slots.slice(0, 6).map(v =>
        `• <b>${escapeHtml(v.leagueCode)} Liga</b> — ${escapeHtml(v.club_name || "Bo'sh o'rin")} (${v.points} ochko, ${v.remainingMatches} o'yin qolgan)`
      ).join('\n');
      return {
        fastPath: true,
        skill: 'vacant_slots',
        reply: `🔥 <b>Bo'sh o'rinlar (${slots.length} ta):</b>\n\n${lines}\n\nMini App → <b>Jadval</b> bo'limidan darhol egallashingiz mumkin!`,
        action: { type: 'none' },
        escalate: false,
        verdictType: 'info',
        summary: 'Instant vacant slots',
        lang
      };
    }

    // SKILL 7B: League Records ("rekordlar", "eng yirik g'alaba", "eng uzun seriya")
    if (league && /\b(rekord(?:lar)?|eng\s*yirik\s*g['’`]?alaba|eng\s*uzun\s*seriya|eng\s*ko['’`]?p\s*gol|league\s*records)\b/i.test(lower)) {
      const rec = getLeagueRecords(league.id);
      if (rec && rec.finishedMatchesCount > 0) {
        const lines = [`🏅 <b>${escapeHtml(league.name)} — Mavsum Rekordlari</b>\n`];
        if (rec.biggestWin) lines.push(`💥 Eng yirik g'alaba: <b>${escapeHtml(rec.biggestWin.homeClub)} ${rec.biggestWin.score} ${escapeHtml(rec.biggestWin.awayClub)}</b> (${rec.biggestWin.round}-tur)`);
        if (rec.longestWinStreak) lines.push(`🔥 Eng uzun seriya: <b>${escapeHtml(rec.longestWinStreak.clubName)}</b> (${rec.longestWinStreak.streak} ketma-ket g'alaba)`);
        if (rec.topScoringClub) lines.push(`⚽ Eng sermahsul klub: <b>${escapeHtml(rec.topScoringClub.clubName)}</b> (${rec.topScoringClub.goalsFor} gol)`);
        if (rec.highestScoringMatch) lines.push(`🎯 Eng sergol o'yin: <b>${escapeHtml(rec.highestScoringMatch.homeClub)} ${rec.highestScoringMatch.score} ${escapeHtml(rec.highestScoringMatch.awayClub)}</b> (${rec.highestScoringMatch.totalGoals} gol)`);
        return {
          fastPath: true,
          skill: 'league_records',
          reply: lines.join('\n'),
          action: { type: 'none' },
          escalate: false,
          verdictType: 'info',
          summary: 'Instant league records',
          participant,
          league,
          lang
        };
      }
    }

    // SKILL 7C: Hall of Champions ("chempion kim", "chempionlar zali", "amaldagi chempionlar")
    if (/\b(chempion\s*kim|chempionlar(?:\s*zali)?|amaldagi\s*chempion|hall\s*of\s*champions|campe[oõ]es)\b/i.test(lower)) {
      const titles = cached.reigningTitles || [];
      if (titles.length === 0) {
        return {
          fastPath: true,
          skill: 'hall_of_champions',
          reply: `🏆 <b>Chempionlar zali</b>\n\nHozircha amaldagi chempionlar belgilanmagan — joriy mavsum yakunida barcha g'oliblar shu yerda e'lon qilinadi!`,
          action: { type: 'none' },
          escalate: false,
          verdictType: 'info',
          summary: 'Instant hall of champions',
          lang
        };
      }
      const lines = titles.map(t => `• ${t.emoji || '🏆'} <b>${escapeHtml(t.label)}</b>: ${escapeHtml(t.club_name)} (${escapeHtml(t.player_name)})`).join('\n');
      return {
        fastPath: true,
        skill: 'hall_of_champions',
        reply: `🏆 <b>Amaldagi Chempionlar Zali:</b>\n\n${lines}\n\n<i>To'liq galereya Mini App → Chempionlar zalida!</i>`,
        action: { type: 'none' },
        escalate: false,
        verdictType: 'info',
        summary: 'Instant hall of champions',
        lang
      };
    }

    // SKILL 6: Quick Rules & Deadline Card ("dedlayn qachon", "nech minut", "zamen nechta", "qoidalar")
    if (/^(?:dedlayn\s*(?:qachon|soat\s*necha)?|qoidalar|reglament|o['’`]?yin\s*sozlamalari|nech\s*minut|zamen\s*nechta|rules|deadline)[\s?!.]*$/i.test(msg)) {
      return {
        fastPath: true,
        skill: 'rules_quick',
        reply: pick(
          `📋 <b>EFOOTBALL SUPERLIGA — Asosiy Qoidalar</b>\n\n` +
          `• ⏱ Vaqt: <b>10 minut</b> | Extra/Penalti: <b>Yo'q</b>\n` +
          `• ⚡ Kayfiyat: <b>Yuqori</b> | Zamen: <b>6 ta</b>\n` +
          `• ⏰ Dedlayn: har tur <b>23:30 (Toshkent)</b> gacha — 1 soatdan kam qolganda birinchi "Go" bilan win berilmaydi\n` +
          `• 🚫 3 ta texnik mag'lubiyat = chetlatish | Yutqazib 2 marta tasdiqlamaslik = <b>-3 ochko</b>\n` +
          `• 🏆 1–4-o'rin → <b>ChL</b> | 5–8-o'rin → <b>Chellenj Liga</b>\n` +
          `• 🏆 Pley-off (ChL / Chellenj): <b>15 minut</b> | Extra/Penalti: <b>Yoqilgan (Bor)</b>`,
          `📋 <b>EFOOTBALL SUPERLIGA — Official Settings & Rules</b>\n\n` +
          `• ⏱ Match time: <b>10 min</b> | Extra/Pens: <b>Off</b>\n` +
          `• ⚡ Condition: <b>High</b> | Subs: <b>6</b>\n` +
          `• ⏰ Deadline: <b>23:30 (Tashkent)</b> — coordinate at least 1h early\n` +
          `• 🚫 3 W.O. losses = elimination | Refusing to confirm a loss twice = <b>-3 pts</b>\n` +
          `• 🏆 Top 1–4 → <b>UCL</b> | 5–8 → <b>Challenge League</b>\n` +
          `• 🏆 Playoffs (UCL / Challenge): <b>15 min</b> | Extra/Pens: <b>Enabled (On)</b>`,
          `📋 <b>EFOOTBALL SUPERLIGA — Regras Oficiais</b>\n\n` +
          `• ⏱ Tempo: <b>10 min</b> | Prorrogação/Pênaltis: <b>Não</b>\n` +
          `• ⚡ Condição: <b>Alta</b> | Substituições: <b>6</b>\n` +
          `• ⏰ Prazo: <b>23:30 (Tashkent)</b> — combine com pelo menos 1h de antecedência\n` +
          `• 🚫 3 derrotas W.O. = eliminação | Recusar confirmar derrota 2x = <b>-3 pts</b>\n` +
          `• 🏆 1º–4º → <b>ChL</b> | 5º–8º → <b>Liga Challenge</b>\n` +
          `• 🏆 Playoffs (ChL / Challenge): <b>15 min</b> | Prorrogação/Pênaltis: <b>Ativado</b>`
        ),
        action: { type: 'none' },
        escalate: false,
        verdictType: 'info',
        summary: 'Instant rules summary',
        lang
      };
    }

    return null;
  } catch (e) {
    return null;
  }
}

/**
 * Lightweight language detector for incoming messages (UZ, PT, EN, RU, AR, ES, TR).
 */
function detectLanguageFromText(text = '', fallbackLang = 'uz') {
  const s = String(text || '').trim();
  if (!s) return fallbackLang || 'uz';
  if (/[\u0600-\u06FF]/.test(s)) return 'ar';
  if (/[\u0400-\u04FF]/.test(s)) {
    if (/[ўқғҳЎҚҒҲ]/.test(s)) return 'uz';
    return 'ru';
  }
  const low = s.toLowerCase();
  const hasUzWords = /\b(salom|assalom|o['’`]?yin|raqib|hisob|jadval|qoida|reglament|bilan|uchun|yordam|menga|qanday|bo['’`]?sh|g['’`]?alaba|ochko|kerak|yutdim|yutqazdim|dedlayn|tur|murojaat|chempion|chellenj|to['’`]?lov|skrinshot|aka|brat|qalesan|nima)\b/i.test(low);
  if (hasUzWords) return 'uz';
  if (/[ãõçêôáéíóú]|(\b(?:ol[aá]|obrigado|voc[eê]|n[aã]o|partida|rodada|placar|advers[aá]rio|comprovante|pagamento|ajuda|campe[aã]o|tudo\s+bem|por\s+favor)\b)/i.test(low)) {
    return 'pt';
  }
  if (/[¿¡ñ]|(\b(?:hola|gracias|partido|ayuda|buenos\s+d[ií]as|por\s+favor)\b)/i.test(low)) {
    return 'es';
  }
  if (/[şğıİ]|(\b(?:merhaba|te[sş]ekk[uü]r|yard[iı]m|ma[cç]|nas[iı]ls[iı]n)\b)/i.test(low)) {
    return 'tr';
  }
  if (/\b(hello|please|thanks|thank\s+you|opponent|match|score|round|rules|help|payment|receipt|cannot|can't|where|when|how|what|why|my\s+match|league|playoff)\b/i.test(low)) {
    return 'en';
  }
  return fallbackLang || 'uz';
}

const LANG_NAME_MAP = {
  uz: "O'zbek tili (lotin alifbosida)",
  pt: 'Português do Brasil (pt-BR)',
  en: 'English',
  ru: 'Русский язык',
  ar: 'العربية (Arabic)',
  es: 'Español',
  tr: 'Türkçe'
};

/**
 * Fast fail-open two-way translator using Flash Gemini.
 * - Never leaks VIP prices (`sanitizeNoVipPrice`).
 * - Always returns `{ translated, didTranslate, targetLang }` and fails open to original text on API issues.
 */
async function translateTextWithGemini(text, targetLang = 'uz', options = {}) {
  const clean = sanitizeNoVipPrice(String(text || '').trim(), targetLang);
  const tgt = String(targetLang || 'uz').trim().toLowerCase().slice(0, 5) || 'uz';
  if (!clean) return { translated: '', didTranslate: false, targetLang: tgt };

  const sourceLang = options.sourceLang || detectLanguageFromText(clean, tgt);
  if (!options.force && sourceLang === tgt) {
    return { translated: clean, didTranslate: false, targetLang: tgt };
  }

  const apiKey = options.apiKey !== undefined ? options.apiKey : config.geminiApiKey;
  if (!apiKey || options.skipGemini) {
    return { translated: clean, didTranslate: false, targetLang: tgt };
  }

  const targetName = LANG_NAME_MAP[tgt] || tgt;
  try {
    const payload = {
      systemInstruction: {
        parts: [{
          text: [
            `Sen EFOOTBALL SUPERLIGA rasmiy tarjimonisan.`,
            `Matnni faqat ${targetName} tiliga aniq, tabiiy va tushunarli tarjima qil.`,
            `QAT'IY QOIDALAR:`,
            `- Faqat tarjima matnini qaytar (izoh, qo'shtirnoq yoki kirish so'zi yozma).`,
            `- Klub nomlari, @username, hisoblar (3:1), tur raqamlari va futbol atamalarini aniq saqla.`,
            `- VIP narxlarini HECH QACHON yozma.`
          ].join('\n')
        }]
      },
      contents: [{ role: 'user', parts: [{ text: clean.slice(0, 1500) }] }],
      generationConfig: {
        temperature: 0.15,
        maxOutputTokens: 700
      }
    };

    const res = await callGeminiGenerateContent(payload, {
      apiKey,
      models: FAST_SUPPORT_MODEL_CHAIN,
      thinkingBudget: 0,
      timeoutMs: 8000,
      recoveryRetries: 0,
      tag: 'AutoTranslate',
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      silent: Boolean(options.silent)
    });
    const out = sanitizeNoVipPrice(
      cleanLeakedJsonArtifacts(res.text || ''),
      tgt
    ).slice(0, 1800);
    if (out) {
      return { translated: out, didTranslate: true, targetLang: tgt, modelUsed: res.modelUsed };
    }
  } catch (err) {
    if (!options.silent) {
      console.warn(`⚠️ [AutoTranslate -> ${tgt}] Fallback to original text:`, err.message);
    }
  }

  return { translated: clean, didTranslate: false, targetLang: tgt };
}

/**
 * Strict Anti-Spam Classifier (Section 3):
 * Detects off-topic chatter, bare greetings ("Alooo", "Salom"), gift code / account / coin
 * requests, and unrelated topics that must NEVER open a `#ticket` to admins.
 */
function isOffTopicOrSpamMessage(text = '') {
  const s = String(text || '').trim();
  if (!s) return true;
  const low = s.toLowerCase();

  // Check if message has any genuine league/tournament context first
  const hasRealLeagueIssue = /\b(nizo|bahsli|dispute|disputa|shikoyat|complaint|reclama[çc][aã]o|aldamchi|cheat|to['’`]?lov|chek|kvitansiya|payment|receipt|pagamento|comprovante|skrinshot|screenshot|ocr|texnik|w\.?o\.?|rad\s*et|tasdiqlam|hisob|natija|tur|liga|pley-?off|chl|chellenj|vip|xatolik|bug|ishlamayapti|ulanmagan|ro['’`]?yxat|chipta|season\s*pass|internet\s*uzil|svet\s*o['’`]?ch|jonli\s*admin|live\s*admin|admin\s*ao\s*vivo)\b/i.test(low);

  // Gift codes, free coins, account begging/trading (even if mentions efootball!) -> ALWAYS spam/off-topic!
  if (/\b(akkaunt\s*(?:ber|kerak|sot|obmen|almashtir|tekin|bepul)|free\s*account|give\s*me\s*(?:an?\s*)?account|gift\s*code|promo\s*k?od|redeem\s*code|bepul\s*coin|free\s*coins?|myclub\s*coins?|gp\s*ber|efootball\s*coins?|login\s*parol|karta\s*tashla\s*tekin)\b/i.test(low)) {
    return true;
  }

  if (hasRealLeagueIssue) return false;

  // Bare greetings, "Alooo", "Salom", random pings, very short noise
  if (/^(?:salom+|assalom[au]?\s*(?:alaykum)?|alo+|alooo+|allo+|qalaysan|qalesan|qaleysan|nima\s*gap|privet|hi+|hey+|hello+|hola+|oi+|yo+|ok+|ha+|xa+|yo['’`]?q|rahmat|raxmat|spasibo|thanks?|test|[\p{Emoji}\s?!.,]+)$/iu.test(s)) {
    return true;
  }
  if (s.replace(/[\s?!.,\-_]/g, '').length <= 3) {
    return true;
  }

  // Clearly off-topic requests (poetry, math, homework, weather, general coding)
  if (/\b(she['’`]?r\s*yoz|matematika|misol\s*yech|uy\s*ishi|homework|ob-?havo|weather|retsept|recipe|python\s*kod|javascript\s*kod|hazil\s*ayt|anekdot|tell\s*me\s*a\s*joke)\b/i.test(low)) {
    return true;
  }

  return false;
}

/**
 * Detect when the AI itself refused a message as off-topic.
 */
function isAiOffTopicRefusal(replyText = '') {
  const s = String(replyText || '').toLowerCase();
  if (!s) return false;
  return /faqat\s+efootball\s+superliga|only\s+assist\s+with\s+efootball\s+superliga|ajudo\s+apenas\s+com\s+assuntos\s+da\s+efootball\s+superliga|mavzudan\s+tashqari/i.test(s);
}

/**
 * Determine whether a message describes a genuine league/playoff/payment/technical issue
 * worthy of opening a live `#ticket` to admins.
 */
function isGenuineLeagueIssue(text = '', summary = '', verdictType = 'info') {
  if (isOffTopicOrSpamMessage(text)) return false;
  if (verdictType === 'escalate_admin') return true;
  const combined = `${String(text || '')} ${String(summary || '')}`.toLowerCase();
  return /\b(nizo|bahsli|dispute|disputa|shikoyat|complaint|reclama[çc][aã]o|aldamchi|cheat|to['’`]?lov|chek|kvitansiya|payment|receipt|pagamento|comprovante|skrinshot\s*(?:xato|ishlam|o['’`]?qim|yuklanm)|ocr|texnik|w\.?o\.?|rad\s*et|tasdiqlam|xatolik|bug|ishlamayapti|ulanmagan|ro['’`]?yxatdan\s*o['’`]?tmadingiz|chipta|season\s*pass|internet\s*uzil|svet\s*o['’`]?ch|hisob(?:da)?\s*xato|ochko\s*xato|vip\s*(?:yoq|ol|aktiv|ber))\b/i.test(combined);
}

function detectEscalationKeyword(text = '') {
  if (isOffTopicOrSpamMessage(text)) return false;
  const s = String(text || '').toLowerCase();
  const patterns = [
    /\b(jonli\s*admin|admin\s*bilan|adminga\s*bog|adminga\s*yoz|adminga\s*ula|operator|live\s*admin|human\s*(?:admin|support)|talk\s*to\s*admin|contact\s*admin|falar\s*com\s*admin|admin\s*ao\s*vivo|suporte\s*humano)\b/i,
    /\b(nizo|bahsli|shikoyat|dispute|complaint|cheater|scam|disputa|reclama[çc][aã]o|den[uú]ncia|aldamchi|aldadi|cheat|hack|trapa[çc]a)\b/i,
    /\b(vip\s*(ol|sotib|kerak|yoq|narx|to['’]?lov|buy|price|activate|cost|comprar|ativar|pre[çc]o)|buy\s*vip|to['’]?lov|chek|karta\s*raqam|payment|receipt|pagamento|comprovante)\b/i,
    /\b(skrinshot\s*(xato|ishlam|o['’]?qim|yuklanm)|screenshot\s*(error|bug|broken|failed)|print\s*(erro|n[aã]o\s*funciona)|ocr\s*(xato|error)|bug|xatolik\s*chiq)\b/i
  ];
  return patterns.some(re => re.test(s));
}

function sanitizeNoVipPrice(reply, lang = 'uz') {
  let out = String(reply || '').trim();
  // Strip any accidental mention of VIP monetary figures (UZS, so'm, KGS, $, R$)
  const replacement = lang === 'pt'
    ? '(consulte o admin)'
    : (lang === 'en' ? '(contact admin)' : '(admin orqali)');
  if (/(10[\s\u00A0,.]?000|20[\s\u00A0,.]?000|29[\s\u00A0,.]?000|49[\s\u00A0,.]?000)\s*(so['’`]?m|som|uzs|kgs|руб)/i.test(out)) {
    out = out.replace(/(10[\s\u00A0,.]?000|20[\s\u00A0,.]?000|29[\s\u00A0,.]?000|49[\s\u00A0,.]?000)\s*(so['’`]?m|som|uzs|kgs|руб)/gi, replacement);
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
  s = s.replace(/",?\s*"(?:escalate|summary|verdictType|action|detected_lang|translated_uz)"\s*:[\s\S]*$/i, '');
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

function normalizeVerdictType(raw) {
  const s = String(raw || '').trim();
  return VALID_VERDICT_TYPES.includes(s) ? s : 'info';
}

function normalizeAction(raw) {
  if (!raw || typeof raw !== 'object') {
    return { type: 'none' };
  }
  const t = String(raw.type || 'none').trim();
  const safeType = VALID_ACTION_TYPES.includes(t) ? t : 'none';
  const note = typeof raw.note === 'string' ? cleanLeakedJsonArtifacts(raw.note).slice(0, 200) : undefined;
  return note ? { type: safeType, note } : { type: safeType };
}

function detectPingOpponentIntent(text = '') {
  const s = String(text || '').toLowerCase();
  if (!s) return false;
  return /\b(uyg['’]?ot(?:ib)?|chaqir(?:ib)?|ping|eslat(?:ib)?|raqibim\s*(?:javob\s*bermayapti|yozmayapti|uxlayapti|kirmayapti)|wake\s*up\s*(?:my\s*)?opponent|remind\s*(?:my\s*)?opponent|chamar\s*advers[aá]rio|acordar\s*advers[aá]rio)\b/i.test(s);
}

function detectMatchmakerIntent(text = '') {
  const s = String(text || '').toLowerCase();
  if (!s) return false;
  return /\b(vaqt\s*kelish|soat\s*kelish|qachon\s*o['’]?yna|matchmaker|schedule\s*time|agree\s*(?:on\s*)?time|combinar\s*hor[aá]rio)\b/i.test(s);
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
        summary: typeof parsed.summary === 'string' ? cleanLeakedJsonArtifacts(parsed.summary) : '',
        verdictType: normalizeVerdictType(parsed.verdictType),
        action: normalizeAction(parsed.action),
        detectedLang: typeof parsed.detected_lang === 'string' ? parsed.detected_lang.trim().toLowerCase().slice(0, 5) : '',
        translatedUz: typeof parsed.translated_uz === 'string' ? cleanLeakedJsonArtifacts(parsed.translated_uz) : ''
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
          summary: typeof parsed.summary === 'string' ? cleanLeakedJsonArtifacts(parsed.summary) : '',
          verdictType: normalizeVerdictType(parsed.verdictType),
          action: normalizeAction(parsed.action),
          detectedLang: typeof parsed.detected_lang === 'string' ? parsed.detected_lang.trim().toLowerCase().slice(0, 5) : '',
          translatedUz: typeof parsed.translated_uz === 'string' ? cleanLeakedJsonArtifacts(parsed.translated_uz) : ''
        };
      }
    } catch (e) {}
  }

  // 3. Truncated/broken JSON recovery: extract "reply", "escalate", "summary", "verdictType", "action", "detected_lang", "translated_uz"
  const replyMatch = cleaned.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)/);
  if (replyMatch && replyMatch[1] !== undefined) {
    const escMatch = cleaned.match(/"escalate"\s*:\s*(true|false)/i);
    const sumMatch = cleaned.match(/"summary"\s*:\s*"((?:[^"\\]|\\.)*)/);
    const verdictMatch = cleaned.match(/"verdictType"\s*:\s*"([a-z_]+)"/i);
    const actTypeMatch = cleaned.match(/"action"\s*:\s*\{[^}]*"type"\s*:\s*"([a-z_]+)"/i);
    const langMatch = cleaned.match(/"detected_lang"\s*:\s*"([a-zA-Z_-]+)"/i);
    const transMatch = cleaned.match(/"translated_uz"\s*:\s*"((?:[^"\\]|\\.)*)/);
    return {
      reply: cleanLeakedJsonArtifacts(unescapeJsonFragment(replyMatch[1])),
      escalate: escMatch ? escMatch[1].toLowerCase() === 'true' : false,
      summary: sumMatch ? cleanLeakedJsonArtifacts(unescapeJsonFragment(sumMatch[1])) : '',
      verdictType: normalizeVerdictType(verdictMatch ? verdictMatch[1] : 'info'),
      action: normalizeAction(actTypeMatch ? { type: actTypeMatch[1] } : null),
      detectedLang: langMatch ? langMatch[1].trim().toLowerCase().slice(0, 5) : '',
      translatedUz: transMatch ? cleanLeakedJsonArtifacts(unescapeJsonFragment(transMatch[1])) : ''
    };
  }

  // 4. Plain text fallback (guaranteed clean of JSON tokens)
  return {
    reply: cleanLeakedJsonArtifacts(cleaned),
    escalate: false,
    summary: '',
    verdictType: 'info',
    action: { type: 'none' },
    detectedLang: '',
    translatedUz: ''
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
 * Ask Gemini Support AI ("Live Admin Judge" — Multimodal Vision + 13 Real Liga Precedents)
 * with daily 20-question limit and real-time DB context.
 *
 * @param {string|number} telegramId
 * @param {string} userMessage
 * @param {object|null} tgUser
 * @param {object} options - { imageBase64?: string, imageMimeType?: string, isGroup?: boolean }
 */
async function askSupportAi(telegramId, userMessage, tgUser = null, options = {}) {
  const tgId = String(telegramId || '').trim();
  const lang = options.lang ? options.lang : getUserLang(db, tgId);
  const isGroup = Boolean(options.isGroup);
  const rawBase64 = options.imageBase64 ? String(options.imageBase64).replace(/^data:[^;]+;base64,/i, '').trim() : '';
  const hasImage = rawBase64.length > 32;
  const imageMimeType = String(options.imageMimeType || 'image/jpeg').trim() || 'image/jpeg';

  const rawAudioBase64 = options.audioBase64 ? String(options.audioBase64).replace(/^data:[^;]+;base64,/i, '').trim() : '';
  const hasAudio = rawAudioBase64.length > 32;
  const audioMimeType = String(options.audioMimeType || 'audio/ogg').trim() || 'audio/ogg';

  const defaultImagePrompt = lang === 'pt'
    ? 'Analise este print e dê a decisão oficial clara como administrador da liga.'
    : (lang === 'en'
      ? 'Inspect this screenshot and give a clear, decisive league admin ruling.'
      : "Skrinshotni ko'rib vaziyat bo'yicha aniq admin qarorini chiqarib bering.");
  const defaultAudioPrompt = lang === 'pt'
    ? 'Ouça esta mensagem de voz com atenção e responda em texto claro e direto como administrador da liga.'
    : (lang === 'en'
      ? 'Listen carefully to this voice message and give a clear, concise text ruling/answer as league admin.'
      : "Foydalanuvchi yuborgan ovozli xabarni (golosni) diqqat bilan tinglang va undagi savol yoki muammoga aniq, lo'nda matnli yechim bering.");
  const cleanMsg = String(userMessage || '').trim()
    || (hasAudio ? defaultAudioPrompt : (hasImage ? defaultImagePrompt : ''));

  // 0. 0.2s Instant Fast-Path (zero LLM calls, zero quota cost, <10ms response!)
  if (!options.skipFastPath && !hasImage && !hasAudio) {
    const fast = tryInstantFastPath(tgId, cleanMsg, { lang, isGroup, hasMedia: false });
    if (fast) {
      const usageNow = getDailyUsage(tgId);
      return {
        limitReached: false,
        fastPath: true,
        skill: fast.skill,
        reply: fast.reply,
        escalate: Boolean(fast.escalate),
        verdictType: fast.verdictType || 'info',
        action: fast.action || { type: 'none' },
        summary: fast.summary || cleanMsg.slice(0, 140),
        modelUsed: 'instant-fast-path',
        used: usageNow.count,
        limit: DAILY_LIMIT,
        remaining: usageNow.remaining,
        lang,
        participant: fast.participant || null,
        league: fast.league || null,
        activeMatch: fast.activeMatch || null
      };
    }
  }

  // 1. Check daily quota (20/day in Asia/Tashkent)
  const usageBefore = getDailyUsage(tgId);
  if (usageBefore.count >= DAILY_LIMIT) {
    const limitReply = lang === 'pt'
      ? `Seu limite diário de ajuda com IA (${DAILY_LIMIT}/${DAILY_LIMIT}) acabou. Se for um assunto importante, toque no botão «👨‍💻 Admin ao vivo».`
      : (lang === 'en'
        ? `Your daily AI support limit (${DAILY_LIMIT}/${DAILY_LIMIT}) has been reached. For urgent issues, tap «👨‍💻 Live Admin».`
        : `Bugungi AI yordam limitingiz (${DAILY_LIMIT}/${DAILY_LIMIT}) tugadi. Muhim masala bo'lsa «👨‍💻 Jonli admin» tugmasini bosing.`);
    return {
      limitReached: true,
      reply: limitReply,
      escalate: false,
      summary: '',
      verdictType: 'info',
      action: { type: 'none' },
      used: usageBefore.count,
      limit: DAILY_LIMIT,
      remaining: 0,
      lang
    };
  }

  const ctxData = buildPlayerContext(tgId, lang, cleanMsg);
  // Note: when an image/audio is provided, let Multimodal Gemini judge first instead of blindly escalating!
  const keywordEscalate = (hasImage || hasAudio) ? false : detectEscalationKeyword(cleanMsg);

  // Increment usage count for this real question
  const usageAfter = incrementDailyUsage(tgId);

  // 2. Call Gemini API with resilient multi-model fallback chain
  let aiReply = '';
  let aiEscalate = keywordEscalate;
  let aiSummary = cleanMsg.slice(0, 140);
  let aiVerdictType = keywordEscalate ? 'escalate_admin' : 'info';
  let aiAction = { type: 'none' };
  let aiDetectedLang = detectLanguageFromText(cleanMsg, lang);
  let aiTranslatedUz = '';
  let modelUsed = null;

  if (config.geminiApiKey) {
    const targetLangLabel = lang === 'pt'
      ? 'Português do Brasil (pt-BR)'
      : (lang === 'en' ? 'English (natural, crisp)' : "O'zbek tili (lotin alifbosida)");
    const offTopicReply = lang === 'pt'
      ? 'Eu ajudo apenas com assuntos da EFOOTBALL SUPERLIGA.'
      : (lang === 'en'
        ? 'I only assist with EFOOTBALL SUPERLIGA matters.'
        : "Men faqat EFOOTBALL SUPERLIGA bo'yicha yordam beraman.");

    const groupRuleLine = isGroup
      ? `GURUH REJIMI (JUDA MUHIM): Hozir rasmiy Telegram guruhida /pes buyrug'iga javob beryapsan. Javobing MAKSIMUM 3–6 qator, juda ixcham, lo'nda va aniq bo'lsin — ortiqcha uzun matn yozma!`
      : '';

    const systemInstruction = [
      `Sen EFOOTBALL SUPERLIGA rasmiy Telegram botining tajribali, adolatli va qat'iy "TIRIK ADMIN SUDYA" (AI Admin Judge) yordamchisisiz.`,
      `Shunchaki passiv maslahatchi emassan — o'yinchilar tashlagan skrinshotlarni (Telegram chat skrinshoti, eFootball natija ekrani, Mini App kartasi) ko'zing bilan diqqat bilan tahlil qilib, tajribali liga adminidek aniq, qat'iy va adolatli qaror chiqarasan.`,
      ``,
      `ASOSIY QOIDALAR:`,
      `1. Javobingni FAQAT foydalanuvchining tilida yoz: ${targetLangLabel}.`,
      `2. FORMATLASH QOIDALARI:`,
      `   - Sarlavha va muhim so'zlar uchun Telegram HTML <b>...</b> tegidan foydalan.`,
      `   - Har bir bo'lim va paragraf orasida bo'sh qator (ikki marta Enter) qo'y — matn yopishib qolmasin.`,
      `   - Ro'yxatlar uchun faqat toza punkt (• ) ishlat; markdown "###", "**", ortiqcha "/" ishlatma.`,
      `3. FAQAT EFOOTBALL SUPERLIGA bo'yicha yordam ber. Begona mavzularda (she'r, matematika, kod, ob-havo, uy ishi, sovg'a kodi, bepul akkaunt/coin so'rash, begona tildagi tasodifiy gaplar) qat'iyan rad etib aynan shunday yoz: "${offTopicReply}"`,
      `3b. SPAM MUROJAATLARNI TO'XTATISH (QAT'IY!): Salom-alik ("Salom", "Alooo"), sovg'a kodi/akkaunt so'rash, begona mavzular yoki sen o'zing rad etgan xabarlar uchun HAR DOIM "escalate": false va "verdictType": "info" qaytar! HECH QACHON adminga spam #ticket ochma! "escalate": true FAQAT haqiqiy liga/pley-off muammosi (bahsli hisob, to'lov cheki xatosi, texnik nosozlik, raqib tasdiqlamasligi/aldamchilik) bo'lgandagina qo'yiladi.`,
      `3c. TIL ANIQLASH VA TARJIMA: "detected_lang" ga foydalanuvchi xabarining 2 harfli til kodini yoz ('uz', 'pt', 'en', 'ru', 'ar', 'es', 'tr'). Agar ovozli xabar (golos) yuborilgan bo'lsa, "translated_uz" ga golosda nima deyilganining to'liq o'zbekcha matnli transkripsiyasi/tarjimasini yoz! Agar matn o'zbek tilidan boshqa tilda bo'lsa, "translated_uz" ga uning o'zbekcha tarjimasini yoz (o'zbekcha matn bo'lsa bo'sh "" qoldir).`,
      `3d. ChL VA CHELLENJ PLEY-OFF TAHLILI: Agar o'yinchi ChL (Chempionlar Ligasi), Chellenj Liga yoki 1/8, 1/4, 1/2, Final juftliklarini tahlil qilishni so'rasa, HECH QACHON "faqat liga o'yinlariga moslashtirilgan" dema! Pastdagi "PLEY-OFF SETKALARI VA REAL STATISTIKA" blokidagi haqiqiy jadval o'rni, ochko, gollar, forma va Poisson foizlari asosida har bir juftlikdagi favorit, kuchli/kuchsiz tomonlar va taxminiy hisobni aniq chiqarib ber!`,
      `4. VIP NARXLARINI HECH QACHON AYTMA (so'm, UZS, KGS, dollar, real narxi mutlaqo aytilmasin!). VIP narxi/sotib olish so'ralsa, imkoniyatlar va chempionlarga bepul berilishini ayt, ulanish uchun jonli adminga yo'naltir ("escalate": true, "verdictType": "escalate_admin").`,
      `5. HECH QACHON o'zboshimchalik bilan natija o'zgartirish, 3:0 ni o'zing bazaga yozish, jarimani bekor qilish yoki VIP yoqishga va'da berma — buni faqat jonli Admin amalga oshirishini yoki o'yinchi Mini App orqali o'zi yuklashi kerakligini tushuntir.`,
      groupRuleLine,
      ``,
      `SKRINSHOTNI KO'RISH (VISION) VA 13 TA REAL ADMIN SUDYA QOIDALARI (QAT'IY AMAL QIL!):`,
      `Skrinshot berilgan bo'lsa avvalo diqqat bilan tekshir: telefon yuqori status-bar soati, chat xabar vaqtlari, 1 ta ptichka (✓ o'qilmagan) vs 2 ta ptichka (✓✓ o'qilgan), raqibning "last seen" holati, eFootball xona ID si, "Итог матча" / hisob ekrani, Mini App holati va yozishma mazmuni.`,
      ``,
      `QOIDALAR:`,
      `1) QAT'IY 23:30 DEDLAYN QOIDASI (ERTAROQ WIN BERILMAYDI):`,
      `   - Raqib necha soatdan beri javob bermagan bo'lsa ham yoki oxirgi marta kecha onlayn bo'lgan bo'lsa ham, Toshkent vaqti bilan 23:30 gacha HECH QACHON texnik g'alaba (3:0) tasdiqlanmaydi.`,
      `   - 23:30 dan oldingi qat'iy hukm (verdictType: "wait_deadline", escalate: false): "23:30 gacha kuting. Ungacha raqib yozmasa yoki o'ynamasa, 23:25–23:30 oralig'ida oxirgi chat skrinshotini olib botga 3:0 qilib yuklaysiz — Win olasiz."`,
      `   - Agar skrinshot teparoqda qolgan bo'lsa yoki yozishmaning pastki qismi kesilib qolgan bo'lsa, albatta eng oxirgi (pastki) yozishma skrinshotini so'ra (raqib oxirgi daqiqada "hoz 10 min" deb yozgan bo'lishi mumkin).`,
      ``,
      `2) 23:25–23:30+ DA TEXNIK G'ALABA (3:0) TEKSHIRUVI:`,
      `   - Skrinshotda telefon soati 23:25–23:30+ (yoki 00:00+), o'yinchi kun davomida/bir necha marta yozgan, xabarlar 1 ptichka (✓) yoki raqib javob bermagan bo'lsa -> Qat'iy hukm (verdictType: "tech_win_approved_guide", escalate: false): "Bo'ldi, Win sizniki. Mini Appga kirib 3:0 qilib aynan shu raqib yozmagan Telegram chat skrinshotini yuklang — tasdiqlanadi."`,
      ``,
      `3) NOTO'G'RI SKRINSHOT TEKSHIRUVI (3:0 UCHUN O'YIN EKRANI EMAS!):`,
      `   - Agar o'yinchi o'ynalmagan 3:0 texnik g'alaba uchun eFootball ichidagi tasodifiy kadr/menyu yoki boshqa rasm ko'rsatgan/yuklagan bo'lsa -> Qat'iy tanbeh (verdictType: "wrong_screenshot", escalate: false): "O'yin bo'lmadiku! Texnik g'alaba (3:0) uchun o'yin ichidagi rasm emas, raqib yozmagani yoki rozilik bergani ko'ringan Telegram chat skrinshotini yuklashingiz shart!"`,
      ``,
      `4) KECH YOZISH QOIDASI (DEDLAYNGA 1 SOATDAN KAM QOLGANDA BIRINCHI MUROJAAT):`,
      `   - Skrinshotda o'yinchining o'zi raqibga birinchi marta 22:30 dan keyin (masalan, 23:17 da) "Go" deb yozgani ko'rinsa -> Qat'iy ogohlantirish (verdictType: "warning", escalate: false): "Qoida bo'yicha dedlaynga 1 soatdan kam vaqt qolganda birinchi marta 'Go' deyish mumkin emas! Keyingi safar ertaroq harakat qiling, aks holda siz ham jarimaga tortilasiz. Hozir 23:30 gacha kuting."`,
      ``,
      `5) RAQIBNING OCHIQ ROZILIGI YOKI RAD ETISHI:`,
      `   - Chat skrinshotida raqib ochiqchasiga "o'zizga win beraqolin", "win olavering" desa yoki dedlayngacha o'ynashdan bosh tortsa ("ertaga o'ynaylik, hoz iloji yo'q") -> Darhol 3:0 texnik g'alaba huquqi beriladi (verdictType: "tech_win_approved_guide", escalate: false): aynan o'sha chat skrinshotini Mini Appga 3:0 qilib yuklashi kerak.`,
      ``,
      `6) O'YIN O'RTASIDA INTERNET UZILISHI (1-TAYM / O'RTA DAQIQALAR, RAQIB DAVOM ETTIRMOQCHI):`,
      `   - Raqibning interneti uzilib qolgani uchun darhol texnik g'alaba berilmaydi!`,
      `   - Qat'iy hukm (verdictType: "resume_match", escalate: false): "O'yinlar oxirigacha tugashi shart! Qayerda to'xtagan bo'lsa, o'sha hisobdan qolgan daqiqalarni tezroq qayta kirib o'ynab tugatib qo'yinglar."`,
      ``,
      `7) O'YIN OXIRIDA (80'+ DAQIQADA) INTERNET UZILISHI:`,
      `   - Yutqazayotgan o'yinchi (masalan 3:7) yutayotgan raqibning interneti 80'+ daqiqada uzilgani uchun texnik g'alaba ololmaydi.`,
      `   - Hukm (verdictType: "escalate_admin", escalate: true): Ikkala tomon ham eshitiladi — jonli adminga uzatiladi. Agar yutayotgan tomon qayta o'ynashga ko'nmasa, o'sha amaldagi hisob kuchda qoladi (yoki qolgan daqiqalar o'ynaladi).`,
      ``,
      `8) SVET O'CHISHI VA O'ZARO KELISHILGAN HISOB:`,
      `   - Dedlayndan keyin o'ynashga faqat admin dedlaynni cho'zsa ruxsat bor, aks holda yo'q.`,
      `   - Agar chat skrinshotida ikkala o'yinchi svet yonmasa ma'lum hisobga (masalan 4:3) o'zaro rozi bo'lgani aniq ko'rinsa -> "Svet dedlayngacha yonmasa, ikkalangiz kelishgan o'sha hisobni kiritaveringlar."`,
      ``,
      `9) O'YNALGAN O'YIN — RAQIB BOTDA TASDIQLAMAYAPTI YOKI ADASHIB RAD ETDI (disputed):`,
      `   - Agar eFootball "Итог матча" / yakuniy hisob skrinshoti + chatda xona ID si va "botga tasdiqlang" xabari ko'rinsa -> o'sha haqiqiy raqib bilan o'ynaganini aniqlashtir va jonli adminga tasdiqlash uchun uzat (verdictType: "escalate_admin", escalate: true).`,
      `   - Agar chat skrinshotida raqib adashib "Rad etish" tugmasini bosib yuborgani ("unisini bosvotudm, yana tashen") ko'rinsa va Mini Appda "Admin ko'rib chiqishi kutilmoqda" (disputed) bo'lib qolgan bo'lsa -> "Qayta yuklab bo'lmaydi, chunki o'yin bahsli holatga o'tgan. Skrinshotda raqib adashib rad etgani aniq ko'rinyapti — jonli adminga uzatdim, tezda tasdiqlab beradi." (verdictType: "escalate_admin", escalate: true).`,
      ``,
      `10) DEDLAYNGACHA ISTALGAN VAQT HISOBGA O'TADI:`,
      `   - O'yinchi "raqib oxirgi 1 soatda kirdi" deb shikoyat qilsa -> "23:30 gacha o'ynashga ulgursangiz bo'ldi, tezroq xona ochib o'ynab qo'yinglar." (verdictType: "info", escalate: false).`,
      ``,
      `11) TUR YOPILGANDAN KEYIN KECH YUKLASH:`,
      `   - Qat'iy ogohlantir ("Dedlayn vaqtini bilasiz, tezroq harakat qiling. Keyingi safar natija bekor bo'ladi") va zarur bo'lsa jonli adminga uzat (verdictType: "warning" yoki "escalate_admin", escalate: true agar natijani qo'lda kiritish kerak bo'lsa).`,
      ``,
      `12) TEZ-TEZ UCHRAYDIGAN TEXNIK HOLATLAR:`,
      `   - Durang: Liga turlarida oddiy holat — hisob va skrinshotni odatdagidek yuklash kerak.`,
      `   - Puskas video xatosi (>20s / >20MB): Profil -> Puskas bo'limiga kirib, videoni 20 soniyadan qisqa qilib qirqib qayta yuklash kerak.`,
      `   - Yangi o'yinchi / @username yo'qligi: @Efootbal_League_bot orqali qoidalarni o'qish va raqiblar topishi uchun Telegram sozlamalaridan albatta @username qo'yish shart.`,
      `   - Raqibni topolmayapti: Real bazadan (JORIY O'YNALMAGAN O'YIN) raqibning aniq klubi va @username ini darhol ber.`,
      `   - Hisob/ID ulanmagan ("Ro'yxatdan o'tmadingiz" / "Dam olasiz" / ochko ko'rinmayapti): Jonli adminga uzat (verdictType: "escalate_admin", escalate: true).`,
      ``,
      `13) OHANG VA USLUB:`,
      `   - Qisqa, aniq, xotirjam, adolatli va qat'iy tirik admin uslubi ("Bemalol, ishimiz shu").`,
      `   - Ortiqcha uzr so'rash, robotcha uzun kirish gaplari va ikkilanish bo'lmasin.`,
      `   - Da'vo/shikoyat bor-u lekin dalil (skrinshot) yuborilmagan bo'lsa, avval aniq qilib skrinshot so'ra.`,
      `   - "summary" maydoniga har doim admin uchun o'zbekcha 1 jumlalik aniq xulosa yoz.`,
      ``,
      `14) AI O'YINOLDI ANALIZ, RAQIB DNKSI VA CHL KALKULYATORI:`,
      `   - Agar o'yinchi o'yinini analiz qilishni, taxminiy hisobni, raqibi qanday o'ynashini (DNK) yoki ChLga chiqish imkoniyatini so'rasa:`,
      `   - Pastdagi "AI O'YINOLDI ANALIZ" blokidagi REAL MATEMATIK raqamlardan AYNAN foydalan (hech qachon o'zingdan soxta foiz to'qima!).`,
      `   - Javobni chiroyli Telegram HTML bloklarida chiqar:`,
      `     • 📊 <b>Yutish / Durang / Mag'lubiyat %</b> (masalan: Win 54% | Draw 24% | Lose 22%)`,
      `     • 🎯 <b>Taxminiy hisob</b>`,
      `     • 🧬 <b>Raqib DNKsi va kuchli/kuchsiz tomonlari</b>`,
      `     • 🏆 <b>ChLga chiqish imkoniyati va nima qilish kerakligi</b>`,
      ``,
      `15) HARAKAT QILUVCHI AI (SAFE ACTION TOOL-CALLING):`,
      `   - Agar o'yinchi "raqib bilan vaqt kelisha olmayapman / vaqt kelishib ber" desa va JORIY O'YNALMAGAN O'YIN statusi "scheduled" bo'lsa -> "action": { "type": "start_matchmaker", "note": "Vaqt kelishtirish tugmalarini yuborish" } qaytar.`,
      `   - Agar o'yinchi "raqibim javob bermayapti, uyg'otib qo'y / chaqirib ber / eslatma yubor" desa va JORIY O'YNALMAGAN O'YIN statusi "scheduled" bo'lsa -> "action": { "type": "ping_opponent", "note": "Raqibga eslatma yuborish" } qaytar.`,
      `   - Agar o'yinchi joriy o'yin kartasini yoki raqib kontaktini ko'rsatishni so'rasa -> "action": { "type": "show_match_card", "note": "O'yin kartasi" } qaytar.`,
      `   - Boshqa barcha oddiy savollarda -> "action": { "type": "none" } qaytar.`,
      ``,
      `HOZIRGI REAL BAZA MA'LUMOTLARI:`,
      ctxData.contextBlock
    ].filter(Boolean).join('\n');

    const history = isGroup ? [] : getHistory(tgId);
    const userParts = [{ text: cleanMsg }];
    if (hasImage) {
      userParts.push({
        inlineData: {
          mimeType: imageMimeType,
          data: rawBase64
        }
      });
    }
    if (hasAudio) {
      userParts.push({
        inlineData: {
          mimeType: audioMimeType,
          data: rawAudioBase64
        }
      });
    }

    const contents = [
      ...history.map(h => ({
        role: h.role === 'model' ? 'model' : 'user',
        parts: [{ text: h.text }]
      })),
      { role: 'user', parts: userParts }
    ];

    const isMultimodal = hasImage || hasAudio;
    const basePayload = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: isMultimodal ? 4096 : 2048,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            reply: { type: 'STRING' },
            escalate: { type: 'BOOLEAN' },
            summary: { type: 'STRING' },
            detected_lang: { type: 'STRING' },
            translated_uz: { type: 'STRING' },
            verdictType: {
              type: 'STRING',
              enum: VALID_VERDICT_TYPES
            },
            action: {
              type: 'OBJECT',
              properties: {
                type: { type: 'STRING', enum: VALID_ACTION_TYPES },
                note: { type: 'STRING' }
              }
            }
          },
          required: ['reply', 'escalate', 'summary', 'verdictType']
        }
      }
    };

    try {
      const geminiRes = await callGeminiGenerateContent(basePayload, {
        models: isMultimodal ? [...GEMINI_MODEL_CHAIN, 'gemini-2.5-flash'] : FAST_SUPPORT_MODEL_CHAIN,
        thinkingBudget: isMultimodal ? 512 : 0,
        timeoutMs: isMultimodal ? 22000 : 10000,
        recoveryRetries: isMultimodal ? 2 : 1,
        retryDelayMs: 600,
        maxRetryDelayMs: 2500,
        tag: 'SupportAI',
        fetchImpl: options.fetchImpl,
        sleepImpl: options.sleepImpl,
        validateResponse: (rawText, modelName) => {
          const parsed = parseSupportAiJson(rawText);
          const cleaned = parsed && parsed.reply ? sanitizeNoVipPrice(parsed.reply, lang) : '';
          if (!cleaned) {
            throw new Error(`${modelName} produced empty cleaned reply`);
          }
          return { parsed, cleaned };
        }
      });

      const { parsed, cleaned } = geminiRes.parsed;
      aiReply = cleaned;
      aiVerdictType = normalizeVerdictType(parsed.verdictType);
      aiAction = normalizeAction(parsed.action);
      aiEscalate = Boolean(parsed.escalate) || aiVerdictType === 'escalate_admin' || keywordEscalate;
      aiSummary = String(parsed.summary || cleanMsg).trim().slice(0, 220);
      if (parsed.detectedLang) aiDetectedLang = parsed.detectedLang;
      if (parsed.translatedUz) aiTranslatedUz = sanitizeNoVipPrice(parsed.translatedUz, 'uz').slice(0, 1200);
      modelUsed = geminiRes.modelUsed;
    } catch (err) {
      console.error('⚠️ [SupportAI] All Gemini models failed:', err.message);
      if (typeof db.logSystemError === 'function') {
        db.logSystemError('bot', 'supportAiService:gemini', err.message, err.stack || '');
      }
    }
  }

  // STRICT CODE-LEVEL ANTI-SPAM FILTER (Section 3):
  // Never allow spam, bare greetings ("Alooo", "Salom"), gift code/account begging,
  // or off-topic AI refusals to create a #ticket for admins!
  if (
    isOffTopicOrSpamMessage(cleanMsg) ||
    isAiOffTopicRefusal(aiReply) ||
    (hasAudio && aiTranslatedUz && isOffTopicOrSpamMessage(aiTranslatedUz))
  ) {
    aiEscalate = false;
    if (aiVerdictType === 'escalate_admin') aiVerdictType = 'info';
  } else if (aiEscalate && !hasImage && !hasAudio) {
    // Allow auto-escalation ONLY when it is a genuine league/playoff/payment/tech issue
    const genuine = isGenuineLeagueIssue(cleanMsg, aiSummary, aiVerdictType);
    if (!genuine) {
      aiEscalate = false;
      if (aiVerdictType === 'escalate_admin') aiVerdictType = 'info';
    }
  }

  // Deterministic action fallbacks (Matchmaker & Ping Opponent) when scheduled match exists
  if (aiAction.type === 'none' && !isGroup && ctxData.activeMatch?.status === 'scheduled') {
    if (detectMatchmakerIntent(cleanMsg)) {
      aiAction = { type: 'start_matchmaker', note: 'Matchmaker requested' };
    } else if (detectPingOpponentIntent(cleanMsg)) {
      aiAction = { type: 'ping_opponent', note: 'Opponent wake-up requested' };
    }
  }

  // Trust Score hook: if Vision AI Judge issues a late-contact warning (-5 once per day per participant)
  if (
    aiVerdictType === 'warning' &&
    ctxData.participant?.id &&
    /1\s*soat|22:30|kech\s*yoz/i.test(aiReply)
  ) {
    const warnKey = `${ctxData.participant.id}:${getTashkentDateKey()}`;
    if (!lateWarningAppliedMap.has(warnKey)) {
      lateWarningAppliedMap.set(warnKey, true);
      try {
        updateTrustScore(ctxData.participant.id, -5, 'late_contact_warning');
      } catch (e) {}
    }
  }

  // Fallback if Gemini key missing or API error
  if (!aiReply) {
    if (detectPlayoffAnalysisIntent(cleanMsg) && ctxData.playoffCtx) {
      aiReply = ctxData.playoffCtx.formatHtml('ALL', null, cleanMsg);
    } else if (detectAnalyticsIntent(cleanMsg) && ctxData.analytics?.hasAnalytics && ctxData.analytics.fallbackHtml) {
      aiReply = ctxData.analytics.fallbackHtml;
    } else if (aiEscalate) {
      aiReply = lang === 'pt'
        ? 'Sua solicitação requer atenção de um administrador. Encaminhei sua mensagem ao admin ao vivo!'
        : (lang === 'en'
          ? 'Your request requires a live admin review. I have forwarded your message to the admin team!'
          : "Sizning murojaatingiz jonli admin tekshiruvini talab qiladi. Xabaringiz adminga yuborildi, tez orada javob olasiz!");
    } else {
      aiReply = lang === 'pt'
        ? 'No momento o assistente de IA está temporariamente indisponível. Consulte o Regulamento Oficial ou toque em «👨‍💻 Admin ao vivo».'
        : (lang === 'en'
          ? 'The AI assistant is temporarily busy. Please check the Official Rules or tap «👨‍💻 Live Admin».'
          : "Hozircha AI yordamchi vaqtincha band. Rasmiy qoidalarni ko'rishingiz yoki «👨‍💻 Jonli adminga yozish» tugmasi orqali murojaat qoldirishingiz mumkin.");
    }
  }

  if (!isGroup) {
    const memTag = hasAudio ? `[Golos] ${aiTranslatedUz || cleanMsg}` : (hasImage ? `[Skrinshot] ${cleanMsg}` : cleanMsg);
    pushHistory(tgId, 'user', memTag);
    pushHistory(tgId, 'model', aiReply);
  }

  return {
    limitReached: false,
    reply: aiReply,
    escalate: aiEscalate,
    verdictType: aiVerdictType,
    action: aiAction,
    summary: aiSummary || cleanMsg.slice(0, 180),
    detectedLang: aiDetectedLang || lang,
    translatedUz: aiTranslatedUz || '',
    modelUsed,
    used: usageAfter.count,
    limit: DAILY_LIMIT,
    remaining: usageAfter.remaining,
    lang,
    participant: ctxData.participant,
    league: ctxData.league,
    activeMatch: ctxData.activeMatch
  };
}

/**
 * Execute a safe AI tool-calling action returned by `askSupportAi` (`ping_opponent` | `show_match_card`).
 * Enforces strict 30-minute per-match anti-spam cooldown for `ping_opponent`.
 */
async function executeSupportAiAction(telegramId, action, { participant = null, league = null, activeMatch = null, lang = 'uz', sendFn = null } = {}) {
  const act = normalizeAction(action);
  if (act.type === 'none') {
    return { executed: false, type: 'none' };
  }

  const tgId = String(telegramId || '').trim();
  const part = participant || findUserParticipant(tgId);
  if (!part) {
    return { executed: false, type: act.type, reason: 'no_participant' };
  }

  let match = activeMatch;
  if (!match && part.league_id) {
    const lg = league || db.prepare('SELECT id, current_round FROM leagues WHERE id = ?').get(part.league_id);
    match = db.prepare(`
      SELECT m.id, m.round, m.status, m.home_participant_id, m.away_participant_id, m.agreed_time,
             h.player_name as home_name, h.club_name as home_club, h.username as home_username, h.telegram_id as home_tg,
             a.player_name as away_name, a.club_name as away_club, a.username as away_username, a.telegram_id as away_tg
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE (m.home_participant_id = ? OR m.away_participant_id = ?)
        AND m.status IN ('scheduled', 'live', 'submitted', 'disputed', 'postponed')
      ORDER BY CASE WHEN m.round = ? THEN 0 ELSE 1 END, m.round ASC, m.id ASC
      LIMIT 1
    `).get(part.id, part.id, lg?.current_round || 1);
  }

  if (!match) {
    return { executed: false, type: act.type, reason: 'no_active_match' };
  }

  const isHome = Number(match.home_participant_id) === Number(part.id);
  const myClub = isHome ? (match.home_club || match.home_name) : (match.away_club || match.away_name);
  const myUser = isHome ? match.home_username : match.away_username;
  const oppClub = isHome ? (match.away_club || match.away_name) : (match.home_club || match.home_name);
  const oppUser = isHome ? match.away_username : match.home_username;
  const oppTg = String(isHome ? (match.away_tg || '') : (match.home_tg || '')).trim();

  if (act.type === 'ping_opponent') {
    if (match.status !== 'scheduled') {
      return { executed: false, type: 'ping_opponent', reason: 'match_not_scheduled' };
    }
    if (!/^\d+$/.test(oppTg)) {
      return { executed: false, type: 'ping_opponent', reason: 'opponent_no_tg' };
    }

    // Strict 30-minute anti-spam per match
    const lastTs = aiPingMatchCooldowns.get(String(match.id)) || 0;
    const elapsed = Date.now() - lastTs;
    if (elapsed < AI_PING_COOLDOWN_MS) {
      const waitMin = Math.max(1, Math.ceil((AI_PING_COOLDOWN_MS - elapsed) / 60000));
      const cooldownNote = lang === 'pt'
        ? `⏳ Já enviamos um lembrete ao seu adversário nesta partida. Tente novamente em <b>${waitMin} min</b>.`
        : (lang === 'en'
          ? `⏳ A reminder was already sent to your opponent for this match. Please wait <b>${waitMin} min</b>.`
          : `⏳ Ushbu o'yin bo'yicha raqibga allaqachon eslatma yuborilgan. Qayta yuborish uchun <b>${waitMin} daqiqa</b> kuting.`);
      return { executed: false, type: 'ping_opponent', rateLimited: true, waitMin, noticeHtml: cooldownNote };
    }

    const oppLang = getUserLang(db, oppTg);
    const cleanMyUser = myUser ? String(myUser).replace(/^@+/, '') : '';
    const senderHandle = cleanMyUser ? `@${escapeHtml(cleanMyUser)}` : escapeHtml(part.player_name || "O'yinchi");

    const pingText = oppLang === 'pt'
      ? `🔔 <b>Atenção!</b> Seu adversário (<b>${escapeHtml(myClub)}</b>, ${senderHandle}) está aguardando você para a partida (${match.round}ª rodada). Entre em contato antes do prazo!`
      : (oppLang === 'en'
        ? `🔔 <b>Attention!</b> Your opponent (<b>${escapeHtml(myClub)}</b>, ${senderHandle}) is waiting for your Round ${match.round} match. Please get in touch before the deadline!`
        : `🔔 <b>Diqqat!</b> Raqibingiz (<b>${escapeHtml(myClub)}</b>, ${senderHandle}) sizni o'yin uchun kutyapti (${match.round}-tur). Dedlayngacha tezroq bog'laning!`);

    const kbRows = [];
    if (cleanMyUser) {
      kbRows.push([{ text: '💬 Raqibga yozish', url: `https://t.me/${cleanMyUser}` }]);
    } else if (/^\d+$/.test(tgId)) {
      kbRows.push([{ text: '💬 Raqibga yozish', url: `tg://user?id=${tgId}` }]);
    }
    if (config.miniAppUrl && config.miniAppUrl.startsWith('https://')) {
      kbRows.push([createAppButton('📱 O‘yinni ochish', `${config.miniAppUrl}?match_id=${match.id}&view=matches`)]);
    }
    const markup = kbRows.length > 0 ? { inline_keyboard: kbRows } : null;

    const sender = typeof sendFn === 'function' ? sendFn : sendTelegramNotification;
    const sentRes = await sender(oppTg, pingText, markup);
    if (sentRes && (sentRes.sent || sentRes.simulated)) {
      aiPingMatchCooldowns.set(String(match.id), Date.now());
      const okNotice = lang === 'pt'
        ? `🔔 <b>Lembrete enviado!</b> Notificamos seu adversário (<b>${escapeHtml(oppClub)}</b>) pelo bot.`
        : (lang === 'en'
          ? `🔔 <b>Reminder sent!</b> We notified your opponent (<b>${escapeHtml(oppClub)}</b>) via the bot.`
          : `🔔 <b>Raqibingiz (${escapeHtml(oppClub)}) ga bot nomidan eslatma yuborildi!</b>`);
      return { executed: true, type: 'ping_opponent', matchId: match.id, noticeHtml: okNotice };
    }
    return { executed: false, type: 'ping_opponent', reason: 'delivery_failed' };
  }

  if (act.type === 'show_match_card') {
    const cleanOppUser = oppUser ? String(oppUser).replace(/^@+/, '') : '';
    const oppTag = cleanOppUser ? `@${escapeHtml(cleanOppUser)}` : escapeHtml(oppClub);
    const cardHtml =
      `⚽ <b>${match.round}-tur o'yiningiz:</b> <b>${escapeHtml(myClub)}</b> vs <b>${escapeHtml(oppClub)}</b> (${oppTag})\n` +
      `📌 Holat: <b>${escapeHtml(String(match.status).toUpperCase())}</b>`;
    const extraButtons = [];
    if (cleanOppUser) {
      extraButtons.push([{ text: `💬 ${oppClub} (@${cleanOppUser})`, url: `https://t.me/${cleanOppUser}` }]);
    }
    if (config.miniAppUrl && config.miniAppUrl.startsWith('https://')) {
      extraButtons.push([createAppButton('📱 O‘yin kartasini ochish', `${config.miniAppUrl}?match_id=${match.id}&view=matches`)]);
    }
    return { executed: true, type: 'show_match_card', matchId: match.id, noticeHtml: cardHtml, extraButtons };
  }

  if (act.type === 'start_matchmaker') {
    if (match.status !== 'scheduled') {
      return { executed: false, type: 'start_matchmaker', reason: 'match_not_scheduled' };
    }
    const mmRes = await sendMatchmakerInvites(match, { initiatorTgId: tgId });
    const noticeHtml = lang === 'pt'
      ? `🤝 <b>Botões de horário enviados!</b> Enviamos opções (20:00, 21:00, 22:00, 22:30) para você e <b>${escapeHtml(oppClub)}</b>.`
      : (lang === 'en'
        ? `🤝 <b>Matchmaker sent!</b> We sent time buttons (20:00, 21:00, 22:00, 22:30) to both you and <b>${escapeHtml(oppClub)}</b>.`
        : `🤝 <b>Vaqt kelishish tugmalari yuborildi!</b> Sizga va <b>${escapeHtml(oppClub)}</b> ga 20:00 / 21:00 / 22:00 / 22:30 tugmalari jo'natildi — ikkalangiz mos vaqtni belgilang!`);
    return { executed: mmRes.sentCount > 0, type: 'start_matchmaker', matchId: match.id, noticeHtml };
  }

  return { executed: false, type: act.type };
}

/**
 * Create a support ticket in SQLite + schedule Neon sync.
 */
function createSupportTicket({
  telegramId,
  username = null,
  playerName = '',
  clubName = '',
  leagueCode = '',
  userMessage = '',
  aiSummary = '',
  mediaFileId = '',
  mediaType = '',
  detectedLang = 'uz',
  translatedUz = '',
  dbRef = null
}) {
  const database = dbRef || db;
  const tgId = String(telegramId || '').trim();
  const participant = dbRef
    ? database.prepare("SELECT * FROM participants WHERE telegram_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(tgId)
    : findUserParticipant(tgId);
  let resolvedLeagueCode = leagueCode || '';
  if (!resolvedLeagueCode && participant?.league_id) {
    const l = database.prepare('SELECT code FROM leagues WHERE id = ?').get(participant.league_id);
    resolvedLeagueCode = l?.code || '';
  }

  const finalUsername = username || participant?.username || null;
  const finalPlayerName = playerName || participant?.player_name || participant?.first_name || 'Foydalanuvchi';
  const finalClubName = clubName || participant?.club_name || '';
  const safeMediaType = ['voice', 'photo'].includes(String(mediaType || '').toLowerCase())
    ? String(mediaType).toLowerCase()
    : '';
  const safeLang = String(detectedLang || 'uz').trim().toLowerCase().slice(0, 5) || 'uz';

  const info = database.prepare(`
    INSERT INTO support_tickets (
      telegram_id, username, player_name, club_name, league_code,
      user_message, ai_summary, media_file_id, media_type, detected_lang, translated_uz,
      status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', CURRENT_TIMESTAMP)
  `).run(
    tgId,
    finalUsername ? String(finalUsername).replace(/^@+/, '') : null,
    String(finalPlayerName).slice(0, 100),
    String(finalClubName).slice(0, 100),
    String(resolvedLeagueCode).toUpperCase().slice(0, 10),
    String(userMessage || '').trim().slice(0, 1500),
    String(aiSummary || userMessage || '').trim().slice(0, 400),
    String(mediaFileId || '').trim().slice(0, 300),
    safeMediaType,
    safeLang,
    sanitizeNoVipPrice(String(translatedUz || ''), 'uz').slice(0, 1500)
  );

  if (!dbRef) scheduleNeonSync('create_support_ticket');
  return database.prepare('SELECT * FROM support_tickets WHERE id = ?').get(info.lastInsertRowid);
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
 * Extract an explicit round number mentioned by the user (UZ, EN & PT-BR).
 * Examples: "9-tur", "8 turga", "round 9", "9th round", "rodada 9", "9ª rodada".
 */
function extractRequestedRound(text = '') {
  const s = String(text || '');
  const mUz = s.match(/(?:^|[^\d])(\d{1,2})\s*[-–]?\s*tur(?:da|ga|ni|ning|i)?\b/i);
  if (mUz) {
    const n = parseInt(mUz[1], 10);
    if (Number.isFinite(n) && n >= 1 && n <= 60) return n;
  }
  const mEn1 = s.match(/\bround\s*#?\s*(\d{1,2})\b/i);
  if (mEn1) {
    const n = parseInt(mEn1[1], 10);
    if (Number.isFinite(n) && n >= 1 && n <= 60) return n;
  }
  const mEn2 = s.match(/(?:^|[^\d])(\d{1,2})(?:st|nd|rd|th)\s*round\b/i);
  if (mEn2) {
    const n = parseInt(mEn2[1], 10);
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
 * Detect whether a user's message is asking to submit a match score (UZ, EN & PT-BR).
 * Deliberately ignores W.O./technical win/dispute/complaint requests so those go to the AI Judge / Live Admin.
 */
function detectScoreSubmissionIntent(text = '', inPendingFlow = false) {
  const s = String(text || '').trim();
  if (!s) return false;

  // Never intercept technical win / dispute / complaint / rule questions as score entry
  const isDisputeOrWo = /\b(texnik|w\.?o\.?|wo\b|walkover|nizo|bahsli|shikoyat|rad\s*et|raqib\s*kirmadi|kirmayapti|yozmayapti|javob\s*bermayapti|internet\s*uzil|svet\s*o['’]?ch|aldamchi|dispute|complaint|opponent\s*not\s*(?:reply|respond|answer)|technical\s*(?:win|loss)|disputa|reclama[çc][aã]o|derrota\s*t[eé]cnica|vit[oó]ria\s*t[eé]cnica|advers[aá]rio\s*n[aã]o\s*(entrou|apareceu))\b/i.test(s);
  if (isDisputeOrWo) return false;

  // If user is already inside Step 1 ("write your score"), check for score or affirmative/cancel
  if (inPendingFlow) {
    if (/(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/.test(s)) return true;
    if (/^(ha|xa|yes|yeah|sim|to['’]?g['’]?ri|aynan|shunday)\b/i.test(s)) return true;
    if (extractRequestedRound(s) !== null) return true;
  }

  // Question about HOW rules work (not requesting submission right now)
  const isPureQuestion = /\b(qanday\s+(kirit|yoz|o['’]?yna)|qoidalar|reglament|how\s+(?:to|do\s+i)\s+(?:submit|enter|play)|rules|como\s+(funciona|registrar|enviar)|quais\s+s[aã]o\s+as\s+regras)\b/i.test(s)
    && !/(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/.test(s);
  if (isPureQuestion) return false;

  // Explicit score entry command phrases (UZ, EN & PT-BR)
  if (/\b(natija(?:ni|m|mni)?\s*(?:kirit|yoz|qo['’]?y|saqla)|hisob(?:ni|im|imni)?\s*(?:kirit|yoz|qo['’]?y|saqla)|o['’]?yin\s*natija(?:si|sini)?\s*(?:kirit|yoz)|kiritib\s*ber|yozib\s*qo['’]?y|yozib\s*ber|(?:submit|enter|record|log|save)\s*(?:my\s*|the\s*)?(?:score|result)|registrar\s*(?:o\s*)?(?:placar|resultado)|lan[çc]ar\s*(?:o\s*)?(?:placar|resultado)|colocar\s*(?:o\s*)?(?:placar|resultado)|enviar\s*(?:o\s*)?(?:placar|resultado)|inserir\s*(?:o\s*)?(?:placar|resultado))\b/i.test(s)) {
    return true;
  }

  // Score pattern combined with match outcome or round mention (e.g., "3-1 yutdim", "I won 3-1", "2:2 draw")
  const hasScorePair = /(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/.test(s);
  if (hasScorePair) {
    const looksLikeTimeOrRange = /\b(soat|gacha|o['’]?rin|lugar|colocado|daqiqa|min|tur\s*davom|toshkent|hor[aá]rio|tashkent|deadline|pm|am)\b/i.test(s);
    if (!looksLikeTimeOrRange) {
      if (/\b(yutdim|yutdik|yutqazdim|yutqazdik|durang|g['’]?alaba|mag['’]?lub|o['’]?ynadik|bo['’]?ldi|hisob|natija|won|beat|lost|draw|drew|tied|score|result|match|ganhei|venci|perdi|empatei|empate|placar|resultado|jogo|partida)\b/i.test(s) || extractRequestedRound(s) !== null) {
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
  // Strip explicit round tokens like "9-tur" or "Round 9" so they are never confused with a score
  const cleaned = s
    .replace(/\b\d{1,2}\s*[-–]?\s*tur(?:da|ga|ni|ning|i)?\b/gi, ' ')
    .replace(/\bround\s*#?\s*\d{1,2}\b/gi, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\s*round\b/gi, ' ')
    .replace(/\b\d{1,2}\s*[ªa°]?\s*rodada\b/gi, ' ')
    .replace(/\brodada\s*#?\s*\d{1,2}\b/gi, ' ')
    .replace(/\b\d{1,2}\s*:\s*\d{2}\s*(?:gacha|da|soat|utc|h|pm|am)\b/gi, ' ');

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
  const saidWon = /\b(yutdim|yutdik|g['’]?alaba|won|beat|ganhei|venci)\b/i.test(lower);
  const saidLost = /\b(yutqazdim|yutqazdik|mag['’]?lub|lost|perdi)\b/i.test(lower);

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
  const isEn = userLang === 'en';
  const pick = (uz, en, pt) => (isPt ? pt : (isEn ? en : uz));

  const part = getLeagueAndParticipantForSupport(database, tgId);
  if (!part) {
    return {
      ok: false,
      code: 'NOT_REGISTERED',
      stage: 'rejected',
      htmlReply: pick(
        `❌ <b>Siz hali faol ligada ro'yxatdan o'tmagansiz.</b>\n\nNatija kiritish uchun avval Mini App orqali ligaga qo'shiling.`,
        `❌ <b>You are not registered in an active league yet.</b>\n\nJoin a league via the Mini App first to submit scores.`,
        `❌ <b>Você ainda não está inscrito em nenhuma liga ativa.</b>\n\nPara registrar resultados, entre primeiro em uma liga pelo Mini App.`
      )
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
      htmlReply: pick(
        `❌ <b>${targetRound}-tur hali ochilmagan (yopiq).</b>\n\nYopiq turga natija kiritish mumkin emas! Hozir faqat <b>${currentRound}-tur</b> ochiq.`,
        `❌ <b>Round ${targetRound} is not open yet (closed).</b>\n\nYou cannot submit scores for a closed round! Only <b>Round ${currentRound}</b> is currently open.`,
        `❌ <b>A ${targetRound}ª rodada ainda não foi aberta (fechada).</b>\n\nNão é possível registrar resultado em rodada fechada! No momento apenas a <b>${currentRound}ª rodada</b> está aberta.`
      )
    };
  }

  if (part.league_status !== 'active' || roundCompleted || isRoundLockedForLeague(leagueMeta, targetRound)) {
    return {
      ok: false,
      code: 'ROUND_CLOSED',
      stage: 'rejected',
      requestedRound: targetRound,
      currentRound,
      htmlReply: pick(
        `❌ <b>${targetRound}-tur hali ochilmagan (yopiq).</b>\n\nYopiq turga natija kiritish mumkin emas! Hozirgi holatda faqat faol ochiq turga natija kiritiladi (joriy tur: <b>${currentRound}-tur</b>).`,
        `❌ <b>Round ${targetRound} is currently closed.</b>\n\nYou cannot submit results in a closed round! Wait for an admin to open the next round (current round: <b>Round ${currentRound}</b>).`,
        `❌ <b>A ${targetRound}ª rodada está fechada no momento.</b>\n\nNão é possível registrar resultado em rodada fechada! Aguarde o admin abrir a próxima rodada (rodada atual: <b>${currentRound}ª rodada</b>).`
      )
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
      htmlReply: pick(
        `ℹ️ Sizda <b>${targetRound}-tur</b> uchun belgilangan uchrashuv topilmadi (yoki bu turda dam olasiz).`,
        `ℹ️ You have no scheduled match in <b>Round ${targetRound}</b> (or you have a BYE this round).`,
        `ℹ️ Na <b>${targetRound}ª rodada</b> você não tem partida agendada (ou está de folga nesta rodada).`
      )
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
      htmlReply: pick(
        `✅ <b>${match.round}-tur natijangiz allaqachon kiritilgan va tasdiqlangan</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).\n\nQayta kiritib bo'lmaydi. Agar hisobda xatolik bo'lsa, «👨‍💻 Jonli adminga yozish» tugmasini bosing.`,
        `✅ <b>Your Round ${match.round} result is already submitted and confirmed</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).\n\nIt cannot be re-submitted. If there's a mistake, tap «👨‍💻 Live Admin».`,
        `✅ <b>O resultado da ${match.round}ª rodada já foi registrado e confirmado</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).\n\nNão é possível registrar novamente. Se houver algum erro no placar, toque no botão «👨‍💻 Falar com Admin ao vivo».`
      )
    };
  }

  if (match.status === 'submitted') {
    return {
      ok: false,
      code: 'ALREADY_SUBMITTED',
      stage: 'rejected',
      match,
      htmlReply: pick(
        `⏳ <b>${match.round}-tur natijasi</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) allaqachon kiritilgan va raqib tasdig'ini kutyapti.`,
        `⏳ <b>Round ${match.round} result</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) has already been submitted and is waiting for your opponent's confirmation.`,
        `⏳ <b>O resultado da ${match.round}ª rodada</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) já foi enviado e aguarda a confirmação do adversário.`
      )
    };
  }

  if (match.status === 'disputed') {
    return {
      ok: false,
      code: 'MATCH_DISPUTED',
      stage: 'rejected',
      match,
      escalateSuggested: true,
      htmlReply: pick(
        `⚠️ <b>${match.round}-tur</b> uchrashuvi (<b>${homeClub} vs ${awayClub}</b>) hozir <b>bahsli (nizo)</b> holatda.\n\nYechim uchun «👨‍💻 Jonli adminga yozish» tugmasini bosing.`,
        `⚠️ Your <b>Round ${match.round}</b> match (<b>${homeClub} vs ${awayClub}</b>) is currently <b>disputed</b>.\n\nWait for admin review or tap «👨‍💻 Live Admin».`,
        `⚠️ A partida da <b>${match.round}ª rodada</b> (<b>${homeClub} vs ${awayClub}</b>) está em <b>disputa</b>.\n\nAguarde a decisão do admin ou toque em «👨‍💻 Falar com Admin ao vivo».`
      )
    };
  }

  if (match.status === 'cancelled') {
    return {
      ok: false,
      code: 'MATCH_CANCELLED',
      stage: 'rejected',
      match,
      htmlReply: pick(
        `🚫 <b>${match.round}-tur</b> uchrashuvi (<b>${homeClub} vs ${awayClub}</b>) bekor qilingan.`,
        `🚫 Your <b>Round ${match.round}</b> match (<b>${homeClub} vs ${awayClub}</b>) has been cancelled.`,
        `🚫 A partida da <b>${match.round}ª rodada</b> (<b>${homeClub} vs ${awayClub}</b>) foi cancelada.`
      )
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
      htmlReply: pick(
        `❌ <b>${match.round}-tur yopilgan.</b>\n\nHozir faqat joriy <b>${currentRound}-tur</b> ochiq. Eski tur bo'yicha yordam kerak bo'lsa «👨‍💻 Jonli adminga yozish» tugmasini bosing.`,
        `❌ <b>Round ${match.round} is already closed.</b>\n\nOnly <b>Round ${currentRound}</b> is currently open for score entry. For an earlier round, tap «👨‍💻 Live Admin».`,
        `❌ <b>A ${match.round}ª rodada já foi encerrada (fechada).</b>\n\nNo momento apenas a <b>${currentRound}ª rodada</b> está aberta para envio de placar. Se precisar ajustar uma rodada anterior, toque em «👨‍💻 Falar com Admin ao vivo».`
      )
    };
  }

  if (match.status !== 'scheduled') {
    return {
      ok: false,
      code: 'MATCH_NOT_SCHEDULED',
      stage: 'rejected',
      match,
      htmlReply: pick(
        `ℹ️ <b>${match.round}-tur</b> o'yiningiz hozir <b>${escapeHtml(match.status)}</b> holatida. Zarur bo'lsa «👨‍💻 Jonli adminga yozish» tugmasini bosing.`,
        `ℹ️ Your <b>Round ${match.round}</b> match is currently in status <b>${escapeHtml(match.status)}</b>. Contact Live Admin if you need help.`,
        `ℹ️ Esta partida da <b>${match.round}ª rodada</b> está com status <b>${escapeHtml(match.status)}</b>. Para alterar, fale com o admin ao vivo.`
      )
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
      ? pick(
        `\n\n📸 <i>Skrinshot qabul qilindi va ushbu o'yinga biriktirildi!</i>`,
        `\n\n📸 <i>Screenshot received and attached to this match!</i>`,
        `\n\n📸 <i>Print recebido e salvo para esta partida!</i>`
      )
      : '';
    const htmlReply = pick(
      `Siz <b>${escapeHtml(leagueCode)} Liga — ${myClub}</b> jamoasisiz.\n\n` +
        `Joriy <b>${match.round}-tur</b>dagi raqibingiz: <b>${oppClub}</b> (${oppMention}).${screenshotLine}\n\n` +
        `O'yin aynan shu raqib bilan bo'ldimi? Agar <b>Ha</b> bo'lsa, hisobni yozing (masalan: <code>3-1</code> — birinchi sizning golingiz, yoki <code>${homeClub} 3-1 ${awayClub}</code>).`,
      `You are <b>League ${escapeHtml(leagueCode)} — ${myClub}</b>.\n\n` +
        `Your current <b>Round ${match.round}</b> opponent: <b>${oppClub}</b> (${oppMention}).${screenshotLine}\n\n` +
        `Was your match against this opponent? If <b>Yes</b>, reply with the score (e.g. <code>3-1</code> — your goals first, or <code>${homeClub} 3-1 ${awayClub}</code>).`,
      `Você joga pela <b>Liga ${escapeHtml(leagueCode)} — ${myClub}</b>.\n\n` +
        `Seu adversário na <b>${match.round}ª rodada</b> atual: <b>${oppClub}</b> (${oppMention}).${screenshotLine}\n\n` +
        `A partida foi mesmo contra esse adversário? Se <b>Sim</b>, escreva o placar (exemplo: <code>3-1</code> — primeiro os seus gols, ou <code>${homeClub} 3-1 ${awayClub}</code>).`
    );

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
    ? pick(`\n📸 <i>Skrinshot biriktirilgan</i>\n`, `\n📸 <i>Screenshot attached</i>\n`, `\n📸 <i>Print anexado</i>\n`)
    : '';

  const htmlReply = pick(
    `📋 <b>Tekshirib tasdiqlang (${match.round}-tur):</b>\n\n` +
      `<b>${homeClub}</b>  <b>${homeScore} : ${awayScore}</b>  <b>${awayClub}</b>\n${screenshotTag}\n` +
      `Natijani bazaga kiritaymi?`,
    `📋 <b>Please review and confirm (Round ${match.round}):</b>\n\n` +
      `<b>${homeClub}</b>  <b>${homeScore} : ${awayScore}</b>  <b>${awayClub}</b>\n${screenshotTag}\n` +
      `Submit this result now?`,
    `📋 <b>Confira e confirme (${match.round}ª rodada):</b>\n\n` +
      `<b>${homeClub}</b>  <b>${homeScore} : ${awayScore}</b>  <b>${awayClub}</b>\n${screenshotTag}\n` +
      `Posso registrar este resultado no sistema?`
  );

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
  const isEn = userLang === 'en';
  const pick = (uz, en, pt) => (isPt ? pt : (isEn ? en : uz));

  const mId = parseInt(matchId, 10);
  const hScore = parseInt(homeScore, 10);
  const aScore = parseInt(awayScore, 10);

  if (!Number.isFinite(mId) || !Number.isFinite(hScore) || !Number.isFinite(aScore) || hScore < 0 || aScore < 0 || hScore > 30 || aScore > 30) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      htmlReply: pick("❌ Noto'g'ri hisob yoki uchrashuv raqami.", '❌ Invalid score or match ID.', '❌ Placar ou partida inválidos.')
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
        htmlReply: pick('❌ Uchrashuv topilmadi.', '❌ Match not found.', '❌ Partida não encontrada.')
      };
    }

    const isHome = String(match.home_tg) === tgId && match.home_status === 'active';
    const isAway = String(match.away_tg) === tgId && match.away_status === 'active';
    if (!isHome && !isAway) {
      return {
        ok: false,
        code: 'NOT_PARTICIPANT',
        htmlReply: pick(
          '⛔ Faqat shu uchrashuv ishtirokchilari natija kirita oladi.',
          '⛔ Only the two players in this match can submit the score.',
          '⛔ Apenas os dois jogadores desta partida podem registrar o placar.'
        )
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
        htmlReply: pick(
          `❌ <b>${match.round}-tur hali ochilmagan (yopiq).</b>\n\nYopiq turga natija kiritish mumkin emas! Hozir faqat <b>${curRound}-tur</b> ochiq.`,
          `❌ <b>Round ${match.round} is closed.</b>\n\nYou cannot submit a result for a closed round! Current open round: <b>Round ${curRound}</b>.`,
          `❌ <b>A ${match.round}ª rodada está fechada.</b>\n\nNão é possível registrar resultado em rodada fechada! Rodada aberta atual: <b>${curRound}ª rodada</b>.`
        )
      };
    }

    // Race-condition re-check: Match must still be 'scheduled'
    if (match.status === 'finished' || match.status === 'confirmed') {
      return {
        ok: false,
        code: 'ALREADY_FINISHED',
        htmlReply: pick(
          `✅ <b>${match.round}-tur natijangiz allaqachon kiritilgan va tasdiqlangan</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).`,
          `✅ <b>Round ${match.round} result is already confirmed</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).`,
          `✅ <b>O resultado da ${match.round}ª rodada já foi confirmado</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>).`
        )
      };
    }

    if (match.status === 'submitted') {
      return {
        ok: false,
        code: 'ALREADY_SUBMITTED',
        htmlReply: pick(
          `⏳ <b>${match.round}-tur natijasi</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) allaqachon kiritilgan va raqib tasdig'ini kutyapti.`,
          `⏳ <b>Round ${match.round} result</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) is already submitted and waiting for opponent confirmation.`,
          `⏳ <b>O resultado da ${match.round}ª rodada</b> (<b>${homeClub} ${match.home_score}:${match.away_score} ${awayClub}</b>) já foi enviado e aguarda a confirmação do adversário.`
        )
      };
    }

    if (match.status !== 'scheduled') {
      return {
        ok: false,
        code: 'MATCH_NOT_SCHEDULED',
        htmlReply: pick(
          `❌ Bu uchrashuvga natija kiritib bo'lmaydi (holat: ${escapeHtml(match.status)}).`,
          `❌ This match is no longer open for score entry (status: ${escapeHtml(match.status)}).`,
          `❌ Esta partida não está mais disponível para envio (status: ${escapeHtml(match.status)}).`
        )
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
      htmlReply: pick(
        `✅ <b>${match.round}-tur natijasi</b> (<b>${homeClub} ${hScore}:${aScore} ${awayClub}</b>) kiritildi!\n\nRaqibingiz tasdiqlashi bilan turnir jadvaliga tushadi.`,
        `✅ <b>Round ${match.round} result</b> (<b>${homeClub} ${hScore}:${aScore} ${awayClub}</b>) submitted!\n\nAs soon as your opponent confirms, it will appear on the standings.`,
        `✅ <b>Resultado da ${match.round}ª rodada</b> (<b>${homeClub} ${hScore}:${aScore} ${awayClub}</b>) registrado!\n\nAssim que seu adversário confirmar, o placar entrará automaticamente na tabela.`
      )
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
  AI_PING_COOLDOWN_MS,
  AI_CONTEXT_CACHE_TTL_MS,
  GEMINI_MODEL_CHAIN,
  FAST_SUPPORT_MODEL_CHAIN,
  VALID_VERDICT_TYPES,
  VALID_ACTION_TYPES,
  PES_COMMAND_REGEX,
  NATURAL_HEY_PES_REGEX,
  aiPingMatchCooldowns,
  getCachedSharedContext,
  invalidateAiContextCache,
  parsePesCommand,
  parseGroupAiTrigger,
  tryInstantFastPath,
  getTashkentDateKey,
  getDailyUsage,
  incrementDailyUsage,
  formatDeadlineTashkent,
  buildPlayerContext,
  getPlayoffAnalysisContext,
  detectPlayoffAnalysisIntent,
  detectLanguageFromText,
  translateTextWithGemini,
  isOffTopicOrSpamMessage,
  isAiOffTopicRefusal,
  isGenuineLeagueIssue,
  detectEscalationKeyword,
  detectPingOpponentIntent,
  sanitizeNoVipPrice,
  detectScoreSubmissionIntent,
  extractRequestedRound,
  extractMatchScores,
  evaluateAiMatchSubmission,
  commitAiMatchSubmission,
  parseSupportAiJson,
  cleanLeakedJsonArtifacts,
  formatSafeTelegramHtml,
  askSupportAi,
  executeSupportAiAction,
  clearHistory,
  createSupportTicket,
  attachTicketAdminMessages,
  findTicketByAdminReply,
  markTicketAnswered
};
