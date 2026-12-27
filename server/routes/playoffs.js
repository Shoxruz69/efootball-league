const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const db = require('../db');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { broadcast } = require('../services/websocket');
const { archiveMediaToTelegram } = require('../services/telegramMedia');
const { sendTelegramNotification, createAppButton, escapeHtml } = require('../services/botNotifier');
const {
  STAGE_LABELS_UZ,
  getPlayoffBracket,
  getPlayoffRoundsForBracket,
  normalizePlayoffType,
  submitPlayoffMatchResult,
  confirmPlayoffMatchResult,
  disputePlayoffMatchResult
} = require('../services/playoffService');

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

const playoffUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, config.uploadDir),
    filename: (req, file, cb) => {
      const rawId = String(req.telegramUser?.id || 'admin').replace(/[^a-zA-Z0-9_-]/g, '');
      const ext = ALLOWED_MIMES.get((file.mimetype || '').toLowerCase()) || '.jpg';
      cb(null, `playoff_${rawId}_${Date.now()}${ext}`);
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
  playoffUpload.single('screenshot')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, message: 'Skrinshot hajmi 6 MB dan oshmasligi kerak.' });
    }
    return res.status(400).json({ success: false, message: err.message || 'Skrinshot yuklashda xatolik.' });
  });
}

/**
 * GET /api/playoffs/:type
 * - Default (Bracket view / Setka): returns full UEFA symmetric Road-to-Final bracket for everyone + `rounds` metadata.
 * - `?scope=matches` (O'yinlar tab): for NON-ADMIN users, strictly returns ONLY the caller's own matches!
 *   Admins (`req.isAdmin`) see all matches across all stages.
 */
router.get('/:type', (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      return res.status(400).json({
        success: false,
        message: "Pley-off turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak."
      });
    }
    const data = getPlayoffBracket(type);
    const rounds = getPlayoffRoundsForBracket(type, data.season);
    const roundsByKey = {};
    rounds.forEach((r) => {
      roundsByKey[r.round_key] = r;
      roundsByKey[r.stage] = r;
    });

    let myParticipantIds = [];
    if (req.telegramUser?.id && !req.isAdminSession) {
      const tg = String(req.telegramUser.id).trim();
      const rows = db.prepare("SELECT id FROM participants WHERE telegram_id = ? AND status != 'removed'").all(tg);
      myParticipantIds = rows.map(r => Number(r.id)).filter(Number.isFinite);
    }

    const mySet = new Set(myParticipantIds);
    const isMatchMine = (m) => Boolean(
      m && (
        (m.home && !m.home.is_tbd && mySet.has(Number(m.home.participant_id))) ||
        (m.away && !m.away.is_tbd && mySet.has(Number(m.away.participant_id)))
      )
    );

    const allStageMatches = [
      ...(Array.isArray(data.R16) ? data.R16 : []),
      ...(Array.isArray(data.QF) ? data.QF : []),
      ...(Array.isArray(data.SF) ? data.SF : []),
      ...(data.FINAL ? [data.FINAL] : [])
    ];
    const isParticipantInTournament = Boolean(req.isAdmin || allStageMatches.some(isMatchMine));

    const scopeMatchesOnly = String(req.query.scope || '').toLowerCase() === 'matches';
    if (scopeMatchesOnly && !req.isAdmin) {
      const filteredR16 = (Array.isArray(data.R16) ? data.R16 : []).filter(isMatchMine);
      const filteredQF = (Array.isArray(data.QF) ? data.QF : []).filter(isMatchMine);
      const filteredSF = (Array.isArray(data.SF) ? data.SF : []).filter(isMatchMine);
      const filteredFinal = data.FINAL && isMatchMine(data.FINAL) ? data.FINAL : null;
      const filteredById = {};
      [...filteredR16, ...filteredQF, ...filteredSF, ...(filteredFinal ? [filteredFinal] : [])].forEach((m) => {
        if (m && m.id) filteredById[m.id] = m;
      });
      return res.json({
        ...data,
        R16: filteredR16,
        QF: filteredQF,
        SF: filteredSF,
        FINAL: filteredFinal,
        matchesById: filteredById,
        restrictedView: true,
        isParticipantInTournament,
        myParticipantIds,
        rounds,
        roundsByKey
      });
    }

    res.json({
      ...data,
      restrictedView: false,
      isParticipantInTournament,
      myParticipantIds,
      rounds,
      roundsByKey
    });
  } catch (err) {
    console.error('Pley-off setkasini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Pley-off setkasini yuklashda xatolik.' });
  }
});

/**
 * POST /api/playoffs/:type/submit-result
 * Player submits score (+ penalty_winner if draw + screenshot). Sets awaiting_confirmation & notifies opponent.
 * Admin submits -> immediately confirms & advances bracket.
 */
router.post('/:type/submit-result', requireAuth, handleOptionalScreenshot, async (req, res) => {
  const uploadedPath = req.file?.path || null;
  try {
    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({ success: false, message: "Noto'g'ri pley-off turi." });
    }

    const match_id = String(req.body?.match_id || '').trim();
    const home_score = req.body?.home_score;
    const away_score = req.body?.away_score;
    const penalty_winner = req.body?.penalty_winner || null;

    if (!match_id) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({ success: false, message: 'match_id ko‘rsatilishi shart.' });
    }

    let screenshotUrl = null;
    if (uploadedPath) {
      if (!hasValidImageMagicBytes(uploadedPath)) {
        unlinkSafely(uploadedPath);
        return res.status(400).json({ success: false, message: 'Yuklangan fayl haqiqiy rasm emas.' });
      }
      const archived = await archiveMediaToTelegram(uploadedPath, {
        type: 'photo',
        caption: `📸 <b>${type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi'}</b> • ${escapeHtml(match_id)} (${escapeHtml(home_score)}:${escapeHtml(away_score)})`,
        fallbackUrl: `/uploads/${req.file.filename}`
      });
      screenshotUrl = archived.url;
    } else if (!req.isAdmin) {
      return res.status(400).json({ success: false, message: 'Natija bilan birga o‘yin skrinshotini yuklash shart.' });
    }

    const callerTg = req.telegramUser?.id ? String(req.telegramUser.id).trim() : null;
    const result = submitPlayoffMatchResult(type, {
      match_id,
      home_score,
      away_score,
      penalty_winner,
      screenshot_url: screenshotUrl,
      callerTelegramId: callerTg,
      isAdmin: Boolean(req.isAdmin)
    });

    broadcast({ type: 'playoffs_updated', playoffType: type });

    if (result.immediate) {
      return res.json({
        success: true,
        immediate: true,
        bracket: result.bracket,
        winner: result.winner,
        finalCompleted: Boolean(result.finalCompleted),
        message: `${result.winner.club_name} g'olib sifatida tasdiqlandi va keyingi bosqichga o'tdi!`
      });
    }

    // Notify opponent to confirm submitted playoff score
    if (result.opponentTelegramId && /^\d+$/.test(result.opponentTelegramId)) {
      const m = result.match;
      const cupIcon = type === 'CHALLENGE' ? '🛡️' : '🏆';
      const cupName = type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi';
      const stageLbl = STAGE_LABELS_UZ[m.stage] || m.label || m.stage;
      const penNote = m.submitted_penalty_winner
        ? `\n🎯 Penaltilar g'olibi: <b>${escapeHtml(m[m.submitted_penalty_winner]?.club_name || '')}</b>`
        : '';
      const msg =
        `${cupIcon} <b>${escapeHtml(cupName)} • ${escapeHtml(stageLbl)}</b>\n\n` +
        `📸 Raqibingiz natija yukladi:\n` +
        `<b>${escapeHtml(m.home?.club_name || '')} ${m.submitted_home_score} : ${m.submitted_away_score} ${escapeHtml(m.away?.club_name || '')}</b>${penNote}\n\n` +
        `Iltimos, Mini App → <b>O'yinlar</b> bo'limidan natijani tasdiqlang yoki e'tiroz bildiring.`;
      sendTelegramNotification(result.opponentTelegramId, msg, {
        inline_keyboard: [[createAppButton('✅ Tasdiqlash / Ko‘rish', `${config.miniAppUrl}?view=matches`)]]
      }).catch(() => {});
    }

    res.json({
      success: true,
      immediate: false,
      bracket: result.bracket,
      match: result.match,
      message: "Natija va skrinshot yuborildi! Raqib tasdiqlashi kutilmoqda."
    });
  } catch (err) {
    unlinkSafely(uploadedPath);
    const status = err.statusCode || 500;
    res.status(status).json({ success: false, message: err.message || 'Natija yuklashda xatolik.' });
  }
});

/**
 * POST /api/playoffs/:type/confirm-result
 * Opponent (or Admin) confirms submitted playoff result -> automatically advances bracket & triggers Final awards if FINAL.
 */
router.post('/:type/confirm-result', requireAuth, (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    const match_id = String(req.body?.match_id || '').trim();
    if (!type || !match_id) {
      return res.status(400).json({ success: false, message: 'match_id ko‘rsatilishi shart.' });
    }

    const callerTg = req.telegramUser?.id ? String(req.telegramUser.id).trim() : null;
    const result = confirmPlayoffMatchResult(type, {
      match_id,
      callerTelegramId: callerTg,
      isAdmin: Boolean(req.isAdmin)
    });

    broadcast({ type: 'playoffs_updated', playoffType: type });
    broadcast({ type: 'cups_updated', cupType: type.toLowerCase() });

    res.json({
      success: true,
      bracket: result.bracket,
      winner: result.winner,
      nextStage: result.nextStage,
      finalCompleted: Boolean(result.finalCompleted),
      message: result.finalCompleted
        ? `Final tasdiqlandi! ${result.winner.club_name} chempion bo'ldi!`
        : `Natija tasdiqlandi! ${result.winner.club_name} keyingi bosqichga o'tdi.`
    });
  } catch (err) {
    const status = err.statusCode || 500;
    res.status(status).json({ success: false, message: err.message || 'Tasdiqlashda xatolik.' });
  }
});

/**
 * POST /api/playoffs/:type/dispute-result
 * Opponent disputes submitted playoff result -> marks disputed & alerts admins via Telegram bot.
 */
router.post('/:type/dispute-result', requireAuth, (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    const match_id = String(req.body?.match_id || '').trim();
    const reason = String(req.body?.reason || '').trim();
    if (!type || !match_id) {
      return res.status(400).json({ success: false, message: 'match_id ko‘rsatilishi shart.' });
    }

    const callerTg = req.telegramUser?.id ? String(req.telegramUser.id).trim() : null;
    const result = disputePlayoffMatchResult(type, {
      match_id,
      reason,
      callerTelegramId: callerTg,
      isAdmin: Boolean(req.isAdmin)
    });

    broadcast({ type: 'playoffs_updated', playoffType: type });

    // Alert all admins via Telegram bot
    const m = result.match;
    const cupName = type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi';
    const stageLbl = STAGE_LABELS_UZ[m.stage] || m.label || m.stage;
    const adminMsg =
      `⚠️ <b>Pley-off natijasiga e'tiroz!</b>\n\n` +
      `🏆 Turnir: <b>${escapeHtml(cupName)} • ${escapeHtml(stageLbl)}</b>\n` +
      `⚽ Juftlik: <b>${escapeHtml(m.home?.club_name || '')} ${m.submitted_home_score ?? '-'}:${m.submitted_away_score ?? '-'} ${escapeHtml(m.away?.club_name || '')}</b>\n` +
      `📝 Sabab: ${escapeHtml(result.reason)}`;
    for (const aId of (config.adminId || [])) {
      if (/^\d+$/.test(String(aId))) {
        sendTelegramNotification(String(aId), adminMsg, {
          inline_keyboard: [[createAppButton('⚙️ Admin Panel', `${config.miniAppUrl}?tab=admin`)]]
        }).catch(() => {});
      }
    }

    res.json({
      success: true,
      bracket: result.bracket,
      match: result.match,
      message: "E'tiroz adminga yuborildi. Admin ko'rib chiqib yakuniy qaror chiqaradi."
    });
  } catch (err) {
    const status = err.statusCode || 500;
    res.status(status).json({ success: false, message: err.message || "E'tiroz yuborishda xatolik." });
  }
});

module.exports = router;
