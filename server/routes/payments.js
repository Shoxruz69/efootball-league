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
const { resolveLeague, listActiveDivisions, findGlobalClubHolder, findUserParticipant, enrichClubFields } = require('../services/leagueHelper');
const { getPremiereState } = require('../services/premiereService');
const { findActiveSeasonPass, markSeasonPassUsed, CURRENT_PASS_SEASON } = require('../services/seasonPassService');
const { autoInheritOrphanedSlot } = require('../services/slotService');
const { scheduleNeonSync } = require('../services/neonSync');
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

    const participant = findUserParticipant(telegramId);

    const latestPayment = db.prepare(`
      SELECT id, league_id, nickname, club_id, request_type, currency, amount, receipt_url, status, reject_reason, created_at, reviewed_at
      FROM payment_requests
      WHERE telegram_id = ? AND COALESCE(request_type, 'entry') IN ('entry', 'pre_registration')
      ORDER BY id DESC
      LIMIT 1
    `).get(telegramId);

    const premiere = getPremiereState(telegramId, { isAdmin: Boolean(req.isAdmin) });
    const seasonPass = findActiveSeasonPass(telegramId, req.telegramUser?.username || null, CURRENT_PASS_SEASON);
    const hasActiveSeasonPass = Boolean(seasonPass);

    let status = 'none';
    if (participant) {
      status = 'approved';
    } else if (latestPayment) {
      // If approved via pre-registration (has unused season_pass), keep gate open so user sees "2-Mavsum ro'yxatidasiz" or direct club picker!
      if (latestPayment.status === 'approved' && (latestPayment.request_type === 'pre_registration' || hasActiveSeasonPass)) {
        status = 'pass_ready';
      } else {
        status = latestPayment.status;
      }
    } else if (hasActiveSeasonPass) {
      status = 'pass_ready';
    }

    res.json({
      success: true,
      divisions: listActiveDivisions(),
      league: {
        id: league.id,
        code: (league.code || 'A').toUpperCase(),
        name: league.name,
        season: league.season,
        status: league.status,
        registration_open: league.status !== 'completed' && league.registration_open !== 0,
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
      isFreeChampion: premiere.isFreeChampion,
      seasonPass: seasonPass || null,
      hasActiveSeasonPass,
      isPreRegistrationMode: Boolean(premiere.enabled && !premiere.canRegister)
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

    const isPreRegistration = req.body?.is_pre_registration === true
      || req.body?.is_pre_registration === '1'
      || req.body?.is_pre_registration === 'true';

    const requestedCode = req.body?.league_code || req.body?.league || 'A';
    const league = getCurrentLeague(requestedCode) || db.prepare('SELECT * FROM leagues ORDER BY id ASC LIMIT 1').get();
    if (!league) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: "Hozirda qo'shilish uchun liga topilmadi."
      });
    }

    if (!isPreRegistration && league.status === 'completed') {
      unlinkSafely(uploadedPath);
      return res.status(400).json({
        success: false,
        message: "Ushbu liga yakunlangan — ro'yxatdan o'tish yopilgan."
      });
    }

    if (!isPreRegistration && league.registration_open === 0 && !req.isAdmin) {
      unlinkSafely(uploadedPath);
      return res.status(403).json({
        success: false,
        message: "Hozircha ro'yxatdan o'tish admin tomonidan yopilgan."
      });
    }

    // Strict server-time Premiere gate:
    // - Club/league selection (`!isPreRegistration`) is BLOCKED with 403 PREMIERE_LOCKED until Premiere opens (VIP 24h early).
    // - Pre-registration ticket purchase (`isPreRegistration === true`) is ALLOWED before Premiere WITHOUT picking any league or club!
    const premiere = getPremiereState(telegramId, { isAdmin: Boolean(req.isAdmin) });
    if (!isPreRegistration && premiere.enabled && !premiere.canRegister) {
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

    const fallbackNick = telegramUser.username
      ? `@${String(telegramUser.username).trim().replace(/^@+/, '')}`
      : (String(telegramUser.first_name || '').trim() || `ID_${telegramId}`);
    const nickname = (String(req.body?.nickname || '').trim() || (isPreRegistration ? fallbackNick : '')).slice(0, 24);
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

    if (isPreRegistration) {
      const alreadyHasPass = findActiveSeasonPass(telegramId, telegramUser.username || null, CURRENT_PASS_SEASON);
      if (alreadyHasPass) {
        unlinkSafely(uploadedPath);
        return res.status(400).json({
          success: false,
          message: "Sizda 2-mavsum chiptasi allaqachon tasdiqlangan — qaytadan to'lov shart emas!"
        });
      }
      const existingPrePending = db.prepare(`
        SELECT id FROM payment_requests
        WHERE telegram_id = ? AND request_type = 'pre_registration' AND status = 'pending'
        LIMIT 1
      `).get(telegramId);
      if (existingPrePending) {
        unlinkSafely(uploadedPath);
        return res.status(400).json({
          success: false,
          message: "2-mavsum uchun chekingiz allaqachon tekshiruvda. Admin tasdiqlashini kuting."
        });
      }
    } else {
      // Already registered check (only for regular non-pre-reg entry)
      const existingParticipant = db.prepare(`
        SELECT id, player_name, status, waitlist_order
        FROM participants
        WHERE league_id = ? AND telegram_id = ? AND status NOT IN ('removed', 'archived')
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
        WHERE league_id = ? AND status NOT IN ('removed', 'archived') AND LOWER(TRIM(player_name)) = LOWER(?)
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
    }

    const clubIdRaw = !isPreRegistration && req.body?.club_id ? String(req.body.club_id).trim() : null;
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
    const reqType = isPreRegistration ? 'pre_registration' : 'entry';
    const archived = await archiveMediaToTelegram(uploadedPath, {
      type: 'photo',
      caption: isPreRegistration
        ? `🎟️ <b>2-Mavsum oldindan to‘lov cheki</b> • ${escapeHtml(nickname)} (${amount} ${escapeHtml(currency)})`
        : `💳 <b>To‘lov cheki</b> • ${escapeHtml(nickname)} (${amount} ${escapeHtml(currency)})`,
      fallbackUrl: `/uploads/${req.file.filename}`
    });
    const receiptUrl = archived.url;

    const info = db.prepare(`
      INSERT INTO payment_requests (
        league_id, telegram_id, username, nickname, club_id, request_type, currency, amount, receipt_url, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
    `).run(
      league.id,
      telegramId,
      telegramUser.username || null,
      nickname,
      chosenClub ? chosenClub.id : null,
      reqType,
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

/**
 * POST /api/payments/join-with-pass
 * Allows a player with an active '2-mavsum' Season Pass (paid / champion_free / admin_grant)
 * to skip card/receipt steps and directly pick their new league + club once Premiere opens!
 */
router.post('/join-with-pass', requireAuth, (req, res) => {
  try {
    const telegramUser = req.telegramUser;
    const telegramId = String(telegramUser?.id || '').trim();
    if (!telegramId || req.isAdminSession) {
      return res.status(401).json({ success: false, message: 'Telegram autentifikatsiyasi talab qilinadi.' });
    }

    // Enforce server-time Premiere gate
    const premiere = getPremiereState(telegramId, { isAdmin: Boolean(req.isAdmin) });
    if (premiere.enabled && !premiere.canRegister) {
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

    const cleanU = telegramUser.username ? String(telegramUser.username).trim().replace(/^@+/, '') : '';
    const activePass = findActiveSeasonPass(telegramId, cleanU || null, CURRENT_PASS_SEASON);
    if (!activePass && !premiere.isFreeChampion && !req.isAdmin) {
      return res.status(403).json({
        success: false,
        code: 'NO_SEASON_PASS',
        message: "Sizda faol 2-mavsum chiptasi topilmadi. Avval kirish to'lovini amalga oshiring."
      });
    }

    const requestedCode = req.body?.league_code || req.body?.league || 'A';
    const league = resolveLeague(requestedCode);
    if (!league || league.status === 'completed') {
      return res.status(400).json({ success: false, message: "Ushbu liga yakunlangan — faol ligani tanlang." });
    }
    if (league.registration_open === 0 && !req.isAdmin) {
      return res.status(403).json({ success: false, message: "Hozircha bu ligaga ro'yxatdan o'tish yopilgan." });
    }

    const chosenClub = req.body?.club_id ? getClubById(req.body.club_id) : null;
    if (!chosenClub) {
      return res.status(400).json({ success: false, message: 'Iltimos, klubni tanlang.' });
    }

    const alreadyInLeague = db.prepare(`
      SELECT * FROM participants
      WHERE league_id = ? AND telegram_id = ? AND status NOT IN ('removed', 'archived')
      LIMIT 1
    `).get(league.id, telegramId);
    if (alreadyInLeague) {
      return res.status(400).json({
        success: false,
        message: `Siz allaqachon "${alreadyInLeague.player_name}" sifatida ushbu ligada ro'yxatdan o'tgansiz!`
      });
    }

    const clubHolder = findGlobalClubHolder(chosenClub.id);
    if (clubHolder) {
      return res.status(409).json({
        success: false,
        code: 'CLUB_TAKEN',
        clubId: chosenClub.id,
        clubName: chosenClub.name,
        takenBy: clubHolder.player_name,
        takenInLeague: clubHolder.league_code,
        message: `Bu klub band (${clubHolder.league_code} Liga)! Uni ${clubHolder.player_name} tanlagan.`
      });
    }

    const cleanFirstName = telegramUser.first_name ? String(telegramUser.first_name).trim().slice(0, 28) : '';
    let autoPlayerName = cleanU ? `@${cleanU}` : (cleanFirstName || `ID_${telegramId}`);
    const nameCollision = db.prepare(`
      SELECT id FROM participants
      WHERE league_id = ? AND status NOT IN ('removed', 'archived') AND LOWER(TRIM(player_name)) = LOWER(?)
      LIMIT 1
    `).get(league.id, autoPlayerName);
    if (nameCollision) {
      autoPlayerName = `${autoPlayerName} #${String(telegramId).slice(-4)}`;
    }

    const activeCount = db.prepare(
      "SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')"
    ).get(league.id).count;
    const isFull = activeCount >= league.participant_limit;
    const status = isFull ? 'waitlist' : 'active';
    const waitlistOrder = isFull
      ? db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'waitlist'").get(league.id).count + 1
      : 0;

    // Preserve active VIP when reviving an archived/removed row in the same division!
    const reusableRow = db.prepare(`
      SELECT id FROM participants
      WHERE league_id = ? AND telegram_id = ? AND status IN ('removed', 'archived')
      LIMIT 1
    `).get(league.id, telegramId);

    let participantId;
    if (reusableRow) {
      db.prepare(`
        UPDATE participants
        SET username = ?, first_name = ?, player_name = ?,
            club_id = ?, club_name = ?, club_badge_color = ?,
            club_locked = ?, status = ?, waitlist_order = ?,
            tech_losses = 0, penalty_points = 0,
            base_played = 0, base_won = 0, base_drawn = 0, base_lost = 0,
            base_gf = 0, base_ga = 0, base_points = 0,
            registered_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        cleanU || null, cleanFirstName || null, autoPlayerName,
        chosenClub.id, chosenClub.name, chosenClub.color,
        status === 'active' ? 1 : 0, status, waitlistOrder,
        reusableRow.id
      );
      participantId = reusableRow.id;
    } else {
      const prevVip = db.prepare(`
        SELECT vip_type, vip_expires_at, ucl_direct_qualified
        FROM participants
        WHERE telegram_id = ? AND status != 'removed' AND vip_type != 'none'
        ORDER BY CASE vip_type WHEN 'permanent' THEN 0 ELSE 1 END, id DESC
        LIMIT 1
      `).get(telegramId);

      const ins = db.prepare(`
        INSERT INTO participants (
          league_id, telegram_id, username, first_name, player_name,
          club_id, club_name, club_badge_color, avatar_url,
          vip_type, vip_expires_at, ucl_direct_qualified,
          club_locked, status, waitlist_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
      `).run(
        league.id, telegramId, cleanU || null, cleanFirstName || null, autoPlayerName,
        chosenClub.id, chosenClub.name, chosenClub.color,
        prevVip?.vip_type || 'none', prevVip?.vip_expires_at || null, prevVip?.ucl_direct_qualified || 0,
        status === 'active' ? 1 : 0, status, waitlistOrder
      );
      participantId = ins.lastInsertRowid;
    }

    if (activePass) {
      markSeasonPassUsed(activePass.id, league.id, participantId, { skipSync: true });
    }

    if (status === 'active') {
      try { autoInheritOrphanedSlot(league.id, participantId); } catch (e) {}
    }

    scheduleNeonSync('join_with_pass');
    const created = enrichClubFields(db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId));
    const { telegram_id: _tg, ...safeParticipant } = created;
    const code = (league.code || 'A').toUpperCase();

    broadcast({ type: 'participants_updated', leagueId: league.id, leagueCode: code });
    broadcast({ type: 'standings_updated', leagueId: league.id, leagueCode: code });

    res.json({
      success: true,
      status,
      participantId,
      participant: { ...safeParticipant, league_code: code },
      message: `Tabriklaymiz! 2-Mavsum chiptangiz bilan ${chosenClub.name} (${code} Liga) ga qo'shildingiz!`
    });
  } catch (err) {
    console.error('Chipta bilan kirishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatosi: ' + err.message });
  }
});

module.exports = router;
