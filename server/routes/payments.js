const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { broadcast } = require('../services/websocket');
const { getPaymentConfig } = require('../services/paymentService');
const { notifyAdminsOfPaymentRequest, escapeHtml } = require('../services/botNotifier');
const { archiveMediaToTelegram } = require('../services/telegramMedia');
const { resolveLeague, listActiveDivisions, findGlobalClubHolder } = require('../services/leagueHelper');
const { getPremiereState } = require('../services/premiereService');
const { getClubById } = require('../../data/clubs');

const MAX_RECEIPT_SIZE = 5 * 1024 * 1024; // 5MB
const ALLOWED_MIMES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp']
]);

// Ensure uploads directory exists
if (!fs.existsSync(config.uploadDir)) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
}

function unlinkSafely(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (e) {}
}

/**
 * Verify image magic bytes (JPEG, PNG, WebP) so spoofed files cannot be saved as receipts.
 */
function hasValidImageMagicBytes(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    if (bytesRead < 12) return false;

    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return true;
    // WebP: RIFF....WEBP
    if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return true;

    return false;
  } catch (e) {
    return false;
  }
}

const receiptStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.uploadDir),
  filename: (req, file, cb) => {
    const rawId = String(req.telegramUser?.id || 'user').replace(/[^a-zA-Z0-9_-]/g, '');
    const safeExt = ALLOWED_MIMES.get((file.mimetype || '').toLowerCase()) || '.jpg';
    cb(null, `receipt_${rawId}_${Date.now()}${safeExt}`);
  }
});

const uploadReceipt = multer({
  storage: receiptStorage,
  limits: { fileSize: MAX_RECEIPT_SIZE },
  fileFilter: (req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    if (!ALLOWED_MIMES.has(mime)) {
      return cb(new Error('Faqat rasm fayllari (JPEG, PNG, WebP) qabul qilinadi.'));
    }
    cb(null, true);
  }
});

function handleReceiptUpload(req, res, next) {
  uploadReceipt.single('receipt')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        success: false,
        message: 'Chek rasmi hajmi 5 MB dan oshmasligi kerak.'
      });
    }
    return res.status(400).json({
      success: false,
      message: err.message || 'Chek rasmini yuklashda xatolik.'
    });
  });
}

function getCurrentLeague(codeOrId = null) {
  return resolveLeague(codeOrId || 'A');
}

/**
 * GET /api/payments/info
 * Returns payment card numbers, amounts (20 000 so'm / 150 KGS), paid_entry_enabled flag, and current user's status.
 */
router.get('/info', requireAuth, (req, res) => {
  try {
    const telegramId = String(req.telegramUser?.id || '');
    const league = getCurrentLeague(req.query.league || req.query.code);

    if (!league) {
      return res.status(404).json({
        success: false,
        message: 'Faol liga topilmadi.'
      });
    }

    const paymentConfig = getPaymentConfig(league);
    const activeCount = db.prepare(
      "SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'active'"
    ).get(league.id).count;

    const participant = db.prepare(`
      SELECT id, league_id, player_name, username, club_id, club_name, status, waitlist_order
      FROM participants
      WHERE telegram_id = ? AND status != 'removed'
      ORDER BY id DESC
      LIMIT 1
    `).get(telegramId);

    const latestPayment = db.prepare(`
      SELECT id, league_id, nickname, club_id, request_type, currency, amount, receipt_url, status, reject_reason, created_at, reviewed_at
      FROM payment_requests
      WHERE telegram_id = ? AND request_type = 'entry'
      ORDER BY id DESC
      LIMIT 1
    `).get(telegramId);

    let status = 'none';
    if (participant) {
      status = 'approved';
    } else if (latestPayment) {
      status = latestPayment.status;
    }

    const premiere = getPremiereState(telegramId, { isAdmin: Boolean(req.isAdmin) });

    res.json({
      success: true,
      divisions: listActiveDivisions(),
      league: {
        id: league.id,
        code: (league.code || 'A').toUpperCase(),
        name: league.name,
        season: league.season,
        status: league.status,
        registration_open: league.registration_open !== 0,
        paid_entry_enabled: league.paid_entry_enabled === 1,
        participant_limit: league.participant_limit,
        active_count: activeCount,
        is_full: activeCount >= league.participant_limit
      },
      fees: paymentConfig.fees,
      status,
      reject_reason: status === 'rejected' ? (latestPayment?.reject_reason || null) : null,
      payment: latestPayment || null,
      isRegistered: Boolean(participant),
      participant: participant || null,
      premiere,
      isFreeChampion: premiere.isFreeChampion
    });
  } catch (err) {
    console.error("To'lov ma'lumotlarini olishda xatolik:", err);
    res.status(500).json({ success: false, message: "Server xatoligi yuz berdi." });
  }
});

/**
 * POST /api/payments/submit
 * multipart/form-data: nickname, currency ('UZS'|'KGS'), receipt (image <= 5MB)
 */
router.post('/submit', requireAuth, handleReceiptUpload, async (req, res) => {
  const uploadedPath = req.file?.path || null;

  try {
    const telegramUser = req.telegramUser;
    const telegramId = String(telegramUser?.id || '');

    if (!telegramId || req.isAdminSession) {
      unlinkSafely(uploadedPath);
      return res.status(401).json({
        success: false,
        message: 'Chek yuborish uchun ilovani Telegram bot ichidan oching.'
      });
    }

    const requestedCode = req.body?.league_code || req.body?.league || 'A';
    const league = getCurrentLeague(requestedCode);
    if (!league || league.status === 'completed') {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: "Hozirda qo'shilish uchun faol turnir mavjud emas."
      });
    }

    if (league.registration_open === 0 && !req.isAdmin) {
      unlinkSafely(uploadedPath);
      return res.status(403).json({
        success: false,
        message: "Hozircha ro'yxatdan o'tish admin tomonidan yopilgan."
      });
    }

    // Strict server-time Premiere gate (VIP opens 24h early & still pays entry fee; non-VIP blocked until public open)
    const premiere = getPremiereState(telegramId, { isAdmin: Boolean(req.isAdmin) });
    if (premiere.enabled && !premiere.canRegister) {
      unlinkSafely(uploadedPath);
      return res.status(403).json({
        success: false,
        code: 'PREMIERE_LOCKED',
        phase: premiere.phase,
        serverNowMs: premiere.serverNowMs,
        vipOpenMs: premiere.vipOpenMs,
        publicOpenMs: premiere.publicOpenMs,
        message: 'Yangi mavsum hali ochilmadi. Ochilish vaqtini kuting!'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "To'lov cheki rasmini yuklash shart."
      });
    }

    if (!hasValidImageMagicBytes(uploadedPath)) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: 'Yuklangan fayl haqiqiy rasm (JPEG, PNG yoki WebP) emas.'
      });
    }

    const nickname = String(req.body?.nickname || '').trim();
    if (nickname.length < 2 || nickname.length > 24) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: "Nickname 2 dan 24 tagacha belgidan iborat bo'lishi kerak."
      });
    }

    const currency = String(req.body?.currency || '').trim().toUpperCase();
    if (currency !== 'UZS' && currency !== 'KGS') {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: "Valyuta faqat UZS yoki KGS bo'lishi kerak."
      });
    }

    // Already registered check
    const existingParticipant = db.prepare(`
      SELECT id, player_name, status, waitlist_order
      FROM participants
      WHERE league_id = ? AND telegram_id = ? AND status != 'removed'
      LIMIT 1
    `).get(league.id, telegramId);

    if (existingParticipant) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: existingParticipant.status === 'waitlist'
          ? `Siz allaqachon kutish ro'yxatidasiz (#${existingParticipant.waitlist_order}).`
          : `Siz allaqachon "${existingParticipant.player_name}" nickname'i bilan turnirda qatnashyapsiz.`
      });
    }

    // Already pending check
    const existingPending = db.prepare(`
      SELECT id FROM payment_requests
      WHERE league_id = ? AND telegram_id = ? AND status = 'pending'
      LIMIT 1
    `).get(league.id, telegramId);

    if (existingPending) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: "Sizning chekingiz allaqachon tekshiruvda. Admin tasdiqlashini kuting."
      });
    }

    // Duplicate nickname check across active/waitlist participants and other pending payment requests
    const takenByParticipant = db.prepare(`
      SELECT id FROM participants
      WHERE league_id = ? AND status != 'removed' AND LOWER(TRIM(player_name)) = LOWER(?)
      LIMIT 1
    `).get(league.id, nickname);

    const takenByPending = db.prepare(`
      SELECT id FROM payment_requests
      WHERE league_id = ? AND status = 'pending' AND telegram_id != ? AND LOWER(TRIM(nickname)) = LOWER(?)
      LIMIT 1
    `).get(league.id, telegramId, nickname);

    if (takenByParticipant || takenByPending) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: 'Bu nickname band, boshqa nickname tanlang.'
      });
    }

    const clubIdRaw = req.body?.club_id ? String(req.body.club_id).trim() : null;
    const chosenClub = clubIdRaw ? getClubById(clubIdRaw) : null;
    if (clubIdRaw && !chosenClub) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri klub tanlandi.' });
    }
    if (chosenClub) {
      const clubHolder = findGlobalClubHolder(chosenClub.id);
      if (clubHolder) {
        unlinkSafely(uploadedPath);
        return res.status(409).json({
          success: false,
          code: 'CLUB_TAKEN',
          takenBy: clubHolder.player_name,
          takenInLeague: clubHolder.league_code,
          clubName: chosenClub.name,
          message: `Bu klub band (${clubHolder.league_code} Liga)! Uni ${clubHolder.player_name} tanlagan — boshqa klub tanlang.`
        });
      }
    }

    const paymentConfig = getPaymentConfig(league);
    const feeObj = paymentConfig.fees[currency];
    const amount = feeObj.amount;
    const archived = await archiveMediaToTelegram(uploadedPath, {
      type: 'photo',
      caption: `💳 <b>To‘lov cheki</b> • ${escapeHtml(nickname)} (${amount} ${escapeHtml(currency)})`,
      fallbackUrl: `/uploads/${req.file.filename}`
    });
    const receiptUrl = archived.url;

    const info = db.prepare(`
      INSERT INTO payment_requests (
        league_id, telegram_id, username, nickname, club_id, request_type, currency, amount, receipt_url, status
      ) VALUES (?, ?, ?, ?, ?, 'entry', ?, ?, ?, 'pending')
    `).run(
      league.id,
      telegramId,
      telegramUser.username || null,
      nickname,
      chosenClub ? chosenClub.id : null,
      currency,
      amount,
      receiptUrl
    );

    const created = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(info.lastInsertRowid);

    broadcast({
      type: 'payment_submitted',
      leagueId: league.id,
      paymentId: created.id
    });

    // Notify admins via Telegram bot (non-blocking so user gets instant feedback)
    notifyAdminsOfPaymentRequest(created, league).catch((err) => {
      console.warn("Adminga to'lov xabari yuborishda ogohlantirish:", err?.message || err);
    });

    res.json({
      success: true,
      status: 'pending',
      payment: {
        id: created.id,
        league_id: created.league_id,
        nickname: created.nickname,
        currency: created.currency,
        amount: created.amount,
        receipt_url: created.receipt_url,
        status: created.status,
        reject_reason: created.reject_reason,
        created_at: created.created_at
      },
      message: "Chek muvaffaqiyatli yuborildi! Admin tasdiqlashi kutilmoqda."
    });
  } catch (err) {
    unlinkSafely(uploadedPath);
    console.error("To'lov chekini yuborishda xatolik:", err);
    res.status(500).json({
      success: false,
      message: "Chekni saqlashda server xatoligi yuz berdi."
    });
  }
});

module.exports = router;
