/**
 * AI VAR — Anti-Cheat Fake & Duplicate Screenshot Detector
 *
 * 1. SHA-256 Hash Check (`screenshot_hashes` table):
 *    Detects if an identical screenshot was already uploaded for a different match
 *    (`{ suspicious: true, reason: 'duplicate_screenshot' }`).
 * 2. Gemini Vision Verification (via resilient `geminiClient` fallback chain):
 *    - Checks if image is genuine eFootball result screen OR valid Telegram chat W.O. evidence
 *    - Verifies detected score vs expectedHomeScore / expectedAwayScore
 *    - Detects obvious Photoshop / score tampering artifacts
 * 3. Strictly Fail-Open on Gemini API errors / timeouts so legitimate players are NEVER blocked.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');
const db = require('../db');
const config = require('../config');
const { callGeminiGenerateContent } = require('./geminiClient');
const { scheduleNeonSync } = require('./neonSync');
const { resolveTelegramFilePath, guessContentType, FILE_ID_RE } = require('./telegramMedia');
const { escapeHtml, createAppButton, getBotInstance, sendTelegramNotification } = require('./botNotifier');

// Lightweight in-memory LRU cache of just-uploaded screenshot buffers (0ms lookup during submit)
const recentUploadCache = new Map(); // screenshotUrl -> { buffer, mimeType, savedAt }
const MAX_CACHE_ITEMS = 40;
const CACHE_TTL_MS = 10 * 60 * 1000;

function cacheUploadedScreenshotBuffer(screenshotUrl, buffer, mimeType = 'image/jpeg') {
  if (!screenshotUrl || !Buffer.isBuffer(buffer) || buffer.length === 0) return;
  const now = Date.now();
  recentUploadCache.set(String(screenshotUrl), {
    buffer,
    mimeType: String(mimeType || 'image/jpeg'),
    savedAt: now
  });
  // Prune stale or overflow entries
  for (const [k, v] of recentUploadCache.entries()) {
    if (now - v.savedAt > CACHE_TTL_MS) recentUploadCache.delete(k);
  }
  while (recentUploadCache.size > MAX_CACHE_ITEMS) {
    const oldest = recentUploadCache.keys().next().value;
    if (oldest) recentUploadCache.delete(oldest);
    else break;
  }
}

function getCachedScreenshotBuffer(screenshotUrl) {
  if (!screenshotUrl) return null;
  const entry = recentUploadCache.get(String(screenshotUrl));
  if (!entry) return null;
  if (Date.now() - entry.savedAt > CACHE_TTL_MS) {
    recentUploadCache.delete(String(screenshotUrl));
    return null;
  }
  return { buffer: entry.buffer, mimeType: entry.mimeType };
}

function computeSha256(imageBuffer) {
  if (!Buffer.isBuffer(imageBuffer)) {
    return crypto.createHash('sha256').update(Buffer.from(imageBuffer || '')).digest('hex');
  }
  return crypto.createHash('sha256').update(imageBuffer).digest('hex');
}

function downloadBufferWithTimeout(urlStr, timeoutMs = 8000, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const req = https.get(urlStr, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return downloadBufferWithTimeout(res.headers.location, timeoutMs, maxBytes).then(resolve, reject);
      }
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy(new Error('Image too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({
        buffer: Buffer.concat(chunks),
        contentType: res.headers['content-type'] || 'image/jpeg'
      }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Download timeout')));
    req.on('error', reject);
  });
}

/**
 * Load image buffer from RAM cache, local `/uploads/...`, or Telegram `/api/media/<file_id>`.
 * Returns `{ buffer, mimeType }` or `null` (fail-open).
 */
async function loadScreenshotBuffer(screenshotUrl) {
  const cleanUrl = String(screenshotUrl || '').trim();
  if (!cleanUrl) return null;

  // 1. Check fast RAM cache first
  const cached = getCachedScreenshotBuffer(cleanUrl);
  if (cached) return cached;

  // 2. Local `/uploads/<file>`
  if (cleanUrl.startsWith('/uploads/')) {
    const fileName = path.basename(cleanUrl);
    const candidates = [
      path.join(config.uploadDir, fileName),
      path.resolve(__dirname, '..', 'uploads', fileName)
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        try {
          const buffer = fs.readFileSync(p);
          return { buffer, mimeType: guessContentType(p, 'image/jpeg') };
        } catch (e) {}
      }
    }
  }

  // 3. Telegram archive `/api/media/<file_id>`
  if (cleanUrl.startsWith('/api/media/')) {
    const fileId = cleanUrl.slice('/api/media/'.length).split('?')[0].trim();
    if (FILE_ID_RE.test(fileId) && config.botToken) {
      try {
        const tgFilePath = await resolveTelegramFilePath(fileId);
        if (tgFilePath) {
          const dlUrl = `https://api.telegram.org/file/bot${config.botToken}/${tgFilePath}`;
          const dl = await downloadBufferWithTimeout(dlUrl, 8000);
          return {
            buffer: dl.buffer,
            mimeType: guessContentType(tgFilePath, dl.contentType || 'image/jpeg')
          };
        }
      } catch (e) {
        console.warn('⚠️ [AI VAR] Could not load Telegram media buffer (fail-open):', e.message);
      }
    }
  }

  // 4. Direct local path
  if (fs.existsSync(cleanUrl)) {
    try {
      const buffer = fs.readFileSync(cleanUrl);
      return { buffer, mimeType: guessContentType(cleanUrl, 'image/jpeg') };
    } catch (e) {}
  }

  return null;
}

/**
 * Check SHA-256 duplicate against `screenshot_hashes` table.
 * Returns `{ isDuplicate: true, duplicateMatchId, sha256 }` if another match already used this exact image.
 */
function checkDuplicateScreenshotHash(imageBuffer, { matchId = null, dbRef = null } = {}) {
  const database = dbRef || db;
  const sha256 = computeSha256(imageBuffer);
  const mid = Number.isFinite(Number(matchId)) ? Number(matchId) : null;

  let existing = null;
  if (mid !== null) {
    existing = database.prepare(`
      SELECT id, match_id, participant_id, sha256, created_at
      FROM screenshot_hashes
      WHERE sha256 = ? AND match_id != ?
      ORDER BY id ASC
      LIMIT 1
    `).get(sha256, mid);
  } else {
    existing = database.prepare(`
      SELECT id, match_id, participant_id, sha256, created_at
      FROM screenshot_hashes
      WHERE sha256 = ?
      ORDER BY id ASC
      LIMIT 1
    `).get(sha256);
  }

  if (existing) {
    return {
      isDuplicate: true,
      sha256,
      duplicateMatchId: existing.match_id,
      duplicateParticipantId: existing.participant_id,
      createdAt: existing.created_at
    };
  }

  return { isDuplicate: false, sha256 };
}

/**
 * Persist screenshot SHA-256 hash in `screenshot_hashes` (idempotent per matchId + sha256).
 */
function storeScreenshotHash(imageBuffer, { matchId, participantId = null, dbRef = null, skipSync = false } = {}) {
  const database = dbRef || db;
  const sha256 = computeSha256(imageBuffer);
  const mid = parseInt(matchId, 10);
  if (!Number.isFinite(mid)) return { stored: false, sha256 };

  const existsSame = database.prepare(
    'SELECT id FROM screenshot_hashes WHERE match_id = ? AND sha256 = ? LIMIT 1'
  ).get(mid, sha256);
  if (existsSame) {
    return { stored: false, alreadyRecordedForMatch: true, sha256 };
  }

  database.prepare(`
    INSERT INTO screenshot_hashes (match_id, participant_id, sha256, created_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
  `).run(mid, participantId ? parseInt(participantId, 10) : null, sha256);

  if (!skipSync && !dbRef) {
    scheduleNeonSync('screenshot_hash');
  }
  return { stored: true, sha256 };
}

function parseVarVisionJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (e) {}
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const parsed = JSON.parse(m[0]);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (e) {}
  }
  return null;
}

/**
 * Full AI VAR Verification:
 *   1. SHA-256 duplicate check across previous matches -> `duplicate_screenshot`
 *   2. Gemini Vision inspection (eFootball result vs Telegram W.O. chat, score match, tampering)
 *   3. Strictly fail-open on Gemini errors/timeouts
 */
async function verifyMatchScreenshot(imageBuffer, expectedHomeScore, expectedAwayScore, matchContext = {}) {
  if (!imageBuffer || imageBuffer.length < 16) {
    return {
      suspicious: false,
      reason: 'no_buffer_fail_open',
      details: '',
      sha256: null,
      detectedHome: null,
      detectedAway: null,
      failOpen: true
    };
  }

  const database = matchContext.dbRef || db;
  const skipSync = Boolean(matchContext.skipSync || matchContext.dbRef);
  const matchId = matchContext.matchId !== undefined ? Number(matchContext.matchId) : null;
  const participantId = matchContext.participantId !== undefined ? Number(matchContext.participantId) : null;
  const expH = parseInt(expectedHomeScore, 10);
  const expA = parseInt(expectedAwayScore, 10);

  // 1. Instant SHA-256 duplicate screenshot detection
  const hashCheck = checkDuplicateScreenshotHash(imageBuffer, { matchId, dbRef: database });
  if (hashCheck.isDuplicate) {
    return {
      suspicious: true,
      reason: 'duplicate_screenshot',
      sha256: hashCheck.sha256,
      duplicateMatchId: hashCheck.duplicateMatchId,
      details: `Ushbu skrinshot avval boshqa o'yinda (#${hashCheck.duplicateMatchId}) yuklangan (dublikat SHA-256)!`,
      detectedHome: null,
      detectedAway: null,
      evidenceType: 'duplicate',
      source: 'sha256'
    };
  }

  // Record this unique hash for current match so future matches cannot reuse it
  if (Number.isFinite(matchId)) {
    try {
      storeScreenshotHash(imageBuffer, {
        matchId,
        participantId,
        dbRef: database,
        skipSync
      });
    } catch (e) {}
  }

  // 2. Gemini Vision Anti-Cheat Inspection (Fail-Open!)
  const apiKey = matchContext.apiKey !== undefined ? matchContext.apiKey : config.geminiApiKey;
  if (!apiKey || matchContext.skipGemini === true) {
    return {
      suspicious: false,
      reason: 'ok',
      sha256: hashCheck.sha256,
      details: '',
      detectedHome: null,
      detectedAway: null,
      skippedVision: true
    };
  }

  const isPotentialTechWin = (expH === 3 && expA === 0) || (expH === 0 && expA === 3);
  const homeClub = String(matchContext.homeClub || 'Mezbon').trim();
  const awayClub = String(matchContext.awayClub || 'Mehmon').trim();
  const mimeType = String(matchContext.mimeType || 'image/jpeg').trim() || 'image/jpeg';

  const systemPrompt = [
    `Sen EFOOTBALL SUPERLIGA anti-cheat "AI VAR" hakamisan. Yuklangan skrinshotni diqqat bilan tekshir va faqat JSON qaytar.`,
    `TEKSHIRUV QOIDALARI:`,
    `1. Dalil turi (evidenceType):`,
    `   - "efootball_result": Haqiqiy eFootball Mobile/Console o'yin yakuni / "Итог матча" / "Match Result" / hisob ekrani.`,
    `   - "telegram_chat_wo": Telegram yozishma skrinshoti (texnik g'alaba 3:0 uchun raqib javob bermagani yoki roziligi ko'rsatilgan — bu ${isPotentialTechWin ? '3:0/0:3 texnik g\'alaba uchun RUXSAT ETILGAN dalil' : 'faqat 3:0 texnik g\'alaba holatida qabul qilinadi'}).`,
    `   - "other_invalid": O'yinga mutlaqo aloqasiz rasm (meme, selfi, qora ekran, boshqa o'yin, tasodifiy menyu).`,
    `2. Hisob tekshiruvi:`,
    `   - Agar efootball_result bo'lsa, ekranda ko'ringan chap va o'ng hisobni (detectedHome, detectedAway) aniq o'qi.`,
    `   - Kutilayotgan hisob: ${homeClub} ${expH} : ${expA} ${awayClub}.`,
    `   - Diqqat: eFootball ekranida jamoalar chap/o'ng o'rni almashib ko'rinishi mumkin (${expH}:${expA} yoki ${expA}:${expH}). Agar klub nomlari bilan ham zid bo'lsa yoki raqamlar umuman boshqa bo'lsa scoreMatches = false qil.`,
    `   - Agar telegram_chat_wo bo'lsa va kutilayotgan hisob 3:0 yoki 0:3 bo'lsa, isValidEvidence = true va scoreMatches = true qil.`,
    `3. Soxtalashtirish (tampered):`,
    `   - Faqat ANIQ va qo'pol Photoshop/Paint/tahrir belgilari (raqam ustiga boshqa shrift/rang bilan yopishtirilgan, buzilgan fon) ko'rinsagina tampered = true qil. Oddiy past sifatli skrinshotni tampered dema!`,
    `4. "reasonSummary" ni qisqa o'zbekcha yoz.`
  ].join('\n');

  const payload = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `Uchrashuv: ${homeClub} vs ${awayClub} (${matchContext.round || '?'}-tur). Kiritilgan hisob: ${expH} : ${expA}. Skrinshotni AI VAR qoidalari bo'yicha tekshir.`
          },
          {
            inlineData: {
              mimeType,
              data: imageBuffer.toString('base64')
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 1024,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          isValidEvidence: { type: 'BOOLEAN' },
          evidenceType: { type: 'STRING', enum: ['efootball_result', 'telegram_chat_wo', 'other_invalid'] },
          detectedHome: { type: 'INTEGER', nullable: true },
          detectedAway: { type: 'INTEGER', nullable: true },
          scoreMatches: { type: 'BOOLEAN' },
          tampered: { type: 'BOOLEAN' },
          confidence: { type: 'NUMBER' },
          reasonSummary: { type: 'STRING' }
        },
        required: ['isValidEvidence', 'evidenceType', 'scoreMatches', 'tampered', 'reasonSummary']
      }
    }
  };

  try {
    const res = await callGeminiGenerateContent(payload, {
      apiKey,
      thinkingBudget: 256,
      timeoutMs: 13000,
      recoveryRetries: 1,
      retryDelayMs: 600,
      tag: 'AI-VAR',
      fetchImpl: matchContext.fetchImpl,
      sleepImpl: matchContext.sleepImpl,
      silent: Boolean(matchContext.silent),
      validateResponse: (rawText) => {
        const parsed = parseVarVisionJson(rawText);
        if (!parsed) throw new Error('Invalid AI VAR JSON');
        return parsed;
      }
    });

    const v = res.parsed;
    const detH = Number.isInteger(v.detectedHome) ? v.detectedHome : null;
    const detA = Number.isInteger(v.detectedAway) ? v.detectedAway : null;
    const confidence = Number.isFinite(Number(v.confidence)) ? Number(v.confidence) : 0.8;

    // Decision logic (conservative to avoid false positives, strict on real fraud/mismatches)
    if (v.tampered === true && confidence >= 0.65) {
      return {
        suspicious: true,
        reason: 'photoshop_tampered',
        sha256: hashCheck.sha256,
        detectedHome: detH,
        detectedAway: detA,
        evidenceType: v.evidenceType,
        confidence,
        modelUsed: res.modelUsed,
        details: v.reasonSummary || 'Skrinshotda tahrir/Photoshop belgilari aniqlandi.'
      };
    }

    if (v.isValidEvidence === false || v.evidenceType === 'other_invalid') {
      return {
        suspicious: true,
        reason: 'invalid_screenshot',
        sha256: hashCheck.sha256,
        detectedHome: detH,
        detectedAway: detA,
        evidenceType: v.evidenceType || 'other_invalid',
        confidence,
        modelUsed: res.modelUsed,
        details: v.reasonSummary || "Yuklangan rasm haqiqiy eFootball natija ekrani yoki chat dalili emas."
      };
    }

    if (v.evidenceType === 'efootball_result' && detH !== null && detA !== null) {
      const exactMatch = detH === expH && detA === expA;
      const swappedMatch = detH === expA && detA === expH;
      if (!exactMatch && !(swappedMatch && v.scoreMatches !== false)) {
        return {
          suspicious: true,
          reason: 'score_mismatch',
          sha256: hashCheck.sha256,
          detectedHome: detH,
          detectedAway: detA,
          evidenceType: v.evidenceType,
          confidence,
          modelUsed: res.modelUsed,
          details: v.reasonSummary || `Rasmdagi hisob (${detH}:${detA}) kiritilgan hisobga (${expH}:${expA}) mos kelmaydi.`
        };
      }
    }

    return {
      suspicious: false,
      reason: 'ok',
      sha256: hashCheck.sha256,
      detectedHome: detH,
      detectedAway: detA,
      evidenceType: v.evidenceType || 'efootball_result',
      confidence,
      modelUsed: res.modelUsed,
      details: v.reasonSummary || 'Skrinshot tasdiqlandi.'
    };
  } catch (err) {
    console.warn('⚠️ [AI VAR] Vision verification failed (fail-open, player not blocked):', err.message);
    return {
      suspicious: false,
      reason: 'vision_unavailable_fail_open',
      sha256: hashCheck.sha256,
      detectedHome: null,
      detectedAway: null,
      details: '',
      failOpen: true
    };
  }
}

/**
 * Immediately notify all live admins with the suspicious screenshot + AI VAR forensic report.
 */
async function notifyAdminsOfVarAlert(match, varResult, { homeScore, awayScore, screenshotUrl, imageBuffer = null } = {}) {
  try {
    const bot = getBotInstance();
    const leagueLabel = match.league_code ? `${String(match.league_code).toUpperCase()} Liga` : (match.league_name || 'Liga');
    const homeClub = escapeHtml(match.home_club || match.home_name || 'Mezbon');
    const awayClub = escapeHtml(match.away_club || match.away_name || 'Mehmon');

    const reasonLabels = {
      duplicate_screenshot: 'Dublikat / Eski skrinshot (avval boshqa o\'yinda yuklangan)',
      score_mismatch: 'Hisob skrinshotga mos kelmaydi',
      photoshop_tampered: 'Tahrir / Photoshop shubhasi',
      invalid_screenshot: 'Noto\'g\'ri rasm (o\'yin dalili emas)'
    };
    const reasonText = reasonLabels[varResult.reason] || varResult.reason || 'Shubhali skrinshot';
    const detectedLine = (varResult.detectedHome !== null && varResult.detectedAway !== null)
      ? `\n🔎 <b>AI VAR ko'rgan hisob:</b> ${varResult.detectedHome} : ${varResult.detectedAway}`
      : '';
    const dupLine = varResult.duplicateMatchId
      ? `\n🔁 <b>Avval ishlatilgan o'yin:</b> Match #${varResult.duplicateMatchId}`
      : '';

    const caption =
      `🚨 <b>AI VAR OGOHLANTIRISHI (Nizo ochildi)</b>\n\n` +
      `🏆 <b>${escapeHtml(leagueLabel)}</b> • ${match.round}-tur (Match #${match.id})\n` +
      `⚔️ <b>${homeClub}</b> vs <b>${awayClub}</b>\n` +
      `📝 <b>Kiritilgan hisob:</b> ${homeScore} : ${awayScore}${detectedLine}${dupLine}\n` +
      `⚠️ <b>Sabab:</b> ${escapeHtml(reasonText)}\n` +
      `🤖 <b>AI VAR xulosasi:</b> ${escapeHtml(varResult.details || reasonText)}`;

    const replyMarkup = {
      inline_keyboard: [[createAppButton('⚙️ Admin Panelda tekshirish', `${config.miniAppUrl}?tab=admin`)]]
    };

    const mediaFileId = (screenshotUrl && String(screenshotUrl).startsWith('/api/media/'))
      ? String(screenshotUrl).slice('/api/media/'.length).split('?')[0].trim()
      : null;

    for (const adminId of (config.adminId || [])) {
      const aId = String(adminId || '').trim();
      if (!/^\d+$/.test(aId)) continue;
      let sentPhoto = false;

      if (bot && bot.telegram) {
        try {
          if (mediaFileId && FILE_ID_RE.test(mediaFileId)) {
            await bot.telegram.sendPhoto(aId, mediaFileId, {
              caption: caption.slice(0, 1020),
              parse_mode: 'HTML',
              reply_markup: replyMarkup
            });
            sentPhoto = true;
          } else if (Buffer.isBuffer(imageBuffer) && imageBuffer.length > 0) {
            await bot.telegram.sendPhoto(aId, { source: imageBuffer, filename: `var_match_${match.id}.jpg` }, {
              caption: caption.slice(0, 1020),
              parse_mode: 'HTML',
              reply_markup: replyMarkup
            });
            sentPhoto = true;
          }
        } catch (photoErr) {
          sentPhoto = false;
        }
      }

      if (!sentPhoto) {
        await sendTelegramNotification(aId, caption, replyMarkup).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('⚠️ [AI VAR] Admin notification warning:', err.message);
  }
}

// ============================================================================
// AI PUSKAS EXPERT (3-FRAME FFMPEG EXTRACTION + GEMINI VISION GOAL RATING)
// ============================================================================
let ffmpegAvailableCache = null;

function execFilePromise(cmd, args, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) return reject(err);
      resolve({ stdout, stderr });
    });
  });
}

async function isFfmpegAvailable() {
  if (ffmpegAvailableCache !== null) return ffmpegAvailableCache;
  try {
    await execFilePromise('ffmpeg', ['-version'], 2500);
    ffmpegAvailableCache = true;
  } catch (e) {
    ffmpegAvailableCache = false;
  }
  return ffmpegAvailableCache;
}

async function extractVideoFramesAtPct(videoPath, durationSec = 10, percentages = [0.25, 0.5, 0.75]) {
  const hasFfmpeg = await isFfmpegAvailable();
  if (!hasFfmpeg || !videoPath || !fs.existsSync(videoPath)) {
    return [];
  }

  const safeDur = Math.max(1, Number(durationSec) || 10);
  const frames = [];
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  for (let i = 0; i < percentages.length; i++) {
    const pct = percentages[i];
    const ts = Math.max(0.2, Number((safeDur * pct).toFixed(2)));
    const outPath = path.join(os.tmpdir(), `puskas_frame_${stamp}_${i}.jpg`);
    try {
      await execFilePromise('ffmpeg', [
        '-y', '-ss', String(ts), '-i', videoPath,
        '-frames:v', '1', '-q:v', '4', '-vf', 'scale=640:-1', outPath
      ], 7000);
      if (fs.existsSync(outPath)) {
        const buf = fs.readFileSync(outPath);
        if (buf.length > 100) {
          frames.push({ mimeType: 'image/jpeg', data: buf.toString('base64') });
        }
      }
    } catch (e) {
      // Ignore individual frame failure
    } finally {
      try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch (e) {}
    }
  }

  return frames;
}

/**
 * Evaluate a Puskas goal video with Gemini Vision:
 * - Extracts 3 frames at 25%, 50%, 75% via ffmpeg if installed; otherwise sends small video inline (<=8MB)
 * - Confirms whether it is genuine eFootball gameplay footage (flags spam/unrelated videos for admin)
 * - Generates an expert rating (e.g. "9.1/10") and 1-sentence Uzbek commentary
 * - Strictly fail-open so players are never blocked if Gemini/ffmpeg is unavailable
 */
async function evaluatePuskasGoalVideo(videoPath, options = {}) {
  const apiKey = options.apiKey !== undefined ? options.apiKey : config.geminiApiKey;
  if (!apiKey || options.skipGemini === true || !videoPath || !fs.existsSync(videoPath)) {
    return {
      evaluated: false,
      isEfootballGoal: true,
      aiRating: null,
      aiComment: null,
      rejectAdvice: ''
    };
  }

  try {
    const mediaParts = [];
    const frames = await extractVideoFramesAtPct(videoPath, options.durationSec || 12, [0.25, 0.5, 0.75]);

    if (frames.length > 0) {
      for (const f of frames) {
        mediaParts.push({ inlineData: { mimeType: f.mimeType, data: f.data } });
      }
    } else {
      // Fallback when ffmpeg binary is not present: inline short video clip (<= 8 MB)
      const stat = fs.statSync(videoPath);
      if (stat.size > 0 && stat.size <= 8 * 1024 * 1024) {
        const buf = fs.readFileSync(videoPath);
        const mimeType = String(options.mimeType || 'video/mp4').trim() || 'video/mp4';
        mediaParts.push({ inlineData: { mimeType, data: buf.toString('base64') } });
      }
    }

    if (mediaParts.length === 0) {
      return { evaluated: false, isEfootballGoal: true, aiRating: null, aiComment: null, rejectAdvice: '' };
    }

    const title = String(options.title || 'Puskas goli').trim();
    const club = String(options.clubName || options.playerName || '').trim();

    const payload = {
      systemInstruction: {
        parts: [{
          text: [
            `Sen EFOOTBALL SUPERLIGA Puskas Sovrini AI Ekspertisan.`,
            `Yuborilgan video/kadrlarni ko'rib quyidagilarni bahola va faqat JSON qaytar:`,
            `1. isEfootballGoal: Bu haqiqiy eFootball / PES futbol o'yini goli yoki takroriy efirimi? Agar begona video, selfi, reklama yoki futbolga aloqasiz spam bo'lsa false qil.`,
            `2. rating: Agar haqiqiy gol bo'lsa "7.5/10" dan "9.9/10" gacha adolatli ekspert bahosi ber (masalan "9.1/10"). Agar spam bo'lsa "0/10".`,
            `3. comment: O'zbek tilida (lotin alifbosida) 1 ta qisqa, jonli sharh yoz (masalan: "Uzoq masofadan chiroyli zarba!").`,
            `4. rejectAdvice: Agar isEfootballGoal === false bo'lsa, admin uchun qisqa o'zbekcha sabab yoz, aks holda bo'sh qoldir.`
          ].join('\n')
        }]
      },
      contents: [
        {
          role: 'user',
          parts: [
            { text: `Puskas nominanti: "${title}"${club ? ` (${club})` : ''}. Video kadrlari/klipini tekshirib bahola.` },
            ...mediaParts
          ]
        }
      ],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 600,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            isEfootballGoal: { type: 'BOOLEAN' },
            rating: { type: 'STRING' },
            comment: { type: 'STRING' },
            rejectAdvice: { type: 'STRING' }
          },
          required: ['isEfootballGoal', 'rating', 'comment']
        }
      }
    };

    const res = await callGeminiGenerateContent(payload, {
      apiKey,
      thinkingBudget: 256,
      timeoutMs: 18000,
      recoveryRetries: 1,
      retryDelayMs: 600,
      tag: 'PuskasAI',
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      silent: Boolean(options.silent),
      validateResponse: (rawText) => {
        const parsed = parseVarVisionJson(rawText);
        if (!parsed || typeof parsed.isEfootballGoal !== 'boolean') {
          throw new Error('Invalid PuskasAI JSON');
        }
        return parsed;
      }
    });

    const v = res.parsed;
    return {
      evaluated: true,
      framesUsed: frames.length,
      isEfootballGoal: Boolean(v.isEfootballGoal),
      aiRating: String(v.rating || '').trim().slice(0, 16) || null,
      aiComment: String(v.comment || '').trim().slice(0, 180) || null,
      rejectAdvice: String(v.rejectAdvice || '').trim().slice(0, 200),
      modelUsed: res.modelUsed
    };
  } catch (err) {
    if (!options.silent) {
      console.warn('⚠️ [PuskasAI] Evaluation skipped (fail-open):', err.message);
    }
    return { evaluated: false, isEfootballGoal: true, aiRating: null, aiComment: null, rejectAdvice: '' };
  }
}

module.exports = {
  cacheUploadedScreenshotBuffer,
  getCachedScreenshotBuffer,
  computeSha256,
  loadScreenshotBuffer,
  checkDuplicateScreenshotHash,
  storeScreenshotHash,
  verifyMatchScreenshot,
  notifyAdminsOfVarAlert,
  evaluatePuskasGoalVideo
};
