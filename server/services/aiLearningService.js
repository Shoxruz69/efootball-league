/**
 * Daily AI Learning & 21:00 Analysis Report Service (Self-Updating AI Knowledge Base)
 *
 * - Runs automatically every day at 21:00 Asia/Tashkent (UTC+5), guaranteed once/day via `ai_daily_reports.date_key`.
 * - Also triggerable manually via Admin Panel (`POST /api/admin/ai-learning/run`) or Admin Boss AI.
 * - Collects today's `community_messages` (channel + group), `support_tickets`, and active `ai_knowledge_base`.
 * - Analyzes the official channel's writing style (Ilyos style profile -> `system_settings.ai_channel_style_profile`).
 * - Prints each learned fact with its `[#ID]` in the 21:00 report and stores delivered admin message IDs
 *   so an Admin can simply Reply (`"12 o'chir"`, `"12, 15 kerakmas"`, `"hammasini o'chir"`) to delete unwanted facts!
 */
const config = require('../config');
const db = require('../db');
const { sendTelegramNotification, escapeHtml } = require('./botNotifier');
const { scheduleNeonSync } = require('./neonSync');
const { GEMINI_MODEL_CHAIN, callGeminiGenerateContent } = require('./geminiClient');

const VALID_CATEGORIES = new Set(['announcement', 'rule', 'faq', 'issue', 'general']);
const VALID_SOURCES = new Set(['channel', 'group', 'support']);
const DAILY_REPORT_HOUR_TASHKENT = 21; // 21:00 Asia/Tashkent

function safeInvalidateSupportCache() {
  try {
    const { invalidateAiContextCache } = require('./supportAiService');
    if (typeof invalidateAiContextCache === 'function') invalidateAiContextCache();
  } catch (e) {}
}

let learningSchedulerTimer = null;
let learningInFlight = false;

function getTashkentNow(now = new Date()) {
  const shifted = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    dateKey: `${y}-${m}-${d}`,
    timeLabel: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    hour,
    minute
  };
}

function containsVipPriceLeak(text = '') {
  const s = String(text || '');
  return /\bvip\b/i.test(s) && /(10[\s\u00A0]?000|20[\s\u00A0]?000|29[\s\u00A0]?000|49[\s\u00A0]?000)\s*(so['’`]?m|uzs)?/i.test(s);
}

function stripVipPriceFromText(text = '') {
  return String(text || '')
    .replace(/(10[\s\u00A0]?000|20[\s\u00A0]?000|29[\s\u00A0]?000|49[\s\u00A0]?000)\s*(so['’`]?m|uzs)/gi, '(admin orqali)')
    .trim();
}

function listActiveKnowledge(limit = 60, dbRef = null) {
  const database = dbRef || db;
  try {
    return database.prepare(`
      SELECT id, category, fact_text, source, is_active, created_at, updated_at
      FROM ai_knowledge_base
      WHERE is_active = 1
      ORDER BY id DESC
      LIMIT ?
    `).all(Math.max(1, Math.min(200, Number(limit) || 60)));
  } catch (e) {
    return [];
  }
}

function addKnowledgeFact({ category = 'general', factText = '', source = 'channel', dbRef = null, skipSync = false }) {
  const database = dbRef || db;
  const rawFact = String(factText || '').trim();
  if (containsVipPriceLeak(rawFact)) return null;
  const cleanFact = stripVipPriceFromText(rawFact).slice(0, 500);
  if (cleanFact.length < 6) return null;

  const cat = VALID_CATEGORIES.has(String(category).toLowerCase()) ? String(category).toLowerCase() : 'general';
  const src = VALID_SOURCES.has(String(source).toLowerCase()) ? String(source).toLowerCase() : 'channel';

  // Deduplicate against active facts (case-insensitive)
  const existing = database.prepare('SELECT id, fact_text FROM ai_knowledge_base WHERE is_active = 1').all();
  const normNew = cleanFact.toLowerCase().replace(/\s+/g, ' ');
  if (existing.some(e => String(e.fact_text || '').toLowerCase().replace(/\s+/g, ' ') === normNew)) {
    return null;
  }

  const info = database.prepare(`
    INSERT INTO ai_knowledge_base (category, fact_text, source, is_active, created_at, updated_at)
    VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).run(cat, cleanFact, src);

  if (!skipSync) scheduleNeonSync('ai_knowledge_add');
  safeInvalidateSupportCache();
  return database.prepare('SELECT * FROM ai_knowledge_base WHERE id = ?').get(info.lastInsertRowid);
}

function deactivateKnowledgeFact(factId, { dbRef = null, skipSync = false } = {}) {
  const database = dbRef || db;
  const id = parseInt(factId, 10);
  if (!Number.isFinite(id) || id <= 0) return false;
  const info = database.prepare(`
    UPDATE ai_knowledge_base
    SET is_active = 0, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND is_active = 1
  `).run(id);
  if (info.changes > 0 && !skipSync) {
    scheduleNeonSync('ai_knowledge_delete');
  }
  if (info.changes > 0) safeInvalidateSupportCache();
  return info.changes > 0;
}

/**
 * Analyze official channel posts to extract Ilyos's writing style fingerprint
 * (tone, brevity, emoji habits, Uzbek phrasing, CTA, @efootballleagueuz sign-off).
 * Stores result in `system_settings` (`ai_channel_style_profile`) & syncs to Neon.
 */
async function analyzeChannelWritingStyle({ dbRef = null, skipSync = false, skipGemini = false, fetchImpl = null, sleepImpl = null } = {}) {
  const database = dbRef || db;
  let posts = [];
  try {
    posts = database.prepare(`
      SELECT id, chat_title, sender_name, text, date_key
      FROM community_messages
      WHERE chat_type = 'channel'
      ORDER BY id DESC
      LIMIT 40
    `).all();
  } catch (e) {
    posts = [];
  }

  if (posts.length === 0) {
    return { updated: false, postsAnalyzed: 0, profile: db.getChannelStyleProfile(database) };
  }

  // Deterministic heuristic style profile (fast fallback when Gemini is offline or <3 posts)
  const sampleTexts = posts.map(p => stripVipPriceFromText(String(p.text || '').trim())).filter(Boolean);
  const avgLen = Math.round(sampleTexts.reduce((a, t) => a + t.length, 0) / Math.max(1, sampleTexts.length));
  const usesEmoji = sampleTexts.some(t => /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(t));
  const usesChannelTag = sampleTexts.some(t => /@efootballleagueuz/i.test(t));
  const avgLines = Math.max(2, Math.round(sampleTexts.reduce((a, t) => a + t.split(/\r?\n/).filter(Boolean).length, 0) / Math.max(1, sampleTexts.length)));

  let profileText =
    `Ilyos kanal uslubi (${posts.length} ta post tahlili): ` +
    `o'rtacha ~${avgLen} belgi va ${avgLines} qator; ` +
    `${usesEmoji ? 'qisqa aksent emojilar (🔥, ⚽, 🏆, ⏰)' : 'minimal emojilar'}; ` +
    `ortiqcha cho'zmasdan to'g'ridan-to'g'ri, jonli o'zbekcha sport uslubi` +
    `${usesChannelTag ? '; oxirida @efootballleagueuz imzosi' : ''}.`;

  if (config.geminiApiKey && !skipGemini && sampleTexts.length >= 2) {
    try {
      const payload = {
        contents: [{
          role: 'user',
          parts: [{
            text: [
              `Quyida EFOOTBALL SUPERLIGA rasmiy kanali egasi (Ilyos) yozgan oxirgi ${sampleTexts.length} ta kanal posti berilgan.`,
              `Uning yozish uslubini 4-6 ta qisqa punktda tahlil qilib ber (ohang, gap uzunligi, emoji ishlatishi, o'zbekcha iboralari, murojaat usuli, oxirgi imzo).`,
              `Maksimal 600 belgi. VIP narxlarini UMUMAN yozma!`,
              ``,
              sampleTexts.slice(0, 20).map((t, i) => `Post ${i + 1}:\n${t.slice(0, 420)}`).join('\n---\n')
            ].join('\n')
          }]
        }],
        generationConfig: {
          temperature: 0.25,
          maxOutputTokens: 512
        }
      };
      const res = await callGeminiGenerateContent(payload, {
        models: ['gemini-2.5-flash', 'gemini-flash-lite-latest', ...GEMINI_MODEL_CHAIN],
        thinkingBudget: 0,
        timeoutMs: 12000,
        recoveryRetries: 0,
        tag: 'ChannelStyle',
        fetchImpl: fetchImpl || undefined,
        sleepImpl: sleepImpl || undefined
      });
      const clean = stripVipPriceFromText(String(res.text || '').trim().replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/i, ''));
      if (clean.length >= 30 && !containsVipPriceLeak(clean)) {
        profileText = clean.slice(0, 900);
      }
    } catch (err) {
      console.warn('⚠️ [ChannelStyle] Gemini tahlili ishlamadi (heuristik profil saqlanadi):', err.message);
    }
  }

  const saved = db.saveChannelStyleProfile(profileText, database);
  if (!skipSync) scheduleNeonSync('channel_style_profile');
  safeInvalidateSupportCache();
  return { updated: true, postsAnalyzed: posts.length, profile: saved };
}

/**
 * Handle an Admin Reply directly to a 21:00 Daily AI Learning Report message in Telegram DM.
 * Allows deleting unwanted learned knowledge facts naturally (e.g. "12 o'chir", "12, 15 kerakmas",
 * "2-sini o'chir", "hammasini o'chir", or keyword matching).
 */
function handleLearningReportAdminReply(adminReplyText, repliedMsgText = '', { adminChatId = '', repliedMsgId = null, dbRef = null, skipSync = false } = {}) {
  const database = dbRef || db;
  const replyStr = String(adminReplyText || '').trim();
  const origStr = String(repliedMsgText || '').trim();
  if (!replyStr) return { matchedReport: false };

  // 1. Identify whether the replied message is a Daily AI Learning Report
  let reportRow = null;
  const msgIdNum = Number(repliedMsgId);
  if (Number.isFinite(msgIdNum) && msgIdNum > 0) {
    try {
      const recent = database.prepare('SELECT * FROM ai_daily_reports ORDER BY created_at DESC LIMIT 14').all();
      for (const r of recent) {
        try {
          const refs = JSON.parse(r.admin_msg_ids_json || '[]');
          if (Array.isArray(refs) && refs.some(ref => Number(ref.messageId) === msgIdNum && (!adminChatId || String(ref.chatId) === String(adminChatId)))) {
            reportRow = r;
            break;
          }
        } catch (e) {}
      }
    } catch (e) {}
  }

  const looksLikeReportText = /Kunlik\s+AI\s+Bilim\s+va\s+Tahlil\s+Hisoboti/i.test(origStr) || /\[#\d+\]/.test(origStr);
  if (!reportRow && !looksLikeReportText) {
    return { matchedReport: false };
  }

  // Only trigger deletion when admin expresses removal/rejection OR replies with pure IDs (e.g. "#12", "12, 15")
  const hasDeleteIntent = /\b(o['’`]?chir|olib\s*tashla|kerakmas|kerak\s*emas|xato|noto['’`]?g['’`]?ri|yoqmadi|delete|remove|drop|bekor|hammasini|barchasini)\b/i.test(replyStr)
    || /^(?:#?\d+[\s,;va]+)*#?\d+$/i.test(replyStr);
  if (!hasDeleteIntent) {
    return { matchedReport: false };
  }

  // Collect fact IDs referenced in this report (from learned_json AND from `[#id]` tags in replied text)
  const reportFactIds = [];
  if (reportRow && reportRow.learned_json) {
    try {
      const learned = JSON.parse(reportRow.learned_json);
      if (Array.isArray(learned)) {
        for (const item of learned) {
          const fid = parseInt(item?.id, 10);
          if (Number.isFinite(fid) && fid > 0 && !reportFactIds.includes(fid)) reportFactIds.push(fid);
        }
      }
    } catch (e) {}
  }
  const tagRe = /\[#(\d+)\]/g;
  let tm;
  while ((tm = tagRe.exec(origStr)) !== null) {
    const fid = parseInt(tm[1], 10);
    if (Number.isFinite(fid) && fid > 0 && !reportFactIds.includes(fid)) reportFactIds.push(fid);
  }

  const idsToDelete = new Set();

  // Mode A: Delete ALL facts from this report ("hammasini o'chir" / "barchasini o'chir")
  if (/\b(hammasini|barchasini|hammasi|barchasi|all)\b/i.test(replyStr)) {
    reportFactIds.forEach(id => idsToDelete.add(id));
  } else {
    // Mode B: Explicit numbers or ordinals ("12, 15 o'chir", "#12 kerakmas", "1-sini o'chir")
    const numMatches = replyStr.match(/\d+/g) || [];
    for (const rawNum of numMatches) {
      const n = parseInt(rawNum, 10);
      if (!Number.isFinite(n) || n <= 0) continue;
      // Direct DB fact ID match if active or present in report
      const directRow = database.prepare('SELECT id FROM ai_knowledge_base WHERE id = ? AND is_active = 1').get(n);
      if (directRow && (reportFactIds.length === 0 || reportFactIds.includes(n))) {
        idsToDelete.add(n);
      } else if (n >= 1 && n <= reportFactIds.length) {
        // 1-based ordinal fallback ("1-sini va 2-sini o'chir")
        idsToDelete.add(reportFactIds[n - 1]);
      } else if (directRow) {
        idsToDelete.add(n);
      }
    }

    // Mode C: Keyword overlap fallback ("falonchi haqidagi gapni o'chir")
    if (idsToDelete.size === 0 && reportFactIds.length > 0) {
      const stopWords = new Set(['ochir', 'olib', 'tashla', 'kerakmas', 'kerak', 'emas', 'xato', 'notogri', 'yoqmadi', 'buni', 'shuni', 'haqidagi', 'gapni', 'bilimni', 'faktni', 'delete', 'remove']);
      const queryWords = replyStr
        .toLowerCase()
        .replace(/['’`‘ʼ]/g, '')
        .split(/[^a-z0-9\u0400-\u04FF]+/i)
        .filter(w => w.length >= 4 && !stopWords.has(w));

      if (queryWords.length > 0) {
        for (const fid of reportFactIds) {
          const row = database.prepare('SELECT id, fact_text FROM ai_knowledge_base WHERE id = ? AND is_active = 1').get(fid);
          if (!row) continue;
          const fLow = String(row.fact_text || '').toLowerCase().replace(/['’`‘ʼ]/g, '');
          if (queryWords.some(qw => fLow.includes(qw))) {
            idsToDelete.add(row.id);
          }
        }
      }
    }
  }

  const deletedFacts = [];
  for (const fid of idsToDelete) {
    const row = database.prepare('SELECT id, fact_text FROM ai_knowledge_base WHERE id = ? AND is_active = 1').get(fid);
    if (!row) continue;
    const ok = deactivateKnowledgeFact(fid, { dbRef: database, skipSync: true });
    if (ok) deletedFacts.push(row);
  }

  if (deletedFacts.length > 0) {
    if (!skipSync) scheduleNeonSync('ai_knowledge_reply_delete');
    safeInvalidateSupportCache();
    const listHtml = deletedFacts.map(f => `• <b>[#${f.id}]</b> ${escapeHtml(f.fact_text)}`).join('\n');
    return {
      matchedReport: true,
      deletedCount: deletedFacts.length,
      deletedFacts,
      htmlReply:
        `🗑 <b>${deletedFacts.length} ta bilim AI bazasidan o'chirildi!</b>\n\n` +
        `${listHtml}\n\n` +
        `<i>Kesh yangilandi — bot endi bu ma'lumotlardan foydalanmaydi.</i>`
    };
  }

  return {
    matchedReport: true,
    deletedCount: 0,
    deletedFacts: [],
    htmlReply:
      `ℹ️ O'chiriladigan faol bilim raqami topilmadi.\n` +
      `Namuna: hisobotdagi qavs ichidagi raqamni yozing — masalan <code>12 o'chir</code> yoki <code>hammasini o'chir</code>.`
  };
}

function getLearningOverview(dbRef = null) {
  const database = dbRef || db;
  const tk = getTashkentNow();
  const facts = listActiveKnowledge(100, database);

  let chCount = 0;
  let grCount = 0;
  let supCount = 0;
  let recentReports = [];

  try {
    chCount = database.prepare("SELECT COUNT(*) as c FROM community_messages WHERE date_key = ? AND chat_type = 'channel'").get(tk.dateKey).c;
    grCount = database.prepare("SELECT COUNT(*) as c FROM community_messages WHERE date_key = ? AND chat_type = 'group'").get(tk.dateKey).c;
    supCount = database.prepare("SELECT COUNT(*) as c FROM support_tickets WHERE created_at >= datetime('now', '-24 hours')").get().c;
    recentReports = database.prepare(`
      SELECT date_key, messages_count, learned_json, issues_json, created_at
      FROM ai_daily_reports
      ORDER BY date_key DESC
      LIMIT 7
    `).all();
  } catch (e) {}

  return {
    dateKey: tk.dateKey,
    todayCounts: { channel: chCount, group: grCount, support: supCount },
    totalActiveFacts: facts.length,
    facts,
    recentReports
  };
}

/**
 * Call Gemini (`gemini-helium` -> `gemini-4-hydrogen` -> `gemini-2.5-flash` -> `gemini-3.5-flash-lite`)
 * to analyze today's community messages, support tickets, and existing knowledge base.
 */
async function analyzeDailyCommunityWithGemini({ dateKey, channelMsgs, groupMsgs, supportTickets, existingFacts }) {
  if (!config.geminiApiKey) return null;

  const payloadContext = {
    date: dateKey,
    existing_active_knowledge: existingFacts.map(f => ({
      id: f.id,
      category: f.category,
      fact_text: f.fact_text,
      source: f.source
    })),
    channel_posts_today: channelMsgs.slice(0, 80).map(m => ({
      chat: m.chat_title || m.chat_id,
      text: String(m.text || '').slice(0, 500)
    })),
    group_messages_today: groupMsgs.slice(0, 140).map(m => ({
      chat: m.chat_title || m.chat_id,
      sender: m.sender_name || '',
      text: String(m.text || '').slice(0, 350)
    })),
    support_tickets_today: supportTickets.slice(0, 40).map(t => ({
      club: t.club_name || t.player_name,
      league: t.league_code || '',
      message: String(t.user_message || '').slice(0, 300),
      summary: String(t.ai_summary || '').slice(0, 200),
      status: t.status
    }))
  };

  const prompt = [
    `Sen EFOOTBALL SUPERLIGA rasmiy turnirining AI bilim menejeri va tahlilchisisan.`,
    `Bugungi (${dateKey}) kanal postlari, guruh yozishmalari, support murojaatlari va hozirgi faol bilim bazasini tahlil qil.`,
    ``,
    `QAT'IY QOIDALAR:`,
    `1. Guruhdagi hazil, salom-alik, stiker, so'kinish yoki behuda gaplarni UMUMAN bilim bazasiga qo'shma!`,
    `2. FAQAT turnirga foydali, aniq va ishonchli faktlarni new_facts ga ol: rasmiy kanal e'lonlari, yangi/o'zgargan qoidalar, vaqt/dedlayn o'zgarishlari, yangi funksiyalar, ko'p so'ralgan savollarga aniq javoblar.`,
    `3. VIP NARXLARINI (10 000 so'm, 20 000 so'm va h.k.) HECH QACHON new_facts ga yozma!`,
    `4. Hozirgi existing_active_knowledge da allaqachon bor bo'lgan ma'lumotni takrorlama!`,
    `5. Agar bugungi e'lon yoki qoida oldingi existing_active_knowledge dagi biror faktni eskirgan qilib qo'ysa, o'sha eski faktning id sini outdated_fact_ids ga qo'sh.`,
    `6. problems_to_solve ga bugun o'yinchilar guruhda yoki supportda shikoyat qilgan real muammolar, buglar, nizolar yoki tushunmovchiliklarni qisqa o'zbekcha jumlalarda yoz (yo'q bo'lsa bo'sh massiv []).`,
    `7. insights_and_tips ga adminlarga foydali kuzatuv va amaliy takliflarni qisqa o'zbekcha jumlalarda yoz (maksimal 4 ta).`,
    `8. Barcha matnlar toza, lo'nda o'zbek tilida (lotin alifbosida) bo'lsin.`,
    ``,
    `KIRUVCHI MA'LUMOTLAR (JSON):`,
    JSON.stringify(payloadContext)
  ].join('\n');

  const basePayload = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.25,
      maxOutputTokens: 8192,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          new_facts: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                category: { type: 'STRING' },
                fact_text: { type: 'STRING' },
                source: { type: 'STRING' }
              },
              required: ['category', 'fact_text', 'source']
            }
          },
          outdated_fact_ids: {
            type: 'ARRAY',
            items: { type: 'INTEGER' }
          },
          problems_to_solve: {
            type: 'ARRAY',
            items: { type: 'STRING' }
          },
          insights_and_tips: {
            type: 'ARRAY',
            items: { type: 'STRING' }
          }
        },
        required: ['new_facts', 'outdated_fact_ids', 'problems_to_solve', 'insights_and_tips']
      }
    }
  };

  try {
    const res = await callGeminiGenerateContent(basePayload, {
      thinkingBudget: 1024,
      timeoutMs: 22000,
      recoveryRetries: 1,
      retryDelayMs: 900,
      tag: 'AILearning',
      validateResponse: (raw, modelName) => {
        let parsed = null;
        const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        try {
          parsed = JSON.parse(cleaned);
        } catch (e) {
          const m = cleaned.match(/\{[\s\S]*\}/);
          if (m) parsed = JSON.parse(m[0]);
        }
        if (!parsed || typeof parsed !== 'object') {
          throw new Error(`${modelName} returned invalid JSON`);
        }
        return {
          modelUsed: modelName,
          new_facts: Array.isArray(parsed.new_facts) ? parsed.new_facts : [],
          outdated_fact_ids: Array.isArray(parsed.outdated_fact_ids) ? parsed.outdated_fact_ids : [],
          problems_to_solve: Array.isArray(parsed.problems_to_solve) ? parsed.problems_to_solve : [],
          insights_and_tips: Array.isArray(parsed.insights_and_tips) ? parsed.insights_and_tips : []
        };
      }
    });
    return res.parsed;
  } catch (err) {
    console.error('⚠️ [AILearning] All Gemini models failed:', err.message);
    if (typeof db.logSystemError === 'function') {
      db.logSystemError('backend', 'aiLearningService:gemini', err.message, err.stack || '');
    }
    return null;
  }
}

/**
 * Deterministic fallback when Gemini is unavailable/offline (used in offline tests or outages).
 */
function buildFallbackLearningExtraction({ channelMsgs, supportTickets }) {
  const newFacts = [];
  for (const ch of channelMsgs.slice(0, 3)) {
    const clean = stripVipPriceFromText(String(ch.text || '').replace(/\s+/g, ' ').trim());
    if (clean.length >= 12 && !containsVipPriceLeak(clean)) {
      newFacts.push({
        category: 'announcement',
        fact_text: clean.slice(0, 220),
        source: 'channel'
      });
    }
  }
  const problems = supportTickets.slice(0, 5).map(t => {
    const label = t.club_name || t.player_name || 'O\'yinchi';
    return `${label}: ${String(t.ai_summary || t.user_message || '').slice(0, 140)}`;
  });
  return {
    modelUsed: 'fallback',
    new_facts: newFacts,
    outdated_fact_ids: [],
    problems_to_solve: problems,
    insights_and_tips: []
  };
}

function buildAdminHtmlReport({ label, chCount, grCount, supCount, addedFacts, deactivatedCount, problems, insights, totalFacts, styleUpdated = false }) {
  const isEmptyDay = chCount === 0 && grCount === 0 && supCount === 0;
  if (isEmptyDay) {
    return (
      `🧠 <b>Kunlik AI Bilim va Tahlil Hisoboti (${escapeHtml(label)})</b>\n\n` +
      `Bugun yangi kanal/guruh xabarlari tushmadi, bilim bazasi dolzarb (<b>${totalFacts} ta fakt</b>).`
    );
  }

  const parts = [
    `🧠 <b>Kunlik AI Bilim va Tahlil Hisoboti (${escapeHtml(label)})</b>`,
    `📊 O'rganildi: Kanal (<b>${chCount}</b>) • Guruh (<b>${grCount}</b>) • Support (<b>${supCount}</b>)${styleUpdated ? ' • ✍️ Kanal uslubi yangilandi' : ''}`
  ];

  // Learned facts section (every fact displays its [#ID] for instant Admin Reply deletion!)
  const learnedTitle = `📚 <b>Bugun nimalarni o'rgandim (+${addedFacts.length} ta yangi bilim${deactivatedCount > 0 ? `, ${deactivatedCount} ta eskirgani yangilandi` : ''}):</b>`;
  if (addedFacts.length > 0) {
    const lines = addedFacts.slice(0, 12).map(f => `• <b>[#${f.id}]</b> ${escapeHtml(f.fact_text)}`).join('\n');
    parts.push(`${learnedTitle}\n${lines}`);
  } else {
    parts.push(`${learnedTitle}\n• Yangi muhim turnir fakti aniqlanmadi (bilim bazasi dolzarb: <b>${totalFacts} ta fakt</b>).`);
  }

  // Problems section
  const probTitle = `⚠️ <b>Hal qilish kerak bo'lgan muammolar:</b>`;
  if (problems.length > 0) {
    const lines = problems.slice(0, 8).map(p => `• ${escapeHtml(p)}`).join('\n');
    parts.push(`${probTitle}\n${lines}`);
  } else {
    parts.push(`${probTitle}\n• Bugun jiddiy shikoyat yoki texnik muammo qayd etilmadi.`);
  }

  // Insights & tips section
  const tipsTitle = `💡 <b>Yana nimalarni bildim va takliflar:</b>`;
  if (insights.length > 0) {
    const lines = insights.slice(0, 6).map(i => `• ${escapeHtml(i)}`).join('\n');
    parts.push(`${tipsTitle}\n${lines}`);
  } else {
    parts.push(`${tipsTitle}\n• Jami faol bilim bazasi: <b>${totalFacts} ta fakt</b> — barcha o'yinchilarga AI orqali qo'llaniladi.`);
  }

  if (addedFacts.length > 0) {
    parts.push(`↩️ <i>Yoqmagan bilimni o'chirish uchun shu xabarga <b>Reply</b> qilib raqamini yozing (masalan: <code>${addedFacts[0].id} o'chir</code> yoki <code>hammasini o'chir</code>).</i>`);
  }

  return parts.join('\n\n').slice(0, 3950);
}

/**
 * Run Daily AI Learning & Analysis Report.
 * Collects today's community messages + support tickets + active knowledge base,
 * updates `ai_knowledge_base`, stores `ai_daily_reports`, syncs Neon, and notifies all admins.
 */
async function runDailyAiLearning({
  trigger = 'manual',
  dateKey = null,
  notifyAdmins = true,
  dbRef = null,
  skipSync = false,
  mockAiResult = null
} = {}) {
  if (learningInFlight && !dbRef) {
    return { success: false, busy: true, message: 'AI bilim yangilash allaqachon bajarilmoqda.' };
  }
  if (!dbRef) learningInFlight = true;

  try {
    const database = dbRef || db;
    const tk = getTashkentNow();
    const targetDate = dateKey || tk.dateKey;
    const label = trigger === 'scheduled' ? '21:00' : `Qo'lda • ${tk.timeLabel}`;

    // Prune messages older than 14 days
    if (!dbRef && typeof db.pruneOldCommunityMessages === 'function') {
      db.pruneOldCommunityMessages(14);
    }

    const communityRows = database.prepare(`
      SELECT id, chat_id, chat_type, chat_title, sender_name, text, created_at
      FROM community_messages
      WHERE date_key = ?
      ORDER BY id ASC
      LIMIT 400
    `).all(targetDate);

    const channelMsgs = communityRows.filter(r => r.chat_type === 'channel');
    const groupMsgs = communityRows.filter(r => r.chat_type === 'group');

    let supportTickets = [];
    try {
      supportTickets = database.prepare(`
        SELECT id, player_name, club_name, league_code, user_message, ai_summary, status, created_at
        FROM support_tickets
        WHERE created_at >= datetime('now', '-24 hours')
        ORDER BY id DESC
        LIMIT 50
      `).all();
    } catch (e) {}

    const chCount = channelMsgs.length;
    const grCount = groupMsgs.length;
    const supCount = supportTickets.length;
    const totalMessages = chCount + grCount + supCount;

    const existingFacts = listActiveKnowledge(100, database);
    const activeIdsSet = new Set(existingFacts.map(f => Number(f.id)));

    let aiResult = null;
    if (totalMessages > 0) {
      if (mockAiResult) {
        aiResult = mockAiResult;
      } else {
        aiResult = (await analyzeDailyCommunityWithGemini({
          dateKey: targetDate,
          channelMsgs,
          groupMsgs,
          supportTickets,
          existingFacts
        })) || buildFallbackLearningExtraction({ channelMsgs, supportTickets });
      }
    }

    const addedFacts = [];
    let deactivatedCount = 0;
    const problems = [];
    const insights = [];

    const tx = database.transaction(() => {
      if (aiResult) {
        // 1. Deactivate outdated facts
        const outdatedIds = Array.isArray(aiResult.outdated_fact_ids) ? aiResult.outdated_fact_ids : [];
        for (const rawId of outdatedIds) {
          const idNum = parseInt(rawId, 10);
          if (Number.isFinite(idNum) && activeIdsSet.has(idNum)) {
            const changed = deactivateKnowledgeFact(idNum, { dbRef: database, skipSync: true });
            if (changed) deactivatedCount += 1;
          }
        }

        // 2. Insert new verified facts (strictly no VIP prices, no duplicates)
        const rawFacts = Array.isArray(aiResult.new_facts) ? aiResult.new_facts : [];
        for (const item of rawFacts.slice(0, 15)) {
          if (!item || typeof item.fact_text !== 'string') continue;
          const inserted = addKnowledgeFact({
            category: item.category || 'general',
            factText: item.fact_text,
            source: item.source || 'channel',
            dbRef: database,
            skipSync: true
          });
          if (inserted) addedFacts.push(inserted);
        }

        // 3. Collect clean problems & insights
        for (const p of (Array.isArray(aiResult.problems_to_solve) ? aiResult.problems_to_solve : []).slice(0, 10)) {
          const clean = stripVipPriceFromText(String(p || '').trim());
          if (clean.length >= 4) problems.push(clean);
        }
        for (const tip of (Array.isArray(aiResult.insights_and_tips) ? aiResult.insights_and_tips : []).slice(0, 8)) {
          const clean = stripVipPriceFromText(String(tip || '').trim());
          if (clean.length >= 4) insights.push(clean);
        }
      }
    });
    tx();

    // Auto-refresh Ilyos Channel Writing Style whenever channel posts exist
    let styleUpdated = false;
    if (chCount > 0 && !mockAiResult) {
      try {
        const stRes = await analyzeChannelWritingStyle({ dbRef: database, skipSync: true });
        styleUpdated = Boolean(stRes?.updated);
      } catch (e) {}
    }

    const totalFacts = listActiveKnowledge(200, database).length;
    const reportHtml = buildAdminHtmlReport({
      label,
      chCount,
      grCount,
      supCount,
      addedFacts,
      deactivatedCount,
      problems,
      insights,
      totalFacts,
      styleUpdated
    });

    // Save daily report in ai_daily_reports (idempotent per date_key)
    database.prepare(`
      INSERT INTO ai_daily_reports (date_key, messages_count, learned_json, issues_json, report_text, created_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(date_key) DO UPDATE SET
        messages_count = excluded.messages_count,
        learned_json = excluded.learned_json,
        issues_json = excluded.issues_json,
        report_text = excluded.report_text,
        created_at = CURRENT_TIMESTAMP
    `).run(
      targetDate,
      totalMessages,
      JSON.stringify(addedFacts.map(f => ({ id: f.id, category: f.category, fact_text: f.fact_text, source: f.source }))),
      JSON.stringify({ problems, insights }),
      reportHtml
    );

    let delivered = 0;
    const adminMsgRefs = [];
    if (notifyAdmins && Array.isArray(config.adminId) && config.adminId.length > 0) {
      for (const adminId of config.adminId) {
        if (!adminId) continue;
        try {
          const sentRes = await sendTelegramNotification(adminId, reportHtml);
          if (sentRes?.sent || sentRes?.simulated) {
            delivered += 1;
            if (sentRes.messageId) {
              adminMsgRefs.push({ chatId: String(sentRes.chatId || adminId), messageId: Number(sentRes.messageId) });
            }
          }
        } catch (err) {
          console.warn(`⚠️ [AILearning] Admin ${adminId} ga hisobot yuborilmadi:`, err.message);
        }
      }
    }

    if (adminMsgRefs.length > 0) {
      try {
        database.prepare('UPDATE ai_daily_reports SET admin_msg_ids_json = ? WHERE date_key = ?')
          .run(JSON.stringify(adminMsgRefs), targetDate);
      } catch (e) {}
    }

    if (!skipSync) {
      scheduleNeonSync('ai_daily_learning');
    }
    safeInvalidateSupportCache();

    return {
      success: true,
      dateKey: targetDate,
      modelUsed: aiResult?.modelUsed || null,
      chCount,
      grCount,
      supCount,
      messagesCount: totalMessages,
      addedCount: addedFacts.length,
      deactivatedCount,
      totalFacts,
      addedFacts,
      problems,
      insights,
      styleUpdated,
      reportHtml,
      deliveredToAdmins: delivered,
      message: totalMessages === 0
        ? `Bugun yangi kanal/guruh xabarlari yo'q — bilim bazasi dolzarb (${totalFacts} ta fakt). Hisobot Telegramga yuborildi.`
        : `AI bilim bazasi yangilandi (+${addedFacts.length} ta yangi, ${deactivatedCount} ta yangilandi) — hisobot Telegramga yuborildi.`
    };
  } finally {
    if (!dbRef) learningInFlight = false;
  }
}

/**
 * Automatic daily 21:00 Asia/Tashkent check (strictly once per date_key via ai_daily_reports).
 */
async function checkScheduledAiLearning() {
  try {
    const tk = getTashkentNow();
    if (tk.hour !== DAILY_REPORT_HOUR_TASHKENT || tk.minute < 0 || tk.minute >= 15) return;

    const alreadyRan = db.prepare('SELECT date_key FROM ai_daily_reports WHERE date_key = ?').get(tk.dateKey);
    if (alreadyRan) return;

    console.log(`🧠 [AILearning] 21:00 Toshkent vaqti — kunlik AI bilim o'rganish va tahlil boshlandi (${tk.dateKey})...`);
    await runDailyAiLearning({ trigger: 'scheduled', dateKey: tk.dateKey, notifyAdmins: true });
  } catch (err) {
    console.error('⚠️ [AILearning] Scheduler error:', err.message);
  }
}

function startAiLearningScheduler() {
  if (learningSchedulerTimer) return learningSchedulerTimer;
  learningSchedulerTimer = setInterval(() => {
    checkScheduledAiLearning().catch(() => {});
  }, 60 * 1000);
  if (typeof learningSchedulerTimer.unref === 'function') {
    learningSchedulerTimer.unref();
  }
  console.log('🧠 [AILearning] Har kuni soat 21:00 da (Toshkent vaqti) avtomatik AI o\'rganish va hisobot yoqildi.');
  return learningSchedulerTimer;
}

module.exports = {
  GEMINI_MODEL_CHAIN,
  DAILY_REPORT_HOUR_TASHKENT,
  getTashkentNow,
  listActiveKnowledge,
  addKnowledgeFact,
  deactivateKnowledgeFact,
  analyzeChannelWritingStyle,
  handleLearningReportAdminReply,
  getLearningOverview,
  runDailyAiLearning,
  checkScheduledAiLearning,
  startAiLearningScheduler
};
