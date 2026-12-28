const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const config = require('../config');
const { broadcast } = require('../services/websocket');
const { archiveMediaToTelegram } = require('../services/telegramMedia');
const { escapeHtml } = require('../services/botNotifier');
const {
  getPlayoffBracket,
  generatePlayoffBracket,
  advancePlayoffMatch,
  resetPlayoffBracket,
  normalizePlayoffType
} = require('../services/playoffService');
const {
  notifyPlayoffBracketDraw,
  deletePlayoffDrawMessages,
  notifyPlayoffDrawCancelled
} = require('../services/notificationsService');

const MAX_SCREENSHOT_SIZE = 6 * 1024 * 1024;
const ALLOWED_MIMES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp']
]);

if (!fs.existsSync(config.uploadDir)) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
}

function unlinkSafely(p) {
  try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
}

function hasValidImageMagicBytes(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    if (bytesRead < 12) return false;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
    if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return true;
    return false;
  } catch (e) {
    return false;
  }
}

const bracketUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, config.uploadDir),
    filename: (req, file, cb) => {
      const rawId = String(req.telegramUser?.id || 'admin').replace(/[^a-zA-Z0-9_-]/g, '');
      const ext = ALLOWED_MIMES.get((file.mimetype || '').toLowerCase()) || '.jpg';
      cb(null, `playoff_admin_${rawId}_${Date.now()}${ext}`);
    }
  }),
  limits: { fileSize: MAX_SCREENSHOT_SIZE },
  fileFilter: (req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    if (!ALLOWED_MIMES.has(mime)) {
      return cb(new Error('Faqat rasm fayllari (JPG, PNG, WebP) qabul qilinadi.'));
    }
    cb(null, true);
  }
});

function handleOptionalScreenshot(req, res, next) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.includes('multipart/form-data')) return next();
  bracketUpload.single('screenshot')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, message: 'Skrinshot hajmi 6 MB dan oshmasligi kerak.' });
    }
    return res.status(400).json({ success: false, message: err.message || 'Skrinshot yuklashda xatolik.' });
  });
}

/**
 * GET /api/brackets/:type ('UCL' | 'CHALLENGE')
 * Alias/standard endpoint for full-screen UEFA Road-to-Final bracket.
 */
router.get('/:type', (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      return res.status(400).json({ success: false, message: "Bracket turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak." });
    }
    res.json(getPlayoffBracket(type));
  } catch (err) {
    console.error('Bracket olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Setkani yuklashda xatolik.' });
  }
});

/**
 * PATCH /api/brackets/:type ('UCL' | 'CHALLENGE')
 * Admin-only: Advance/edit a match winner, score & optional screenshot (JSON or multipart/form-data).
 */
router.patch('/:type', handleOptionalScreenshot, async (req, res) => {
  const uploadedPath = req.file?.path || null;
  try {
    if (!req.isAdmin) {
      unlinkSafely(uploadedPath);
      return res.status(403).json({
        success: false,
        message: 'Ruxsat berilmagan. Ushbu amal faqat tasdiqlangan liga adminlari uchun.'
      });
    }

    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({ success: false, message: "Bracket turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak." });
    }

    if (req.body?.action === 'reset') {
      unlinkSafely(uploadedPath);
      const delRes = await deletePlayoffDrawMessages(type);
      const resetRes = resetPlayoffBracket(type);
      let cancelRes = null;
      if (req.body?.sendCancelNotice === true) {
        cancelRes = await notifyPlayoffDrawCancelled(type);
      }
      broadcast({ type: 'playoffs_updated', playoffType: type });
      return res.json({
        success: true,
        type,
        deletedMessages: delRes.deletedCount,
        totalTrackedMessages: delRes.total,
        cancelNoticeSent: Boolean(req.body?.sendCancelNotice),
        cancelNoticeCount: cancelRes?.sent || 0,
        bracket: resetRes.bracket,
        message: `${resetRes.bracket.title} qur'asi tozalandi (${delRes.deletedCount} ta SMS o'chirildi).`
      });
    }

    if (req.body?.action === 'generate') {
      unlinkSafely(uploadedPath);
      const randomize = Boolean(req.body?.randomize);
      const { bracket, teamsCount } = generatePlayoffBracket(type, { randomize });
      broadcast({ type: 'playoffs_updated', playoffType: bracket.type });
      notifyPlayoffBracketDraw(bracket).catch(e => console.error('Playoff bracket draw notif error:', e.message));
      return res.json({
        success: true,
        teamsCount,
        bracket,
        message: `${bracket.title} pley-off setkasi (${teamsCount} ta jamoa) UEFA qoidasi bo‘yicha tuzildi.`
      });
    }

    let screenshotUrl = req.body?.screenshot_url || null;
    if (uploadedPath) {
      if (!hasValidImageMagicBytes(uploadedPath)) {
        unlinkSafely(uploadedPath);
        return res.status(400).json({ success: false, message: 'Yuklangan fayl haqiqiy rasm emas.' });
      }
      const archived = await archiveMediaToTelegram(uploadedPath, {
        type: 'photo',
        caption: `📸 <b>${type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi'}</b> • ${escapeHtml(req.body?.match_id || 'Pley-off')} (${escapeHtml(req.body?.home_score ?? '-')}:${escapeHtml(req.body?.away_score ?? '-')})`,
        fallbackUrl: `/uploads/${req.file.filename}`
      });
      screenshotUrl = archived.url;
    }

    const { bracket, winner, nextStage, finalCompleted } = advancePlayoffMatch(type, {
      ...(req.body || {}),
      screenshot_url: screenshotUrl
    });
    broadcast({ type: 'playoffs_updated', playoffType: bracket.type });
    broadcast({ type: 'cups_updated', cupType: bracket.type.toLowerCase() });
    res.json({
      success: true,
      bracket,
      winner,
      nextStage,
      finalCompleted: Boolean(finalCompleted),
      message: nextStage === 'CHAMPION'
        ? `${winner.club_name} (${winner.player_name}) — ${bracket.title} CHEMPIONI!`
        : `${winner.club_name} keyingi bosqichga o‘tkazildi.`
    });
  } catch (err) {
    unlinkSafely(uploadedPath);
    const status = err.statusCode || 500;
    console.error('Bracket yangilashda xatolik:', err);
    res.status(status).json({ success: false, message: err.message || 'Setkani yangilashda xatolik.' });
  }
});

module.exports = router;
