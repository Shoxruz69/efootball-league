const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const config = require('../config');
const { analyzeMatchScreenshot } = require('../services/ocrService');
const { broadcast, broadcastMatchEvent } = require('../services/websocket');
const { notifyOpponentOfResult, notifyResultConfirmed } = require('../services/botNotifier');
const { checkRoundLocked, isRoundLockedForLeague, checkAndAdvanceRound } = require('../services/roundManager');
const { requireAuth } = require('../middleware/auth');
const { archiveMediaToTelegram } = require('../services/telegramMedia');
const {
  cacheUploadedScreenshotBuffer,
  loadScreenshotBuffer,
  verifyMatchScreenshot,
  notifyAdminsOfVarAlert
} = require('../services/aiVarService');
const { updateTrustScore } = require('../services/aiAnalyticsService');

// Setup multer for screenshot uploads
const uploadDir = config.uploadDir;
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    cb(null, `match_${req.params.id}_${Date.now()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Faqat rasm fayllari (JPEG, PNG, WebP) qabul qilinadi.'));
    }
    cb(null, true);
  }
});

// Helper: Award predictor points when a match finishes
function settlePredictions(matchId, homeScore, awayScore) {
  const predictions = db.prepare('SELECT * FROM predictions WHERE match_id = ?').all(matchId);
  const updateStmt = db.prepare('UPDATE predictions SET points_earned = ? WHERE id = ?');

  predictions.forEach(p => {
    let points = 0;
    // Exact score: 3 points
    if (p.predicted_home === homeScore && p.predicted_away === awayScore) {
      points = 3;
    } else {
      // Correct outcome: 1 point
      const actualOutcome = homeScore > awayScore ? 'H' : (homeScore < awayScore ? 'A' : 'D');
      const predOutcome = p.predicted_home > p.predicted_away ? 'H' : (p.predicted_home < p.predicted_away ? 'A' : 'D');
      if (actualOutcome === predOutcome) {
        points = 1;
      }
    }
    updateStmt.run(points, p.id);
  });
}

// 1. Upload screenshot (Manual entry - NO AI/OCR)
router.post('/upload-screenshot/:id', requireAuth, upload.single('screenshot'), async (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Skrinshot fayli yuklanmadi.' });
    }

    const match = db.prepare(`
      SELECT m.id, m.league_id, m.round, m.status,
             h.telegram_id as home_tg, h.status as home_status,
             a.telegram_id as away_tg, a.status as away_status,
             l.status as league_status, l.current_round as league_current_round, l.round_locks_json
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const telegramId = String(req.telegramUser?.id || '');
    const isHome = match.home_tg === telegramId && match.home_status === 'active';
    const isAway = match.away_tg === telegramId && match.away_status === 'active';

    if (!isHome && !isAway && !req.isAdmin) {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_NOT_PARTICIPANT',
        message: 'Faqat shu uchrashuv ishtirokchilari yoki tasdiqlangan admin skrinshot yuklay oladi.'
      });
    }

    // Round open check (or postponed match allowed) + not already finalized
    if ((match.status === 'finished' || match.status === 'confirmed' || match.status === 'cancelled') && !req.isAdmin) {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(403).json({
        success: false,
        code: 'MATCH_CLOSED',
        message: 'Ushbu uchrashuv natijasi allaqachon yakunlangan yoki bekor qilingan.'
      });
    }

    const leagueMeta = {
      status: match.league_status,
      current_round: match.league_current_round,
      round_locks_json: match.round_locks_json
    };
    const isPostponedAllowed = match.league_status === 'active' && match.status === 'postponed';
    const roundIsOpen = match.league_status === 'active'
      && (isPostponedAllowed || (match.round === match.league_current_round && !isRoundLockedForLeague(leagueMeta, match.round)));

    if (!roundIsOpen && !req.isAdmin) {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      const lockCheck = checkRoundLocked(match.league_id, match.round);
      const pendingText = (lockCheck.pendingMatches || []).map(p => p.title).join(', ');
      return res.status(403).json({
        success: false,
        code: 'ROUND_NOT_ACTIVE',
        locked: true,
        message: `${match.round}-tur faol emas yoki yopilgan (Joriy tur: ${match.league_current_round}-tur).`,
        currentRound: match.league_current_round,
        matchRound: match.round,
        pendingMatches: lockCheck.pendingMatches || [],
        pendingText
      });
    }

    // Read buffer BEFORE archiving deletes temp file so AI VAR has instant 0ms RAM access on submit
    let uploadedBuf = null;
    try {
      uploadedBuf = fs.readFileSync(req.file.path);
    } catch (e) {}

    const archived = await archiveMediaToTelegram(req.file.path, {
      type: 'photo',
      caption: `📸 <b>O‘yin skrinshoti</b> • Match #${match.id} (${match.round}-tur)`,
      fallbackUrl: `/uploads/${req.file.filename}`
    });
    if (uploadedBuf && archived?.url) {
      cacheUploadedScreenshotBuffer(archived.url, uploadedBuf, req.file.mimetype || 'image/jpeg');
    }
    res.json({
      success: true,
      screenshotUrl: archived.url,
      storedInTelegram: archived.storedInTelegram
    });
  } catch (err) {
    console.error('Skrinshot yuklashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Submit match result manually (shared by POST /api/results/submit/:id AND POST /api/matches/:id/submit)
// Strictly enforces:
// - Authenticated Telegram user must be home_participant_id or away_participant_id of THIS match (403 Forbidden otherwise)
// - Match's round must be active (league.status === 'active', match.round === league.current_round, unlocked) (403 Forbidden otherwise)
async function handleSubmitMatchResult(req, res) {
  try {
    const matchId = parseInt(req.params.id, 10);
    if (!Number.isFinite(matchId)) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri uchrashuv ID.' });
    }

    const { home_score, away_score, screenshot_url } = req.body || {};
    const telegramId = String(req.telegramUser?.id || '');

    const match = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg, h.status as home_status,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg, a.status as away_status,
        l.code as league_code, l.name as league_name, l.status as league_status, l.current_round as league_current_round, l.round_locks_json
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    // 1. Strict Participant Ownership Check (home_participant_id or away_participant_id) -> 403 Forbidden
    const isHome = match.home_tg === telegramId && match.home_status === 'active';
    const isAway = match.away_tg === telegramId && match.away_status === 'active';

    if (!isHome && !isAway && !req.isAdmin) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_NOT_PARTICIPANT',
        message: 'Faqat shu uchrashuvda qatnashgan ikki o‘yinchidan biri yoki tasdiqlangan admin natija kirita oladi.'
      });
    }

    // 2. Round Open Check (round is open OR match is postponed and allowed) -> 403 Forbidden
    const leagueMeta = {
      status: match.league_status,
      current_round: match.league_current_round,
      round_locks_json: match.round_locks_json
    };
    const isPostponedAllowed = match.league_status === 'active' && match.status === 'postponed';
    const isRoundOpen = match.league_status === 'active'
      && (isPostponedAllowed || (match.round === match.league_current_round && !isRoundLockedForLeague(leagueMeta, match.round)));

    if (!isRoundOpen && !req.isAdmin) {
      const lockCheck = checkRoundLocked(match.league_id, match.round);
      const pendingText = (lockCheck.pendingMatches || []).map(p => p.title).join(', ');
      const msg = `${match.round}-tur faol emas yoki yopilgan (Joriy faol tur: ${match.league_current_round}-tur).`;
      return res.status(403).json({
        success: false,
        code: 'ROUND_NOT_ACTIVE',
        locked: true,
        error: msg,
        message: msg,
        currentRound: match.league_current_round,
        matchRound: match.round,
        pending_matches: lockCheck.pendingMatches || [],
        pendingMatches: lockCheck.pendingMatches || [],
        pendingText
      });
    }

    // 3. Confirmed / Finished / Cancelled match cannot be edited by non-admin
    if ((match.status === 'finished' || match.status === 'confirmed' || match.status === 'cancelled') && !req.isAdmin) {
      return res.status(403).json({
        success: false,
        code: 'MATCH_CLOSED',
        message: 'Ushbu uchrashuv natijasi allaqachon tasdiqlangan yoki bekor qilingan.'
      });
    }

    // Daily 1-match / 24h limit has been intentionally removed so players can enter postponed & night matches freely.
    const uploaderParticipantId = isHome ? match.home_participant_id : match.away_participant_id;

    // If opponent already submitted, show exact message to non-admin
    if (match.status === 'submitted' && !req.isAdmin) {
      return res.status(400).json({
        success: false,
        message: 'Bu uchrashuv natijasi allaqachon kiritilgan',
        already_submitted: true,
        matchId: match.id,
        home_score: match.home_score,
        away_score: match.away_score,
        screenshot_url: match.screenshot_url
      });
    }

    // Mandatory screenshot check
    if (!screenshot_url) {
      return res.status(400).json({ success: false, message: 'O‘yin skrinshotini yuklash majburiy.' });
    }

    const hScore = parseInt(home_score, 10);
    const aScore = parseInt(away_score, 10);

    if (isNaN(hScore) || isNaN(aScore) || hScore < 0 || aScore < 0) {
      return res.status(400).json({ success: false, message: 'Hisob to‘g‘ri butun sonlarda kiritilishi shart.' });
    }

    // AI VAR Anti-Cheat Verification (SHA-256 duplicate + Gemini Vision, fail-open on API errors)
    let varResult = null;
    let loadedImg = null;
    if (!req.isAdmin) {
      try {
        loadedImg = await loadScreenshotBuffer(screenshot_url);
        if (loadedImg && loadedImg.buffer) {
          varResult = await verifyMatchScreenshot(loadedImg.buffer, hScore, aScore, {
            matchId,
            participantId: uploaderParticipantId,
            homeClub: match.home_club || match.home_name,
            awayClub: match.away_club || match.away_name,
            round: match.round,
            mimeType: loadedImg.mimeType
          });
        }
      } catch (varErr) {
        console.warn('⚠️ [AI VAR] Fail-open fallback on submit:', varErr.message);
      }
    }

    if (varResult && varResult.suspicious) {
      const varDisputeReason = `AI VAR (${varResult.reason}): ${varResult.details || 'Shubhali skrinshot aniqlandi.'}`;
      db.prepare(`
        UPDATE matches
        SET home_score = ?,
            away_score = ?,
            screenshot_url = ?,
            uploader_participant_id = ?,
            status = 'disputed',
            home_confirmed = 0,
            away_confirmed = 0,
            home_postpone_req = 0,
            away_postpone_req = 0,
            dispute_reason = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        hScore,
        aScore,
        screenshot_url,
        uploaderParticipantId,
        varDisputeReason,
        matchId
      );

      // Immediately alert all live admins with screenshot + AI VAR report
      notifyAdminsOfVarAlert(match, varResult, {
        homeScore: hScore,
        awayScore: aScore,
        screenshotUrl: screenshot_url,
        imageBuffer: loadedImg?.buffer || null
      }).catch(() => {});

      broadcastMatchEvent(matchId, {
        status: 'disputed',
        home_score: hScore,
        away_score: aScore,
        screenshot_url,
        reason: varDisputeReason
      });

      return res.json({
        success: true,
        varFlagged: true,
        varReason: varResult.reason,
        message: `AI VAR shubhali skrinshot aniqladi (${varResult.details || varResult.reason}). O‘yin tekshiruv uchun jonli adminga yuborildi.`,
        matchId,
        status: 'disputed'
      });
    }

    // Update match record
    db.prepare(`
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
      screenshot_url,
      uploaderParticipantId,
      isHome ? 1 : 0,
      isAway ? 1 : 0,
      matchId
    );

    const scoreText = `${hScore} - ${aScore}`;

    // Notify BOTH players via Telegram Bot
    const { notifyBothPlayersOfResult } = require('../services/botNotifier');
    await notifyBothPlayersOfResult(match, telegramId, scoreText, screenshot_url);

    // Broadcast to live Mini Apps
    broadcastMatchEvent(matchId, {
      status: 'submitted',
      home_score: hScore,
      away_score: aScore,
      screenshot_url
    });

    res.json({
      success: true,
      message: 'Natija kiritildi! Raqib tasdiqlashi uchun yuborildi.',
      matchId,
      status: 'submitted'
    });
  } catch (err) {
    console.error('Natijani saqlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
}

router.post('/submit/:id', requireAuth, handleSubmitMatchResult);

// 3. Opponent confirms match result
router.post('/confirm/:id', requireAuth, async (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    const telegramId = String(req.telegramUser?.id || '');

    const match = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg,
        l.code as league_code, l.name as league_name
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const isHome = match.home_tg === telegramId;
    const isAway = match.away_tg === telegramId;

    if (!isHome && !isAway && !req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Faqat uchrashuv ishtirokchisi tasdiqlay oladi.' });
    }

    if (match.status === 'finished') {
      return res.json({ success: true, bothConfirmed: true, message: 'Ushbu uchrashuv allaqachon tasdiqlangan va yakunlangan.', status: 'finished' });
    }

    let newHomeConfirmed = match.home_confirmed;
    let newAwayConfirmed = match.away_confirmed;

    if (req.isAdmin) {
      newHomeConfirmed = 1;
      newAwayConfirmed = 1;
    } else {
      if (isHome) newHomeConfirmed = 1;
      if (isAway) newAwayConfirmed = 1;
    }

    const bothConfirmed = (newHomeConfirmed === 1 && newAwayConfirmed === 1);

    if (bothConfirmed) {
      // Both participants confirmed! Finalize match, settle predictions, and update standings
      db.prepare(`
        UPDATE matches
        SET status = 'finished',
            home_confirmed = 1,
            away_confirmed = 1,
            dispute_reason = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(matchId);

      // Settle prediction points if table exists
      try {
        settlePredictions(matchId, match.home_score, match.away_score);
      } catch (e) { }

      // Reward both players' Trust Score (+2, resets missed_rounds_streak) for completing on time
      try {
        updateTrustScore(match.home_participant_id, 2, 'played_on_time');
        updateTrustScore(match.away_participant_id, 2, 'played_on_time');
      } catch (e) { }

      // Post-match UEFA Press Conference interview prompt if 5+ goals scored (non-blocking)
      try {
        const { maybeRequestPostMatchInterview } = require('../services/aiMediaService');
        maybeRequestPostMatchInterview({
          match,
          homeScore: match.home_score,
          awayScore: match.away_score,
          isPlayoff: false
        }).catch(() => {});
      } catch (e) { }

      // Notify BOTH players that result is officially confirmed (with club names)
      const { notifyResultConfirmed } = require('../services/botNotifier');
      const scoreText = `${match.home_score} : ${match.away_score}`;
      await notifyResultConfirmed(
        match.home_tg,
        match.away_tg,
        match.home_club || match.home_name,
        match.away_club || match.away_name,
        scoreText
      );

      // Broadcast match finished & standings update
      broadcastMatchEvent(matchId, {
        status: 'finished',
        home_score: match.home_score,
        away_score: match.away_score,
        home_confirmed: 1,
        away_confirmed: 1
      });
      broadcast({ type: 'standings_updated', leagueId: match.league_id });

      // Check round completion ONLY (NO auto-advance; Admin opens next round manually)
      const completionInfo = checkAndAdvanceRound(match.league_id);
      let successMsg = 'Ikkala o‘yinchi ham hisobni tasdiqladi! Natija rasman turnir jadvaliga qo‘shildi.';
      if (completionInfo?.roundCompleted) {
        successMsg += ` ${match.round}-turning barcha o‘yinlari yakunlandi!`;
      }

      return res.json({
        success: true,
        bothConfirmed: true,
        message: successMsg,
        matchId,
        status: 'finished',
        roundCompleted: Boolean(completionInfo?.roundCompleted),
        roundAdvanced: false,
        newRound: null
      });

    } else {
      // One player confirmed, waiting for the other. DO NOT update standings yet!
      db.prepare(`
        UPDATE matches
        SET status = 'submitted',
            home_confirmed = ?,
            away_confirmed = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(newHomeConfirmed, newAwayConfirmed, matchId);

      // Broadcast match event to update live UI without touching standings
      broadcastMatchEvent(matchId, {
        status: 'submitted',
        home_score: match.home_score,
        away_score: match.away_score,
        home_confirmed: newHomeConfirmed,
        away_confirmed: newAwayConfirmed
      });

      const pendingPlayerName = newHomeConfirmed === 0 ? match.home_name : match.away_name;
      return res.json({
        success: true,
        bothConfirmed: false,
        message: `Siz natijani tasdiqladingiz! Ikkinchi o‘yinchi (${pendingPlayerName}) tasdiqlashi kutilmoqda. Ikkala tomon tasdiqlagach natija turnir jadvaliga qo‘shiladi.`,
        matchId,
        status: 'submitted',
        home_confirmed: newHomeConfirmed,
        away_confirmed: newAwayConfirmed
      });
    }
  } catch (err) {
    console.error('Natijani tasdiqlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Opponent disputes result
router.post('/dispute/:id', requireAuth, async (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    const { reason } = req.body;
    const telegramId = String(req.telegramUser?.id || '');

    const match = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg,
        l.code as league_code, l.name as league_name
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const isHome = match.home_tg === telegramId;
    const isAway = match.away_tg === telegramId;

    if (!isHome && !isAway && !req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Faqat ishtirokchilar e\'tiroz bildira oladi.' });
    }

    const disputerClub = isHome ? (match.home_club || match.home_name) : (match.away_club || match.away_name);
    const disputeReason = reason || `${disputerClub} hisob yoki skrinshotga e'tiroz bildirdi.`;

    db.prepare(`
      UPDATE matches
      SET status = 'disputed',
          dispute_reason = ?,
          home_confirmed = 0,
          away_confirmed = 0,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(disputeReason, matchId);

    broadcastMatchEvent(matchId, {
      status: 'disputed',
      reason: disputeReason
    });

    try {
      const { notifyMatchDisputed } = require('../services/notificationsService');
      await notifyMatchDisputed(match, isHome, disputeReason);
    } catch (e) {}

    res.json({
      success: true,
      message: 'E\'tiroz qabul qilindi. Uchrashuv tekshiruv uchun adminga yuborildi.',
      matchId,
      status: 'disputed'
    });
  } catch (err) {
    console.error('Nizoni saqlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.settlePredictions = settlePredictions;
router.handleSubmitMatchResult = handleSubmitMatchResult;
module.exports = router;
