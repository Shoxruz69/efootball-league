/**
 * Automated Twice-Daily AI System Health Monitor (09:00 & 21:00 Asia/Tashkent UTC+5)
 *
 * Collects the last 12 hours of `system_error_logs` (frontend + backend + bot),
 * SQLite / Neon sync status, RAM/uptime, bot connectivity, and stuck/problematic matches.
 * - If healthy & 0 errors: sends concise green OK confirmation to admins.
 * - If issues/errors exist: analyzes with Gemini 2.5 Flash and sends admins:
 *     1) Which file/layer has the error
 *     2) Root cause summary
 *     3) Ready copy-paste fix prompt for Antigravity IDE
 * Also triggerable on-demand via Admin Panel -> "AI Tekshiruvni boshlash".
 */
const config = require('../config');
const db = require('../db');
const { sendTelegramNotification, escapeHtml } = require('./botNotifier');
const { getNeonStatus, scheduleNeonSync } = require('./neonSync');

let healthSchedulerTimer = null;
let checkInFlight = false;
const GEMINI_MODEL_CHAIN = ['gemini-helium', 'gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-3.5-flash-lite'];

function getTashkentNow(now = new Date()) {
  const shifted = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const hh = String(hour).padStart(2, '0');
  const mi = String(minute).padStart(2, '0');
  return {
    dateKey: `${y}-${m}-${d}`,
    timeLabel: `${hh}:${mi}`,
    hour,
    minute
  };
}

function formatUptimeShort(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}k ${h}s`;
  if (h > 0) return `${h}s ${m}d`;
  return `${m} daqiqa`;
}

/**
 * Collect comprehensive system diagnostics for the last `hoursBack` hours.
 */
function collectHealthSnapshot(hoursBack = 12) {
  const hours = Math.max(1, Math.min(72, Number(hoursBack) || 12));
  const cutoffExpr = `-${hours} hours`;

  // 1. Recent system_error_logs
  let rawErrors = [];
  try {
    rawErrors = db.prepare(`
      SELECT id, source, route_or_view, message, stack_preview, created_at
      FROM system_error_logs
      WHERE created_at >= datetime('now', ?)
      ORDER BY id DESC
      LIMIT 150
    `).all(cutoffExpr);
  } catch (e) {}

  // Group duplicate errors by source + route + message prefix
  const groupedMap = new Map();
  for (const row of rawErrors) {
    const key = `${row.source}|${row.route_or_view}|${String(row.message || '').slice(0, 120)}`;
    if (!groupedMap.has(key)) {
      groupedMap.set(key, {
        source: row.source,
        route_or_view: row.route_or_view || '',
        message: row.message,
        stack_preview: row.stack_preview || '',
        count: 1,
        last_seen: row.created_at
      });
    } else {
      groupedMap.get(key).count += 1;
    }
  }
  const groupedErrors = Array.from(groupedMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);

  const errorCountsBySource = {
    frontend: rawErrors.filter(e => e.source === 'frontend').length,
    backend: rawErrors.filter(e => e.source === 'backend').length,
    bot: rawErrors.filter(e => e.source === 'bot').length
  };

  // 2. Database integrity & stuck matches
  let dbHealthy = false;
  let stats = {
    activeLeagues: 0,
    activeParticipants: 0,
    totalMatches: 0,
    disputedMatches: 0,
    stuckSubmittedMatches: 0,
    stuckLiveMatches: 0,
    openSupportTickets: 0
  };
  let stuckSamples = [];

  try {
    const ping = db.prepare('SELECT 1 as ok').get();
    dbHealthy = Boolean(ping && ping.ok === 1);

    stats.activeLeagues = db.prepare("SELECT COUNT(*) as c FROM leagues WHERE status != 'completed'").get().c;
    stats.activeParticipants = db.prepare("SELECT COUNT(*) as c FROM participants WHERE status = 'active'").get().c;
    stats.totalMatches = db.prepare('SELECT COUNT(*) as c FROM matches').get().c;
    stats.disputedMatches = db.prepare("SELECT COUNT(*) as c FROM matches WHERE status = 'disputed'").get().c;
    stats.stuckSubmittedMatches = db.prepare(`
      SELECT COUNT(*) as c FROM matches
      WHERE status = 'submitted' AND updated_at < datetime('now', '-24 hours')
    `).get().c;
    stats.stuckLiveMatches = db.prepare(`
      SELECT COUNT(*) as c FROM matches
      WHERE status = 'live' AND updated_at < datetime('now', '-6 hours')
    `).get().c;
    stats.openSupportTickets = db.prepare("SELECT COUNT(*) as c FROM support_tickets WHERE status = 'open'").get().c;

    stuckSamples = db.prepare(`
      SELECT m.id, l.code as league_code, m.round, m.status, m.updated_at,
             h.club_name as home_club, a.club_name as away_club
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      LEFT JOIN participants h ON m.home_participant_id = h.id
      LEFT JOIN participants a ON m.away_participant_id = a.id
      WHERE (m.status = 'submitted' AND m.updated_at < datetime('now', '-24 hours'))
         OR (m.status = 'live' AND m.updated_at < datetime('now', '-6 hours'))
      ORDER BY m.updated_at ASC
      LIMIT 10
    `).all();
  } catch (e) {
    dbHealthy = false;
  }

  // 3. Neon sync & runtime health
  const neon = getNeonStatus();
  const mem = process.memoryUsage();
  const rssMb = Math.round(mem.rss / (1024 * 1024));
  const heapUsedMb = Math.round(mem.heapUsed / (1024 * 1024));
  const uptimeSec = Math.round(process.uptime());

  let botConnected = false;
  let botUsername = null;
  try {
    const { getBot } = require('../bot');
    const b = getBot();
    botConnected = Boolean(b && b.botInfo);
    botUsername = b?.botInfo?.username || null;
  } catch (e) {}

  const issues = [];
  if (!dbHealthy) issues.push('SQLite DB ulanishida xatolik');
  if (neon.enabled && (!neon.connected || neon.lastError)) {
    issues.push(`Neon Postgres sync muammosi: ${neon.lastError || 'ulanmagan'}`);
  }
  if (config.botToken && !botConnected) {
    issues.push('Telegram bot getMe/polling ulanmagan');
  }
  if (rssMb > 420) {
    issues.push(`Yuqori xotira sarfi: RSS ${rssMb} MB (Render Free 512MB limitiga yaqin)`);
  }
  if (stats.stuckSubmittedMatches > 0) {
    issues.push(`${stats.stuckSubmittedMatches} ta o'yin 24 soatdan ortiq 'submitted' holatida qolib ketgan`);
  }
  if (stats.stuckLiveMatches > 0) {
    issues.push(`${stats.stuckLiveMatches} ta o'yin 6 soatdan ortiq 'live' holatida osilib qolgan`);
  }

  const hasIssues = rawErrors.length > 0 || issues.length > 0;

  return {
    hoursBack: hours,
    timestamp: new Date().toISOString(),
    dbHealthy,
    neon,
    memory: { rssMb, heapUsedMb },
    uptimeSec,
    uptimeHuman: formatUptimeShort(uptimeSec),
    bot: { enabled: Boolean(config.botToken), connected: botConnected, username: botUsername },
    stats,
    errorTotal: rawErrors.length,
    errorCountsBySource,
    groupedErrors,
    stuckSamples,
    systemIssues: issues,
    hasIssues
  };
}

/**
 * Ask Gemini (primary: gemini-helium -> fallback: gemini-4-hydrogen -> gemini-2.5-flash)
 * to analyze detected errors/issues and produce a concise Uzbek admin report + ready Antigravity prompt.
 */
async function analyzeWithGemini(snapshot, label) {
  if (!config.geminiApiKey) return null;

  const diagnosticsPayload = {
    period_hours: snapshot.hoursBack,
    slot: label,
    error_counts: snapshot.errorCountsBySource,
    system_issues: snapshot.systemIssues,
    memory_mb: snapshot.memory,
    uptime: snapshot.uptimeHuman,
    neon: { enabled: snapshot.neon.enabled, connected: snapshot.neon.connected, lastError: snapshot.neon.lastError },
    stats: snapshot.stats,
    grouped_errors: snapshot.groupedErrors.slice(0, 12),
    stuck_matches: snapshot.stuckSamples
  };

  const prompt = [
    `Sen EFOOTBALL SUPERLIGA (Node.js Express + better-sqlite3 + Neon Postgres + Telegraf Bot + Vanilla JS Mini App) loyihasining Senior SRE / DevOps AI tahlilchisisan.`,
    `Quyidagi oxirgi ${snapshot.hoursBack} soatlik tizim diagnostikasi va xatolar logini tahlil qil.`,
    `FAQAT quyidagi JSON formatda javob qaytar (markdownsiz):`,
    `{`,
    `  "summary": "1-2 jumlalik umumiy xulosa (o'zbek tilida)",`,
    `  "findings": [`,
    `    { "layer": "Frontend|Backend|Bot|DB", "location": "aniq fayl yoki route nomi", "cause": "qisqa sababi (o'zbekcha)" }`,
    `  ],`,
    `  "antigravity_prompt": "Antigravity IDE ga to'g'ridan-to'g'ri copy-paste qilib ishlatiladigan aniq, qisqa tuzatish prompti (o'zbek tilida, qaysi fayl/funksiyani qanday tuzatishni aniq ko'rsatib)"`,
    `}`,
    ``,
    `DIAGNOSTIKA JSON:`,
    JSON.stringify(diagnosticsPayload)
  ].join('\n');

  const basePayload = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 8192,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          summary: { type: 'STRING' },
          findings: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                layer: { type: 'STRING' },
                location: { type: 'STRING' },
                cause: { type: 'STRING' }
              },
              required: ['layer', 'location', 'cause']
            }
          },
          antigravity_prompt: { type: 'STRING' }
        },
        required: ['summary', 'findings', 'antigravity_prompt']
      }
    }
  };

  let lastErr = null;
  for (const modelName of GEMINI_MODEL_CHAIN) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18000);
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
      try {
        parsed = JSON.parse(raw.trim());
      } catch (e) {
        const m = raw.match(/\{[\s\S]*\}/);
        if (m) parsed = JSON.parse(m[0]);
      }
      if (parsed && typeof parsed === 'object') {
        parsed.modelUsed = modelName;
        return parsed;
      }
      throw new Error(`${modelName} returned non-JSON output`);
    } catch (err) {
      lastErr = err;
      console.warn(`⚠️ [HealthMonitor] Model ${modelName} failed, trying fallback:`, err.message);
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastErr) {
    console.error('⚠️ [HealthMonitor] All Gemini models failed:', lastErr.message);
  }
  return null;
}

function buildFallbackAnalysis(snapshot) {
  const findings = [];
  for (const issue of snapshot.systemIssues) {
    findings.push({ layer: 'Backend/DB', location: 'Runtime / DB', cause: issue });
  }
  for (const e of snapshot.groupedErrors.slice(0, 5)) {
    findings.push({
      layer: e.source.toUpperCase(),
      location: e.route_or_view || 'noma\'lum',
      cause: `${e.message} (${e.count} marta)`
    });
  }

  const promptLines = [
    `EFOOTBALL SUPERLIGA loyihasida oxirgi ${snapshot.hoursBack} soatda quyidagi xatolar aniqlandi — ularni tekshirib tuzat va npm test ni o'tkaz:`
  ];
  findings.forEach((f, i) => {
    promptLines.push(`${i + 1}. [${f.layer}] ${f.location}: ${f.cause}`);
  });

  return {
    summary: `Oxirgi ${snapshot.hoursBack} soatda ${snapshot.errorTotal} ta log xatosi va ${snapshot.systemIssues.length} ta tizim ogohlantirishi aniqlandi.`,
    findings,
    antigravity_prompt: promptLines.join('\n')
  };
}

/**
 * Run AI Health Check and send result ONLY to configured admins via Telegram.
 */
async function runAiHealthCheck({ trigger = 'manual', slotLabel = null, hoursBack = 12, notifyAdmins = true } = {}) {
  if (checkInFlight) {
    return { success: false, busy: true, message: 'AI tekshiruv allaqachon bajarilmoqda.' };
  }
  checkInFlight = true;

  try {
    const tk = getTashkentNow();
    const label = slotLabel || (trigger === 'scheduled' ? tk.timeLabel : `Qo'lda • ${tk.timeLabel}`);
    const snapshot = collectHealthSnapshot(hoursBack);

    let htmlMessage = '';
    let aiAnalysis = null;

    if (!snapshot.hasIssues) {
      const extraBadges = [];
      if (snapshot.stats.disputedMatches > 0) extraBadges.push(`Bahsli o'yinlar: ${snapshot.stats.disputedMatches}`);
      if (snapshot.stats.openSupportTickets > 0) extraBadges.push(`Ochiq murojaatlar: ${snapshot.stats.openSupportTickets}`);
      const extraLine = extraBadges.length ? `\n📌 ${extraBadges.join(' • ')}` : '';

      htmlMessage =
        `✅ <b>Kunlik AI tekshiruv (${escapeHtml(label)}):</b> Frontend, Backend va Botda muammo topilmadi.\n\n` +
        `🖥 Uptime: <b>${escapeHtml(snapshot.uptimeHuman)}</b> • RAM: <b>${snapshot.memory.rssMb} MB</b>\n` +
        `🗄 DB: <b>${snapshot.neon.enabled ? (snapshot.neon.connected ? 'Neon OK' : 'Neon Ogohlantirish') : 'SQLite OK'}</b> • ` +
        `🤖 Bot: <b>${snapshot.bot.connected ? 'Ulangan' : 'Kutilmoqda'}</b>${extraLine}`;
    } else {
      aiAnalysis = (await analyzeWithGemini(snapshot, label)) || buildFallbackAnalysis(snapshot);
      const findingsHtml = (aiAnalysis.findings || []).slice(0, 6).map((f, idx) =>
        `${idx + 1}. <b>[${escapeHtml(f.layer || 'System')}]</b> <code>${escapeHtml(f.location || '-')}</code>\n` +
        `   ↳ ${escapeHtml(f.cause || '')}`
      ).join('\n');

      const readyPrompt = String(aiAnalysis.antigravity_prompt || '').trim().slice(0, 1400);

      htmlMessage =
        `⚠️ <b>AI Tizim Tekshiruvi (${escapeHtml(label)}) — Muammo aniqlandi!</b>\n\n` +
        `📊 Oxirgi ${snapshot.hoursBack} soat: Frontend <b>${snapshot.errorCountsBySource.frontend}</b> | ` +
        `Backend <b>${snapshot.errorCountsBySource.backend}</b> | Bot <b>${snapshot.errorCountsBySource.bot}</b>\n` +
        `🖥 RAM: <b>${snapshot.memory.rssMb} MB</b> • Uptime: <b>${escapeHtml(snapshot.uptimeHuman)}</b>\n\n` +
        `🔎 <b>Xulosa:</b> ${escapeHtml(aiAnalysis.summary || '')}\n\n` +
        (findingsHtml ? `📌 <b>Aniqlangan muammolar:</b>\n${findingsHtml}\n\n` : '') +
        `📋 <b>Antigravity IDE uchun tayyor prompt (nusxalab tashlang):</b>\n` +
        `<pre>${escapeHtml(readyPrompt)}</pre>`;
    }

    let delivered = 0;
    if (notifyAdmins && Array.isArray(config.adminId) && config.adminId.length > 0) {
      const safeHtml = htmlMessage.slice(0, 4000);
      for (const adminId of config.adminId) {
        if (!adminId) continue;
        try {
          await sendTelegramNotification(adminId, safeHtml);
          delivered += 1;
        } catch (err) {
          console.warn(`⚠️ [HealthMonitor] Admin ${adminId} ga yuborishda xatolik:`, err.message);
        }
      }
    }

    return {
      success: true,
      hasIssues: snapshot.hasIssues,
      label,
      modelUsed: aiAnalysis?.modelUsed || null,
      errorTotal: snapshot.errorTotal,
      errorCountsBySource: snapshot.errorCountsBySource,
      systemIssues: snapshot.systemIssues,
      stats: snapshot.stats,
      memory: snapshot.memory,
      uptimeHuman: snapshot.uptimeHuman,
      analysis: aiAnalysis,
      deliveredToAdmins: delivered,
      message: snapshot.hasIssues
        ? `AI tekshiruv yakunlandi (${snapshot.errorTotal} ta xato / ${snapshot.systemIssues.length} ta ogohlantirish) — hisobot Telegramga yuborildi.`
        : "AI tekshiruv yakunlandi: muammo topilmadi — hisobot Telegramga yuborildi."
    };
  } finally {
    checkInFlight = false;
  }
}

/**
 * Periodic checker: runs at 09:00 and 21:00 Asia/Tashkent (UTC+5), once per slot per day.
 */
async function checkScheduledHealthSlots() {
  try {
    const tk = getTashkentNow();
    let slotKey = null;
    let slotLabel = null;

    if (tk.hour === 9 && tk.minute >= 0 && tk.minute < 10) {
      slotKey = 'health_ai_last_run_09';
      slotLabel = '09:00';
    } else if (tk.hour === 21 && tk.minute >= 0 && tk.minute < 10) {
      slotKey = 'health_ai_last_run_21';
      slotLabel = '21:00';
    } else {
      return;
    }

    const lastDate = typeof db.getSystemSetting === 'function' ? db.getSystemSetting(slotKey, '') : '';
    if (lastDate === tk.dateKey) return;

    // Mark slot as executed first to avoid duplicate triggers
    if (typeof db.setSystemSetting === 'function') {
      db.setSystemSetting(slotKey, tk.dateKey);
      scheduleNeonSync(`health_ai_${slotLabel}`);
    }

    console.log(`🤖 [HealthMonitor] Avtomatik AI tizim tekshiruvi boshlandi (${slotLabel} Toshkent vaqti)...`);
    await runAiHealthCheck({ trigger: 'scheduled', slotLabel, hoursBack: 12, notifyAdmins: true });
  } catch (err) {
    console.error('⚠️ [HealthMonitor] Scheduler error:', err.message);
  }
}

function startHealthMonitorScheduler() {
  if (healthSchedulerTimer) return healthSchedulerTimer;
  // Check every 60 seconds (zero DB write load until 09:00 / 21:00 Tashkent)
  healthSchedulerTimer = setInterval(() => {
    checkScheduledHealthSlots().catch(() => {});
  }, 60 * 1000);
  if (typeof healthSchedulerTimer.unref === 'function') {
    healthSchedulerTimer.unref();
  }
  console.log('🤖 [HealthMonitor] Kuniga 2 marta avtomatik AI tizim analizi yoqildi (09:00 va 21:00 Toshkent vaqti).');
  return healthSchedulerTimer;
}

module.exports = {
  GEMINI_MODEL_CHAIN,
  getTashkentNow,
  collectHealthSnapshot,
  analyzeWithGemini,
  runAiHealthCheck,
  checkScheduledHealthSlots,
  startHealthMonitorScheduler
};
