/**
 * Daily AI Learning & 22:00 Analysis Report Service (Self-Updating AI Knowledge Base)
 *
 * - Runs automatically every day at 22:00 Asia/Tashkent (UTC+5), guaranteed once/day via `ai_daily_reports.date_key`.
 * - Also triggerable manually via Admin Panel (`POST /api/admin/ai-learning/run`).
 * - Collects today's `community_messages` (channel + group), `support_tickets`, and active `ai_knowledge_base`.
 * - Calls `gemini-helium` (fallback: `gemini-4-hydrogen` -> `gemini-2.5-flash` -> `gemini-3.5-flash-lite`)
 *   with strict JSON `responseSchema` to extract:
 *     • `new_facts` (ignoring jokes/chatter and strictly filtering out VIP monetary prices!)
 *     • `outdated_fact_ids` (deactivated via `is_active = 0`)
 *     • `problems_to_solve`
 *     • `insights_and_tips`
 * - Persists updates to SQLite, triggers `scheduleNeonSync('ai_daily_learning')`, and delivers a clean
 *   Telegram HTML report to all `config.adminId` (ZERO raw JSON).
 */
const config = require('../config');
const db = require('../db');
const { sendTelegramNotification, escapeHtml } = require('./botNotifier');
const { scheduleNeonSync } = require('./neonSync');

const GEMINI_MODEL_CHAIN = ['gemini-helium', 'gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'];
const VALID_CATEGORIES = new Set(['announcement', 'rule', 'faq', 'issue', 'general']);
const VALID_SOURCES = new Set(['channel', 'group', 'support']);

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
  return info.changes > 0;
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

  let lastErr = null;
  for (const modelName of GEMINI_MODEL_CHAIN) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 22000);
    try {
      const modelPayload = {
        ...basePayload,
        generationConfig: {
          ...basePayload.generationConfig,
          ...(modelName !== 'gemini-2.5-flash' ? { thinkingConfig: { thinkingBudget: 1024 } } : {})
        }
      };
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(modelPayload)
      });

      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`${modelName} HTTP ${res.status}: ${txt.slice(0, 180)}`);
      }

      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const textPart = parts.find(p => p && typeof p.text === 'string' && !p.thought) || parts.find(p => p && typeof p.text === 'string');
      const raw = textPart?.text || '';
      if (!raw) throw new Error(`${modelName} returned empty text`);

      let parsed = null;
      const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      try {
        parsed = JSON.parse(cleaned);
      } catch (e) {
        const m = cleaned.match(/\{[\s\S]*\}/);
        if (m) parsed = JSON.parse(m[0]);
      }

      if (parsed && typeof parsed === 'object') {
        return {
          modelUsed: modelName,
          new_facts: Array.isArray(parsed.new_facts) ? parsed.new_facts : [],
          outdated_fact_ids: Array.isArray(parsed.outdated_fact_ids) ? parsed.outdated_fact_ids : [],
          problems_to_solve: Array.isArray(parsed.problems_to_solve) ? parsed.problems_to_solve : [],
          insights_and_tips: Array.isArray(parsed.insights_and_tips) ? parsed.insights_and_tips : []
        };
      }
      throw new Error(`${modelName} returned invalid JSON`);
    } catch (err) {
      lastErr = err;
      console.warn(`⚠️ [AILearning] Model ${modelName} failed, trying fallback:`, err.message);
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastErr) {
    console.error('⚠️ [AILearning] All Gemini models failed:', lastErr.message);
    if (typeof db.logSystemError === 'function') {
      db.logSystemError('backend', 'aiLearningService:gemini', lastErr.message, lastErr.stack || '');
    }
  }
  return null;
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

function buildAdminHtmlReport({ label, chCount, grCount, supCount, addedFacts, deactivatedCount, problems, insights, totalFacts }) {
  const isEmptyDay = chCount === 0 && grCount === 0 && supCount === 0;
  if (isEmptyDay) {
    return (
      `🧠 <b>Kunlik AI Bilim va Tahlil Hisoboti (${escapeHtml(label)})</b>\n\n` +
      `Bugun yangi kanal/guruh xabarlari tushmadi, bilim bazasi dolzarb (<b>${totalFacts} ta fakt</b>).`
    );
  }

  const parts = [
    `🧠 <b>Kunlik AI Bilim va Tahlil Hisoboti (${escapeHtml(label)})</b>`,
    `📊 O'rganildi: Kanal (<b>${chCount}</b>) • Guruh (<b>${grCount}</b>) • Support (<b>${supCount}</b>)`
  ];

  // Learned facts section
  const learnedTitle = `📚 <b>Bugun nimalarni o'rgandim (+${addedFacts.length} ta yangi bilim${deactivatedCount > 0 ? `, ${deactivatedCount} ta eskirgani yangilandi` : ''}):</b>`;
  if (addedFacts.length > 0) {
    const lines = addedFacts.slice(0, 10).map(f => `• ${escapeHtml(f.fact_text)}`).join('\n');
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
    parts.push(`${tipsTitle}\n• Jami faol bilim bazasi: <b>${totalFacts} ta fakt</b> — ertadan barcha o'yinchilarga Support AI orqali qo'llaniladi.`);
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
    const label = trigger === 'scheduled' ? '22:00' : `Qo'lda • ${tk.timeLabel}`;

    // Prune messages older than 14 days
    if (!dbRef && typeof db.pruneOldCommunityMessages === 'function') {
      db.pruneOldCommunityMessages(14);
    }

    const communityRows = database.prepare(`
      SELECT id, chat_id, chat_type, chat_title, sender_name, text, created_at
      FROM community_messages
      WHERE date_key = ?
      ORDER BY id ASC
      LIMIT 300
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
      totalFacts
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

    if (!skipSync) {
      scheduleNeonSync('ai_daily_learning');
    }

    let delivered = 0;
    if (notifyAdmins && Array.isArray(config.adminId) && config.adminId.length > 0) {
      for (const adminId of config.adminId) {
        if (!adminId) continue;
        try {
          await sendTelegramNotification(adminId, reportHtml);
          delivered += 1;
        } catch (err) {
          console.warn(`⚠️ [AILearning] Admin ${adminId} ga hisobot yuborilmadi:`, err.message);
        }
      }
    }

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
 * Automatic daily 22:00 Asia/Tashkent check (strictly once per date_key via ai_daily_reports).
 */
async function checkScheduledAiLearning() {
  try {
    const tk = getTashkentNow();
    if (tk.hour !== 22 || tk.minute < 0 || tk.minute >= 15) return;

    const alreadyRan = db.prepare('SELECT date_key FROM ai_daily_reports WHERE date_key = ?').get(tk.dateKey);
    if (alreadyRan) return;

    console.log(`🧠 [AILearning] 22:00 Toshkent vaqti — kunlik AI bilim o'rganish va tahlil boshlandi (${tk.dateKey})...`);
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
  console.log('🧠 [AILearning] Har kuni soat 22:00 da (Toshkent vaqti) avtomatik AI o\'rganish va hisobot yoqildi.');
  return learningSchedulerTimer;
}

module.exports = {
  GEMINI_MODEL_CHAIN,
  getTashkentNow,
  listActiveKnowledge,
  addKnowledgeFact,
  deactivateKnowledgeFact,
  getLearningOverview,
  runDailyAiLearning,
  checkScheduledAiLearning,
  startAiLearningScheduler
};
