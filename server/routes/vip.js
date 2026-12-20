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
const { sendTelegramNotification, notifyAdminsOfPaymentRequest, escapeHtml, createAppButton } = require('../services/botNotifier');
const { archiveMediaToTelegram } = require('../services/telegramMedia');
const { resolveLeague, findUserParticipant, getUserVipStatus } = require('../services/leagueHelper');
const { VIP_REWARDS_TEXT, VIP_REWARDS_TEXT_EN, VIP_REWARDS_TEXT_PT, getTitlesForParticipant, getVipPostponeQuota } = require('../services/titlesService');
const { normalizeLang, getUserLang } = require('../services/i18n');
const { scheduleNeonSync } = require('../services/neonSync');
const { resolveClub } = require('../../data/clubs');

const VIP_PRICES = {
  tournament: config.vipHalfPriceUzs || 10000,   // Yarim mavsum VIP (1 davra / 13 tur)
  permanent: config.vipSeasonPriceUzs || 20000   // 1 mavsum VIP
};

const MAX_RECEIPT_SIZE = 5 * 1024 * 1024;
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

const vipReceiptUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, config.uploadDir),
    filename: (req, file, cb) => {
      const rawId = String(req.telegramUser?.id || 'user').replace(/[^a-zA-Z0-9_-]/g, '');
      const ext = ALLOWED_MIMES.get((file.mimetype || '').toLowerCase()) || '.jpg';
      cb(null, `receipt_vip_${rawId}_${Date.now()}${ext}`);
    }
  }),
  limits: { fileSize: MAX_RECEIPT_SIZE },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIMES.has((file.mimetype || '').toLowerCase())) {
      return cb(new Error('Faqat rasm fayllari (JPEG, PNG, WebP) qabul qilinadi.'));
    }
    cb(null, true);
  }
});

function handleVipUpload(req, res, next) {
  vipReceiptUpload.single('receipt')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, message: 'Chek rasmi hajmi 5 MB dan oshmasligi kerak.' });
    }
    return res.status(400).json({ success: false, message: err.message || 'Rasm yuklashda xatolik.' });
  });
}

/**
 * GET /api/vip/info
 * Returns updated VIP plans (10 000 so'm Yarim mavsum / 20 000 so'm 1 mavsum), cup rewards, card info, VIP status, and postpone requests.
 */
router.get('/info', requireAuth, (req, res) => {
  try {
    const telegramId = String(req.telegramUser?.id || '');
    const leagueA = resolveLeague('A');
    const payCfg = getPaymentConfig(leagueA);
    const vipInfo = getUserVipStatus(telegramId);
    const participant = findUserParticipant(telegramId);

    const latestVipReq = db.prepare(`
      SELECT id, request_type, receipt_url, status, reject_reason, created_at
      FROM payment_requests
      WHERE telegram_id = ? AND request_type IN ('vip_tournament', 'vip_permanent')
      ORDER BY id DESC
      LIMIT 1
    `).get(telegramId);

    const myPostpones = db.prepare(`
      SELECT pr.id, pr.match_id, pr.reason, pr.proposed_time, pr.status, pr.admin_note, pr.created_at,
             m.round, h.player_name as home_name, h.club_name as home_club,
             a.player_name as away_name, a.club_name as away_club
      FROM postpone_requests pr
      JOIN matches m ON pr.match_id = m.id
      LEFT JOIN participants h ON m.home_participant_id = h.id
      LEFT JOIN participants a ON m.away_participant_id = a.id
      WHERE pr.telegram_id = ?
      ORDER BY pr.id DESC
      LIMIT 15
    `).all(telegramId);

    const isPreviewPlayer = String(req.query?.preview_player || '') === '1';
    const effectiveAdminVip = Boolean(req.isAdmin && !isPreviewPlayer);
    const effectiveVipType = vipInfo.isVip ? vipInfo.vipType : (effectiveAdminVip ? 'permanent' : 'none');
    const postponeQuota = getVipPostponeQuota(telegramId, effectiveVipType, participant?.league_id || null);
    const reigningTitles = getTitlesForParticipant(telegramId, participant?.id || null);
    const reqLang = req.query?.lang ? normalizeLang(req.query.lang) : getUserLang(db, telegramId);
    const isPt = reqLang === 'pt';
    const isEn = reqLang === 'en';

    res.json({
      success: true,
      hidePrices: true,
      isVip: vipInfo.isVip || effectiveAdminVip,
      vipType: effectiveVipType,
      vipExpiresAt: vipInfo.vipExpiresAt,
      postponeQuota,
      reigningTitles,
      uclDirectQualified: Boolean(Number(participant?.ucl_direct_qualified) === 1),
      plans: {
        tournament: {
          id: 'vip_tournament',
          key: 'half',
          name: isPt ? 'VIP Meia Temporada (1 turno / 13 rodadas)' : (isEn ? 'Half-Season VIP (1 half / 13 rounds)' : 'Yarim mavsum VIP (1 davra / 13 tur)'),
          price_uzs: null,
          postpone_limit: 2,
          formatted: null
        },
        permanent: {
          id: 'vip_permanent',
          key: 'season',
          name: isPt ? 'VIP 1 Temporada' : (isEn ? 'Full-Season VIP' : '1 mavsum VIP'),
          price_uzs: null,
          postpone_limit: 4,
          formatted: null
        }
      },
      rewards: isPt ? VIP_REWARDS_TEXT_PT : (isEn ? VIP_REWARDS_TEXT_EN : VIP_REWARDS_TEXT),
      card: null,
      latestRequest: latestVipReq || null,
      postpones: myPostpones,
      participantId: participant?.id || null
    });
  } catch (err) {
    console.error('VIP ma‘lumotlarini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

/**
 * POST /api/vip/request
 * Submit VIP upgrade payment receipt (plan: 'half'|'tournament' 10000 | 'season'|'permanent' 20000)
 */
router.post('/request', requireAuth, handleVipUpload, async (req, res) => {
  const uploadedPath = req.file?.path || null;
  try {
    const telegramUser = req.telegramUser;
    const telegramId = String(telegramUser?.id || '');

    if (!telegramId || req.isAdminSession) {
      unlinkSafely(uploadedPath);
      return res.status(401).json({ success: false, message: 'Ilovani Telegram bot ichidan oching.' });
    }

    if (!req.file || !hasValidImageMagicBytes(uploadedPath)) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({ success: false, message: "To'lov cheki (JPG/PNG/WebP rasm) yuklash majburiy." });
    }

    const plan = String(req.body?.plan || 'tournament').trim().toLowerCase();
    const isFullSeason = plan === 'permanent' || plan === 'season' || plan === 'vip_permanent';
    const requestType = isFullSeason ? 'vip_permanent' : 'vip_tournament';
    const amount = isFullSeason ? VIP_PRICES.permanent : VIP_PRICES.tournament;

    const participant = findUserParticipant(telegramId);
    const league = participant
      ? db.prepare('SELECT * FROM leagues WHERE id = ?').get(participant.league_id)
      : resolveLeague('A');

    if (!participant) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({ success: false, message: "VIP olish uchun avval biror ligada ro'yxatdan o'tishingiz kerak." });
    }

    const pendingVip = db.prepare(`
      SELECT id FROM payment_requests
      WHERE telegram_id = ? AND request_type IN ('vip_tournament', 'vip_permanent') AND status = 'pending'
      LIMIT 1
    `).get(telegramId);

    if (pendingVip) {
      unlinkSafely(uploadedPath);
      return res.status(400).json({ success: false, message: 'Sizning VIP so‘rovingiz allaqachon tekshiruvda.' });
    }

    const archived = await archiveMediaToTelegram(uploadedPath, {
      type: 'photo',
      caption: `👑 <b>VIP to‘lov cheki</b> • ${escapeHtml(participant.player_name)} (${amount} UZS)`,
      fallbackUrl: `/uploads/${req.file.filename}`
    });
    const receiptUrl = archived.url;
    const info = db.prepare(`
      INSERT INTO payment_requests (
        league_id, telegram_id, username, nickname, club_id, request_type, currency, amount, receipt_url, status
      ) VALUES (?, ?, ?, ?, ?, ?, 'UZS', ?, ?, 'pending')
    `).run(
      league.id,
      telegramId,
      telegramUser.username || participant.username || null,
      participant.player_name,
      participant.club_id || null,
      requestType,
      amount,
      receiptUrl
    );

    const created = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(info.lastInsertRowid);
    broadcast({ type: 'payment_submitted', leagueId: league.id, paymentId: created.id, requestType });
    notifyAdminsOfPaymentRequest(created, league).catch(() => {});

    res.json({
      success: true,
      request: created,
      message: 'VIP to‘lov cheki yuborildi! Admin tasdiqlashi bilan VIP faollashadi.'
    });
  } catch (err) {
    unlinkSafely(uploadedPath);
    console.error('VIP so‘rov yuborishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

/**
 * POST /api/vip/future-rounds
 * VIP Screenshot-Protected Future Rounds Viewer:
 * - Sends player's future rounds schedule via Telegram Bot with { protect_content: true }
 *   (Telegram officially blocks screenshots and forwarding!)
 * - Returns watermarked future schedule data for Mini App preview with @username watermark.
 */
router.post('/future-rounds', requireAuth, async (req, res) => {
  try {
    const telegramUser = req.telegramUser;
    const telegramId = String(telegramUser?.id || '');
    const vipInfo = getUserVipStatus(telegramId);

    if (!vipInfo.isVip && !req.isAdmin) {
      return res.status(403).json({
        success: false,
        code: 'VIP_REQUIRED',
        message: 'Kelajak turlarni oldindan ko‘rish faqat VIP o‘yinchilar uchun.'
      });
    }

    const leagueCode = req.body?.league_code || req.query?.league || null;
    const participant = findUserParticipant(telegramId, leagueCode);
    const league = participant
      ? db.prepare('SELECT * FROM leagues WHERE id = ?').get(participant.league_id)
      : resolveLeague(leagueCode || 'A');

    if (!league) {
      return res.status(404).json({ success: false, message: 'Faol liga topilmadi.' });
    }

    const curRound = league.current_round || 1;
    let futureRows = [];
    if (participant) {
      futureRows = db.prepare(`
        SELECT
          m.id, m.round, m.status,
          m.home_participant_id, m.away_participant_id,
          h.player_name as home_player_name, h.club_id as home_club_id, h.club_name as home_club_name,
          a.player_name as away_player_name, a.club_id as away_club_id, a.club_name as away_club_name
        FROM matches m
        LEFT JOIN participants h ON m.home_participant_id = h.id
        LEFT JOIN participants a ON m.away_participant_id = a.id
        WHERE m.league_id = ?
          AND m.round > ?
          AND (m.home_participant_id = ? OR m.away_participant_id = ?)
        ORDER BY m.round ASC, m.id ASC
      `).all(league.id, curRound, participant.id, participant.id);
    } else if (req.isAdmin) {
      futureRows = db.prepare(`
        SELECT
          m.id, m.round, m.status,
          m.home_participant_id, m.away_participant_id,
          h.player_name as home_player_name, h.club_id as home_club_id, h.club_name as home_club_name,
          a.player_name as away_player_name, a.club_id as away_club_id, a.club_name as away_club_name
        FROM matches m
        LEFT JOIN participants h ON m.home_participant_id = h.id
        LEFT JOIN participants a ON m.away_participant_id = a.id
        WHERE m.league_id = ? AND m.round > ?
        ORDER BY m.round ASC, m.id ASC
        LIMIT 30
      `).all(league.id, curRound);
    }

    const futureMatches = futureRows.map(m => {
      const hc = resolveClub(m.home_club_id, m.home_club_name);
      const ac = resolveClub(m.away_club_id, m.away_club_name);
      return {
        id: m.id,
        round: m.round,
        home_player_name: m.home_player_name,
        home_club_name: hc ? hc.name : (m.home_club_name || m.home_player_name),
        home_club_logo: hc ? hc.logo : null,
        away_player_name: m.away_player_name,
        away_club_name: ac ? ac.name : (m.away_club_name || m.away_player_name),
        away_club_logo: ac ? ac.logo : null
      };
    });

    const watermarkTag = telegramUser.username
      ? `@${String(telegramUser.username).replace(/^@+/, '')}`
      : (participant?.player_name || telegramUser.first_name || 'VIP');

    // Build protected Telegram Bot message with protect_content: true
    const userLang = getUserLang(db, telegramId);
    const isPt = userLang === 'pt';
    const isEn = userLang === 'en';
    const divLabel = isPt
      ? `Liga ${(league.code || 'A').toUpperCase()}`
      : (isEn ? `League ${(league.code || 'A').toUpperCase()}` : `${(league.code || 'A').toUpperCase()} Liga`);
    let botText = isPt
      ? `👑 <b>VIP Próximas Rodadas (${escapeHtml(divLabel)})</b>\n🔒 <i>Captura de tela e encaminhamento bloqueados</i>\n\n`
      : (isEn
        ? `👑 <b>VIP Future Rounds (${escapeHtml(divLabel)})</b>\n🔒 <i>Screenshots and forwarding blocked</i>\n\n`
        : `👑 <b>VIP Kelajak turlar (${escapeHtml(divLabel)})</b>\n🔒 <i>Skrinshot va ulashish (forward) bloklangan</i>\n\n`);

    if (futureMatches.length === 0) {
      botText += isPt
        ? `Ainda não há rodadas futuras após a ${curRound}ª rodada.`
        : (isEn
          ? `No upcoming rounds scheduled after Round ${curRound} yet.`
          : `Hozircha ${curRound}-turdan keyingi kelajak turlar mavjud emas.`);
    } else {
      for (const fm of futureMatches.slice(0, 20)) {
        const rLbl = isPt ? `${fm.round}ª rodada` : (isEn ? `Round ${fm.round}` : `${fm.round}-tur`);
        botText += `• <b>${rLbl}:</b> ${escapeHtml(fm.home_club_name)} (${escapeHtml(fm.home_player_name)}) vs ${escapeHtml(fm.away_club_name)} (${escapeHtml(fm.away_player_name)})\n`;
      }
    }

    let botResult = { sent: false, simulated: true, protect_content: true };
    if (/^\d+$/.test(telegramId)) {
      botResult = await sendTelegramNotification(telegramId, botText, null, { protect_content: true });
    }

    res.json({
      success: true,
      protect_content: true,
      botDelivered: Boolean(botResult.sent || botResult.simulated),
      botSimulated: Boolean(botResult.simulated),
      watermark: watermarkTag,
      leagueCode: (league.code || 'A').toUpperCase(),
      currentRound: curRound,
      futureMatches,
      message: isPt
        ? 'As próximas rodadas foram enviadas no bot com proteção contra print!'
        : (isEn
          ? 'Future rounds have been sent to your bot chat with screenshot protection!'
          : 'Kelajak turlar ro‘yxati Telegram botga himoyalangan (skrinshot bloklangan) tarzda yuborildi!')
    });
  } catch (err) {
    console.error('VIP kelajak turlarni olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

/**
 * POST /api/vip/postpone
 * VIP player submits a match reschedule/postpone request.
 */
router.post('/postpone', requireAuth, async (req, res) => {
  try {
    const telegramId = String(req.telegramUser?.id || '');
    const vipInfo = getUserVipStatus(telegramId);
    if (!vipInfo.isVip && !req.isAdmin) {
      return res.status(403).json({
        success: false,
        code: 'VIP_REQUIRED',
        message: 'O‘yinni ko‘chirish so‘rovi faqat VIP o‘yinchilar uchun.'
      });
    }

    const matchId = parseInt(req.body?.match_id, 10);
    const reason = String(req.body?.reason || '').trim();
    const proposedTime = String(req.body?.proposed_time || '').trim().slice(0, 100);

    if (!Number.isFinite(matchId) || reason.length < 3) {
      return res.status(400).json({ success: false, message: 'Uchrashuv va ko‘chirish sababi (kamida 3 belgi) kiritilishi shart.' });
    }

    const match = db.prepare(`
      SELECT m.*, h.player_name as home_name, h.telegram_id as home_tg, a.player_name as away_name, a.telegram_id as away_tg
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const isHome = String(match.home_tg) === telegramId;
    const isAway = String(match.away_tg) === telegramId;
    if (!isHome && !isAway && !req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Faqat o‘zingizning uchrashuvingizni ko‘chirishni so‘rashingiz mumkin.' });
    }

    const participantId = isHome ? match.home_participant_id : match.away_participant_id;
    const requesterName = isHome ? match.home_name : match.away_name;

    // Enforce seasonal VIP postpone quota (non-rejected requests: 2 for tournament / 4 for permanent)
    const userLang = getUserLang(db, telegramId);
    const isPt = userLang === 'pt';
    const isEn = userLang === 'en';
    const effectiveVipType = vipInfo.isVip ? vipInfo.vipType : (req.isAdmin ? 'permanent' : 'none');
    const quota = getVipPostponeQuota(telegramId, effectiveVipType, match.league_id);
    if (quota.limit > 0 && quota.used >= quota.limit) {
      return res.status(400).json({
        success: false,
        code: 'POSTPONE_QUOTA_EXCEEDED',
        postponeQuota: quota,
        message: isPt
          ? `Seu limite de adiamentos desta temporada acabou (${quota.used}/${quota.limit}).`
          : (isEn
            ? `Your postpone quota for this season is exhausted (${quota.used}/${quota.limit}).`
            : `Sizning joriy mavsumdagi o'yin ko'chirish limitingiz tugagan (${quota.used}/${quota.limit}).`)
      });
    }

    const info = db.prepare(`
      INSERT INTO postpone_requests (league_id, match_id, participant_id, telegram_id, reason, proposed_time, status)
      VALUES (?, ?, ?, ?, ?, ?, 'pending')
    `).run(match.league_id, matchId, participantId, telegramId, reason.slice(0, 300), proposedTime);

    scheduleNeonSync('vip_postpone_submitted');

    const created = db.prepare('SELECT * FROM postpone_requests WHERE id = ?').get(info.lastInsertRowid);
    const updatedQuota = getVipPostponeQuota(telegramId, effectiveVipType, match.league_id);
    broadcast({ type: 'postpone_submitted', leagueId: match.league_id, postponeId: created.id });

    // Notify admins via Telegram Bot
    if (config.adminId && config.adminId.length > 0) {
      const adminMsg = `⏰ <b>👑 VIP O‘yin ko‘chirish so‘rovi (#${created.id})</b>\n\n` +
        `⚔️ ${match.round}-tur: <b>${escapeHtml(match.home_name)}</b> vs <b>${escapeHtml(match.away_name)}</b>\n` +
        `👤 So‘rovchi: <b>${escapeHtml(requesterName)}</b> (Kvota: ${updatedQuota.used}/${updatedQuota.limit})\n` +
        `📝 Sabab: ${escapeHtml(reason)}\n` +
        `${proposedTime ? `🕒 Taklif vaqti: ${escapeHtml(proposedTime)}\n` : ''}`;
      const markup = { inline_keyboard: [[createAppButton('⚙️ Admin panelda ko‘rish', `${config.miniAppUrl}?view=admin`)]] };
      for (const aId of config.adminId) {
        sendTelegramNotification(aId, adminMsg, markup).catch(() => {});
      }
    }

    res.json({
      success: true,
      postpone: created,
      postponeQuota: updatedQuota,
      message: isPt
        ? `Pedido de adiamento enviado ao admin! (Restam ${updatedQuota.remaining}/${updatedQuota.limit})`
        : (isEn
          ? `Postpone request sent to admins! (${updatedQuota.remaining}/${updatedQuota.limit} left)`
          : `O‘yinni ko‘chirish so‘rovi adminga yuborildi! (Kvota: ${updatedQuota.remaining}/${updatedQuota.limit} qoldi)`)
    });
  } catch (err) {
    console.error('O‘yinni ko‘chirish so‘rovida xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

module.exports = router;
