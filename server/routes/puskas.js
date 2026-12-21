const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { broadcast } = require('../services/websocket');
const { findUserParticipant } = require('../services/leagueHelper');
const { resolveClub } = require('../../data/clubs');
const { sendTelegramNotification, escapeHtml, createAppButton } = require('../services/botNotifier');
const { archiveMediaToTelegram } = require('../services/telegramMedia');
const { parseMp4DurationSec } = require('../services/videoDuration');
const { getUserLang } = require('../services/i18n');
const { evaluatePuskasGoalVideo } = require('../services/aiVarService');

const MAX_VIDEO_SIZE = 20 * 1024 * 1024; // 20MB (Telegram Bot API cloud archive limit)
const ALLOWED_VIDEO_MIMES = new Map([
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['video/quicktime', '.mov']
]);

if (!fs.existsSync(config.uploadDir)) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
}

function unlinkSafely(p) {
  try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
}

const puskasUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, config.uploadDir),
    filename: (req, file, cb) => {
      const rawId = String(req.telegramUser?.id || 'user').replace(/[^a-zA-Z0-9_-]/g, '');
      const ext = ALLOWED_VIDEO_MIMES.get((file.mimetype || '').toLowerCase()) || '.mp4';
      cb(null, `puskas_${rawId}_${Date.now()}${ext}`);
    }
  }),
  limits: { fileSize: MAX_VIDEO_SIZE },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_VIDEO_MIMES.has((file.mimetype || '').toLowerCase())) {
      return cb(new Error('Faqat MP4, WebM yoki MOV video fayllari qabul qilinadi.'));
    }
    cb(null, true);
  }
});

function handleVideoUpload(req, res, next) {
  puskasUpload.single('video')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, message: 'Video hajmi 20 MB dan oshmasligi kerak.' });
    }
    return res.status(400).json({ success: false, message: err.message || 'Video yuklashda xatolik.' });
  });
}

/**
 * GET /api/puskas
 * Returns approved Puskas goals (public, NEVER exposes telegram_id).
 */
router.get('/', (req, res) => {
  try {
    const telegramId = req.isAuthenticated ? String(req.telegramUser?.id || '') : '';
    const rows = db.prepare(`
      SELECT id, league_id, participant_id, player_name, club_id, club_name, title, video_url, duration_sec, status, votes_count, ai_rating, ai_comment, ai_is_valid, created_at
      FROM puskas_goals
      WHERE status = 'approved'
      ORDER BY votes_count DESC, id DESC
      LIMIT 40
    `).all();

    let votedIds = new Set();
    let myPending = [];
    if (telegramId) {
      const votes = db.prepare('SELECT goal_id FROM puskas_votes WHERE telegram_id = ?').all(telegramId);
      votedIds = new Set(votes.map(v => v.goal_id));
      myPending = db.prepare(`
        SELECT id, title, duration_sec, status, created_at
        FROM puskas_goals
        WHERE telegram_id = ? AND status = 'pending'
        ORDER BY id DESC
      `).all(telegramId);
    }

    const goals = rows.map(g => {
      const club = resolveClub(g.club_id, g.club_name);
      return {
        ...g,
        club_logo: club ? club.logo : null,
        club_badge_color: club ? club.color : '#19c9ff',
        has_voted: votedIds.has(g.id)
      };
    });

    res.json({
      success: true,
      goals,
      myPending
    });
  } catch (err) {
    console.error('Puskas gollarini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Puskas bo‘limini yuklashda xatolik.' });
  }
});

/**
 * POST /api/puskas/submit
 * Upload best goal video (max 20 seconds, replay footage) for admin approval.
 */
router.post('/submit', requireAuth, handleVideoUpload, async (req, res) => {
  const uploadedPath = req.file?.path || null;
  try {
    const telegramUser = req.telegramUser;
    const telegramId = String(telegramUser?.id || '');
    if (!telegramId || req.isAdminSession) {
      unlinkSafely(uploadedPath);
      return res.status(401).json({ success: false, message: 'Ilovani Telegram bot ichidan oching.' });
    }

    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Gol videosini yuklash shart (MP4/WebM, max 20 soniya).' });
    }

    const title = String(req.body?.title || '').trim();
    if (title.length < 3 || title.length > 80) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({ success: false, message: 'Gol nomi 3 dan 80 tagacha belgidan iborat bo‘lishi kerak.' });
    }

    const lang = getUserLang(db, telegramId);
    const rawDurationStr = req.body?.duration_sec;
    if (rawDurationStr === undefined || rawDurationStr === null || String(rawDurationStr).trim() === '') {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: lang === 'pt'
          ? 'A duração do vídeo é obrigatória (máximo 20 segundos).'
          : (lang === 'en'
            ? 'Video duration is required (maximum 20 seconds).'
            : "Video davomiyligi majburiy (maksimal 20 soniya)!")
      });
    }

    const clientDuration = Number(rawDurationStr);
    if (!Number.isFinite(clientDuration) || clientDuration <= 0 || clientDuration > 20.5) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: lang === 'pt'
          ? 'O vídeo do gol não pode ultrapassar 20 segundos!'
          : (lang === 'en'
            ? 'Goal video cannot exceed 20 seconds!'
            : "Gol videosi 20 soniyadan uzun bo'lishi mumkin emas!")
      });
    }

    // Server-side MP4/MOV `mvhd` atom inspection (prevents forged duration_sec)
    const inspectedSec = parseMp4DurationSec(uploadedPath);
    if (inspectedSec !== null && Number.isFinite(inspectedSec) && inspectedSec > 20.5) {
      unlinkSafely(uploadedPath);
      const secRounded = Math.round(inspectedSec);
      return res.status(400).json({
        success: false,
        message: lang === 'pt'
          ? `O vídeo do gol não pode ultrapassar 20 segundos! Seu vídeo tem ${secRounded}s.`
          : (lang === 'en'
            ? `Goal video cannot exceed 20 seconds! Your video is ${secRounded}s.`
            : `Gol videosi 20 soniyadan uzun bo'lishi mumkin emas! (Aniqlangan: ${secRounded} soniya)`)
      });
    }

    const authoritativeSec = (inspectedSec !== null && Number.isFinite(inspectedSec) && inspectedSec > 0)
      ? inspectedSec
      : clientDuration;
    const duration = Math.min(20, Math.max(1, Math.ceil(authoritativeSec)));

    const participant = findUserParticipant(telegramId);
    const playerName = participant?.player_name || telegramUser.first_name || telegramUser.username || 'O‘yinchi';
    const clubId = participant?.club_id || null;
    const clubName = participant?.club_name || '';

    // AI Puskas Expert: inspect 3 frames (25/50/75%) via ffmpeg + Gemini Vision BEFORE archiving deletes temp file (fail-open!)
    let aiEval = { evaluated: false, isEfootballGoal: true, aiRating: null, aiComment: null, rejectAdvice: '' };
    try {
      aiEval = await evaluatePuskasGoalVideo(uploadedPath, {
        title,
        playerName,
        clubName,
        durationSec: duration,
        mimeType: req.file.mimetype || 'video/mp4'
      });
    } catch (evalErr) {
      console.warn('⚠️ [PuskasAI] Fail-open warning:', evalErr.message);
    }

    const archived = await archiveMediaToTelegram(uploadedPath, {
      type: 'video',
      caption: `🎬 <b>Puskas Goli</b>\n👤 ${escapeHtml(playerName)}${clubName ? ` (${escapeHtml(clubName)})` : ''}\n⚽ ${escapeHtml(title)} (${duration}s)`,
      fallbackUrl: `/uploads/${req.file.filename}`
    });
    const videoUrl = archived.url;

    const aiIsValidInt = aiEval.evaluated ? (aiEval.isEfootballGoal ? 1 : 0) : null;
    const info = db.prepare(`
      INSERT INTO puskas_goals (
        league_id, participant_id, telegram_id, player_name, club_id, club_name, title, video_url, duration_sec, status, ai_rating, ai_comment, ai_is_valid
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
    `).run(
      participant?.league_id || null,
      participant?.id || null,
      telegramId,
      playerName,
      clubId,
      clubName,
      title,
      videoUrl,
      duration,
      aiEval.aiRating || null,
      aiEval.aiComment || null,
      aiIsValidInt
    );

    const created = db.prepare(
      'SELECT id, player_name, club_id, club_name, title, video_url, duration_sec, status, votes_count, ai_rating, ai_comment, ai_is_valid, created_at FROM puskas_goals WHERE id = ?'
    ).get(info.lastInsertRowid);

    broadcast({ type: 'puskas_submitted', goalId: created.id });

    if (config.adminId && config.adminId.length > 0) {
      let aiBlock = '';
      if (aiEval.evaluated) {
        if (!aiEval.isEfootballGoal) {
          aiBlock = `\n🚨 <b>AI Ekspert OGOHLANTIRISH (Rad etish tavsiya etiladi):</b> ${escapeHtml(aiEval.rejectAdvice || aiEval.aiComment || 'Haqiqiy eFootball goli emas!')}\n`;
        } else if (aiEval.aiRating) {
          aiBlock = `\n⭐ <b>AI Ekspert bahosi:</b> ${escapeHtml(aiEval.aiRating)}${aiEval.aiComment ? ` — ${escapeHtml(aiEval.aiComment)}` : ''}\n`;
        }
      }
      const msg = `🎬 <b>Yangi Puskas goli yuklandi! (#${created.id})</b>\n\n` +
        `👤 O‘yinchi: <b>${escapeHtml(playerName)}</b>${clubName ? ` (${escapeHtml(clubName)})` : ''}\n` +
        `⚽ Sarlavha: <b>${escapeHtml(title)}</b> (${duration}s)${aiBlock}\n` +
        `Admin Panel → VIP va Taqdirlash bo‘limidan tasdiqlashingiz mumkin.`;
      const markup = { inline_keyboard: [[createAppButton('⚙️ Admin panelda ko‘rish', `${config.miniAppUrl}?tab=admin`)]] };
      for (const aId of config.adminId) {
        sendTelegramNotification(aId, msg, markup).catch(() => {});
      }
    }

    res.json({
      success: true,
      goal: created,
      message: 'Puskas golingiz yuklandi! Admin tasdiqlagach barcha ishtirokchilarga ko‘rinadi.'
    });
  } catch (err) {
    unlinkSafely(uploadedPath);
    console.error('Puskas video yuklashda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

/**
 * POST /api/puskas/:id/vote
 * Toggle/cast vote for an approved Puskas goal.
 */
router.post('/:id/vote', requireAuth, (req, res) => {
  try {
    const goalId = parseInt(req.params.id, 10);
    const telegramId = String(req.telegramUser?.id || '');
    const goal = db.prepare("SELECT * FROM puskas_goals WHERE id = ? AND status = 'approved'").get(goalId);
    if (!goal) {
      return res.status(404).json({ success: false, message: 'Gol topilmadi.' });
    }

    const existing = db.prepare('SELECT id FROM puskas_votes WHERE goal_id = ? AND telegram_id = ?').get(goalId, telegramId);
    let voted = false;
    const tx = db.transaction(() => {
      if (existing) {
        db.prepare('DELETE FROM puskas_votes WHERE id = ?').run(existing.id);
        voted = false;
      } else {
        db.prepare('INSERT INTO puskas_votes (goal_id, telegram_id) VALUES (?, ?)').run(goalId, telegramId);
        voted = true;
      }
      const cnt = db.prepare('SELECT COUNT(*) as c FROM puskas_votes WHERE goal_id = ?').get(goalId).c;
      db.prepare('UPDATE puskas_goals SET votes_count = ? WHERE id = ?').run(cnt, goalId);
    });
    tx();

    const updated = db.prepare('SELECT votes_count FROM puskas_goals WHERE id = ?').get(goalId);
    broadcast({ type: 'puskas_updated', goalId });

    res.json({
      success: true,
      voted,
      votes_count: updated.votes_count,
      message: voted ? 'Ovozingiz qabul qilindi!' : 'Ovozingiz qaytarib olindi.'
    });
  } catch (err) {
    console.error('Puskas ovoz berishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

module.exports = router;
