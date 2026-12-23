const db = require('../db');
const config = require('../config');
const { broadcast } = require('./websocket');
const { sendTelegramNotification, createAppButton, escapeHtml } = require('./botNotifier');
const { t, getUserLang } = require('./i18n');
const { getClubById } = require('../../data/clubs');
const { autoInheritOrphanedSlot } = require('./slotService');
const { grantSeasonPass, CURRENT_PASS_SEASON } = require('./seasonPassService');
const { getPremiereState } = require('./premiereService');
const { scheduleNeonSync } = require('./neonSync');

function formatCurrencyAmount(amount, currency) {
  const num = Number(amount) || 0;
  const formattedNum = num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return currency === 'KGS' ? `${formattedNum} KGS` : `${formattedNum} so'm`;
}

/**
 * Resolve effective payment fees & card details (league DB overrides .env defaults).
 */
function getPaymentConfig(league) {
  const entryFeeUzs = (league && Number(league.entry_fee_uzs) > 0) ? Number(league.entry_fee_uzs) : config.entryFeeUzs;
  const entryFeeKgs = (league && Number(league.entry_fee_kgs) > 0) ? Number(league.entry_fee_kgs) : config.entryFeeKgs;
  const uzsCardNumber = (league && league.uzs_card_number && league.uzs_card_number.trim()) || config.uzsCardNumber || '';
  const uzsCardOwner = (league && league.uzs_card_owner && league.uzs_card_owner.trim()) || config.uzsCardOwner || '';
  const kgsCardNumber = (league && league.kgs_card_number && league.kgs_card_number.trim()) || config.kgsCardNumber || '';
  const kgsCardOwner = (league && league.kgs_card_owner && league.kgs_card_owner.trim()) || config.kgsCardOwner || '';

  return {
    entry_fee_uzs: entryFeeUzs,
    entry_fee_kgs: entryFeeKgs,
    uzs_card_number: uzsCardNumber,
    uzs_card_owner: uzsCardOwner,
    kgs_card_number: kgsCardNumber,
    kgs_card_owner: kgsCardOwner,
    fees: {
      UZS: {
        currency: 'UZS',
        amount: entryFeeUzs,
        formatted: formatCurrencyAmount(entryFeeUzs, 'UZS'),
        card_number: uzsCardNumber,
        card_owner: uzsCardOwner,
        methods: 'Uzcard / Humo'
      },
      KGS: {
        currency: 'KGS',
        amount: entryFeeKgs,
        formatted: formatCurrencyAmount(entryFeeKgs, 'KGS'),
        card_number: kgsCardNumber,
        card_owner: kgsCardOwner,
        methods: 'Mbank / Elkart'
      }
    }
  };
}

/**
 * Approve a pending payment request atomically:
 * - Marks payment_requests.status = 'approved'
 * - Adds player to participants ('active' or 'waitlist' if league is full; revives 'removed' row if exists)
 * - Broadcasts standings_updated, participants_updated, payment_updated
 * - Sends Telegram bot confirmation message to player
 */
async function approvePaymentRequest(requestId) {
  const id = parseInt(requestId, 10);
  if (!Number.isFinite(id)) {
    return { success: false, statusCode: 400, message: "Noto'g'ri to'lov so'rovi ID." };
  }

  const payment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(id);
  if (!payment) {
    return { success: false, statusCode: 404, message: "To'lov so'rovi topilmadi." };
  }
  if (payment.status === 'approved') {
    return { success: true, alreadyApproved: true, payment, message: "Ushbu to'lov allaqachon tasdiqlangan." };
  }
  if (payment.status !== 'pending') {
    return { success: false, statusCode: 400, message: "Rad etilgan to'lovni tasdiqlab bo'lmaydi." };
  }

  const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(payment.league_id);
  if (!league) {
    return { success: false, statusCode: 404, message: 'Tegishli liga topilmadi.' };
  }

  const telegramId = String(payment.telegram_id);
  const requestType = payment.request_type || 'entry';
  const amountText = formatCurrencyAmount(payment.amount, payment.currency);

  // Branch A: VIP upgrade payment (10 000 so'm = Yarim mavsum VIP, 20 000 so'm = 1 mavsum VIP)
  if (requestType === 'vip_tournament' || requestType === 'vip_permanent') {
    const vipType = requestType === 'vip_permanent' ? 'permanent' : 'tournament';
    const vipExpiresAt = vipType === 'tournament'
      ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
      : new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();

    try {
      const vipTx = db.transaction(() => {
        db.prepare(`
          UPDATE participants
          SET vip_type = ?, vip_expires_at = ?
          WHERE telegram_id = ? AND status != 'removed'
        `).run(vipType, vipExpiresAt, telegramId);

        db.prepare(`
          UPDATE payment_requests
          SET status = 'approved', reject_reason = NULL, reviewed_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(id);
      });
      vipTx();
    } catch (err) {
      return { success: false, statusCode: 500, message: "VIP tasdiqlashda xatolik: " + err.message };
    }

    const updatedPayment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(id);
    broadcast({ type: 'standings_updated', leagueId: league.id });
    broadcast({ type: 'payment_updated', leagueId: league.id, paymentId: id, status: 'approved', requestType });

    if (/^\d+$/.test(telegramId)) {
      const lang = getUserLang(db, telegramId);
      const planTxt = vipType === 'permanent' ? t(lang, 'bot.vipPlanSeason') : t(lang, 'bot.vipPlanHalf');
      await sendTelegramNotification(
        telegramId,
        t(lang, 'bot.vipApproved', { plan: planTxt }),
        { inline_keyboard: [[createAppButton(t(lang, 'bot.openAppBtn'), config.miniAppUrl)]] }
      ).catch(() => {});
    }

    return {
      success: true,
      statusCode: 200,
      payment: updatedPayment,
      vipType,
      message: `${payment.nickname} uchun ${vipType === 'permanent' ? '1 mavsum VIP' : 'Yarim mavsum VIP'} faollashtirildi!`
    };
  }

  // Branch A-2: Pre-Registration (2-Mavsum Ticket) — or approval while Premiere countdown is active / league completed
  // NEVER adds player into old A/B/C/D league; grants a persistent '2-mavsum' pass in season_passes!
  const premiereCheck = getPremiereState(telegramId);
  const isPreRegPayment = requestType === 'pre_registration'
    || (premiereCheck.enabled && !premiereCheck.canRegister)
    || league.status === 'completed';

  if (isPreRegPayment) {
    let passResult = null;
    try {
      const preTx = db.transaction(() => {
        db.prepare(`
          UPDATE payment_requests
          SET status = 'approved', reject_reason = NULL, reviewed_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(id);
        passResult = grantSeasonPass(
          {
            telegramId,
            username: payment.username || (String(payment.nickname || '').startsWith('@') ? payment.nickname : null),
            seasonKey: CURRENT_PASS_SEASON,
            source: 'paid',
            amount: Number(payment.amount) > 0 ? Number(payment.amount) : 25000
          },
          { skipSync: true }
        );
      });
      preTx();
    } catch (err) {
      return { success: false, statusCode: 500, message: "2-Mavsum chiptasini tasdiqlashda xatolik: " + err.message };
    }

    scheduleNeonSync('approve_pre_registration');
    const updatedPayment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(id);
    broadcast({ type: 'payment_updated', leagueId: league.id, paymentId: id, status: 'approved', requestType: 'pre_registration' });

    if (/^\d+$/.test(telegramId)) {
      const msg =
        `✅ <b>2-Mavsum chiptangiz tasdiqlandi!</b>\n\n` +
        `🎟️ To‘lov (${escapeHtml(amountText)}) qabul qilindi va sizning nomingizga <b>2-Mavsum chiptasi</b> rasmiylashtirildi.\n\n` +
        `Premyera ochilishi bilan (VIP’lar 24 soat oldin) Mini App’ga kirib <b>qaytadan to‘lov qilmasdan</b> yangi liga va klubingizni tanlaysiz! 🏆`;
      await sendTelegramNotification(
        telegramId,
        msg,
        { inline_keyboard: [[createAppButton('🏆 Turnirni ochish', config.miniAppUrl)]] }
      ).catch(() => {});
    }

    return {
      success: true,
      statusCode: 200,
      isPreRegistration: true,
      seasonPass: passResult?.pass || null,
      payment: updatedPayment,
      message: `${payment.nickname} uchun 2-Mavsum chiptasi (season_passes) tasdiqlandi!`
    };
  }

  // Branch B: Paid Tournament Entry approval
  let participant = null;
  let assignedStatus = 'active';
  let waitlistOrder = 0;

  try {
    const approveTx = db.transaction(() => {
      const existingByTg = db.prepare('SELECT * FROM participants WHERE league_id = ? AND telegram_id = ? LIMIT 1').get(league.id, telegramId);

      // Validate requested club is still free (if club_id was chosen)
      const chosenClub = payment.club_id ? getClubById(payment.club_id) : null;
      let clubIdVal = chosenClub ? chosenClub.id : null;
      let clubNameVal = chosenClub ? chosenClub.name : '';
      let clubColorVal = chosenClub ? chosenClub.color : '#19c9ff';

      if (clubIdVal) {
        const clubConflict = db.prepare(`
          SELECT p.id FROM participants p
          JOIN leagues l ON p.league_id = l.id
          WHERE p.status = 'active' AND l.status != 'completed' AND p.club_id = ? AND p.telegram_id != ?
          LIMIT 1
        `).get(clubIdVal, telegramId);
        if (clubConflict) {
          clubIdVal = null;
          clubNameVal = '';
        }
      }

      let finalNickname = String(payment.nickname || '').trim();
      const nickConflict = db.prepare(`
        SELECT id FROM participants
        WHERE league_id = ? AND status != 'removed' AND telegram_id != ? AND LOWER(TRIM(player_name)) = LOWER(?)
      `).get(league.id, telegramId, finalNickname);
      if (nickConflict) {
        finalNickname = `${finalNickname}_${String(id).slice(-2)}`;
      }

      if (existingByTg && existingByTg.status !== 'removed') {
        assignedStatus = existingByTg.status;
        waitlistOrder = existingByTg.waitlist_order || 0;
        participant = existingByTg;
      } else {
        const activeCount = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'active'").get(league.id).count;
        if (activeCount >= league.participant_limit) {
          const waitCount = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'waitlist'").get(league.id).count;
          assignedStatus = 'waitlist';
          waitlistOrder = waitCount + 1;
        } else {
          assignedStatus = 'active';
          waitlistOrder = 0;
        }

        if (existingByTg) {
          db.prepare(`
            UPDATE participants
            SET player_name = ?, username = COALESCE(?, username),
                club_id = COALESCE(?, club_id),
                club_name = CASE WHEN ? != '' THEN ? ELSE club_name END,
                club_badge_color = ?,
                status = ?, waitlist_order = ?, registered_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(finalNickname, payment.username || null, clubIdVal, clubNameVal, clubNameVal, clubColorVal, assignedStatus, waitlistOrder, existingByTg.id);
          participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(existingByTg.id);
        } else {
          const info = db.prepare(`
            INSERT INTO participants (
              league_id, telegram_id, username, first_name, player_name,
              club_id, club_name, club_badge_color, avatar_url, status, waitlist_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
          `).run(league.id, telegramId, payment.username || null, finalNickname, finalNickname, clubIdVal, clubNameVal, clubColorVal, assignedStatus, waitlistOrder);
          participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(info.lastInsertRowid);
        }
      }

      db.prepare(`
        UPDATE payment_requests
        SET status = 'approved',
            reject_reason = NULL,
            reviewed_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(id);
    });

    approveTx();
  } catch (err) {
    console.error("To'lovni tasdiqlash tranzaksiya xatoligi:", err);
    return { success: false, statusCode: 500, message: "To'lovni tasdiqlashda xatolik: " + err.message };
  }

  // Auto-inherit any orphaned unplayed match slot if player entered active roster
  let inherited = { inherited: false, count: 0 };
  if (assignedStatus === 'active' && participant?.id) {
    try {
      inherited = autoInheritOrphanedSlot(league.id, participant.id);
    } catch (slotErr) {
      console.warn('Auto-inherit slot warning (payment approval):', slotErr.message);
    }
  }

  const updatedPayment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(id);

  broadcast({ type: 'standings_updated', leagueId: league.id });
  broadcast({ type: 'participants_updated', leagueId: league.id });
  broadcast({ type: 'payment_updated', leagueId: league.id, paymentId: id, status: 'approved' });
  if (inherited.count > 0) {
    broadcast({ type: 'match_event', leagueId: league.id, reason: 'slot_inherited' });
  }

  // Notify player via Telegram Bot
  if (/^\d+$/.test(telegramId)) {
    const lang = getUserLang(db, telegramId);
    const safeName = escapeHtml(participant.player_name);
    const userMsg = lang === 'pt'
      ? (assignedStatus === 'waitlist'
        ? `✅ <b>Seu pagamento foi aprovado!</b>\n\n` +
          `Como as vagas principais estão completas, você entrou na fila de espera na posição <b>#${waitlistOrder}</b>.\n` +
          `Apelido: <b>${safeName}</b>\nValor: <b>${amountText}</b>`
        : `🎉 <b>Seu pagamento foi aprovado! Você entrou no torneio!</b>\n\n` +
          `Apelido: <b>${safeName}</b>\n` +
          `Valor: <b>${amountText}</b>` +
          (inherited.count > 0 ? `\n<b>${inherited.count}</b> rodadas não jogadas foram vinculadas automaticamente a você!` : '') +
          `\n\nToque no botão abaixo para ver a classificação e os jogos:`)
      : (lang === 'en'
        ? (assignedStatus === 'waitlist'
          ? `✅ <b>Your payment has been approved!</b>\n\n` +
            `Since the main spots are full, you have been placed on the waiting list at <b>#${waitlistOrder}</b>.\n` +
            `Nickname: <b>${safeName}</b>\nAmount: <b>${amountText}</b>`
          : `🎉 <b>Your payment has been approved! You've joined the tournament!</b>\n\n` +
            `Nickname: <b>${safeName}</b>\n` +
            `Amount: <b>${amountText}</b>` +
            (inherited.count > 0 ? `\n<b>${inherited.count}</b> unplayed round(s) have been linked to you automatically!` : '') +
            `\n\nTap the button below to view the standings and matches:`)
        : (assignedStatus === 'waitlist'
          ? `✅ <b>To‘lovingiz tasdiqlandi!</b>\n\n` +
            `Asosiy joylar to‘lganligi sababli siz kutish ro‘yxatiga <b>#${waitlistOrder}</b>-o‘ringa qo‘shildingiz.\n` +
            `Nickname: <b>${safeName}</b>\nSumma: <b>${amountText}</b>`
          : `🎉 <b>To‘lovingiz tasdiqlandi, turnirga qo‘shildingiz!</b>\n\n` +
            `Nickname: <b>${safeName}</b>\n` +
            `Summa: <b>${amountText}</b>` +
            (inherited.count > 0 ? `\nSizga <b>${inherited.count} ta</b> o‘ynalmagan tur avtomatik biriktirildi!` : '') +
            `\n\nTurnir jadvali va o‘yinlarni ko‘rish uchun quyidagi tugmani bosing:`));

    await sendTelegramNotification(telegramId, userMsg, {
      inline_keyboard: [[createAppButton(t(lang, 'bot.openAppBtn'), config.miniAppUrl)]]
    }).catch(() => {});
  }

  return {
    success: true,
    statusCode: 200,
    payment: updatedPayment,
    participant,
    assignedStatus,
    inheritedMatchesCount: inherited.count,
    message: assignedStatus === 'waitlist'
      ? `${participant.player_name} to‘lovi tasdiqlandi va kutish ro‘yxatiga (#${waitlistOrder}) qo‘shildi.`
      : `${participant.player_name} to‘lovi tasdiqlandi va turnirga qo‘shildi${inherited.count > 0 ? ` (${inherited.count} ta o‘ynalmagan tur biriktirildi)` : ''}!`
  };
}

/**
 * Reject a pending payment request with reason and notify player via Telegram Bot.
 */
async function rejectPaymentRequest(requestId, reason = '') {
  const id = parseInt(requestId, 10);
  if (!Number.isFinite(id)) {
    return { success: false, statusCode: 400, message: "Noto'g'ri to'lov so'rovi ID." };
  }

  const payment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(id);
  if (!payment) {
    return { success: false, statusCode: 404, message: "To'lov so'rovi topilmadi." };
  }
  if (payment.status === 'rejected') {
    return { success: true, alreadyRejected: true, payment, message: "Ushbu to'lov allaqachon rad etilgan." };
  }
  if (payment.status === 'approved') {
    return { success: false, statusCode: 400, message: "Tasdiqlangan to'lovni rad etib bo'lmaydi." };
  }

  const cleanReason = String(reason || '').trim() || "To'lov cheki tasdiqlanmadi. Iltimos, aniq skrinshot yuboring.";

  db.prepare(`
    UPDATE payment_requests
    SET status = 'rejected',
        reject_reason = ?,
        reviewed_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(cleanReason, id);

  const updatedPayment = db.prepare('SELECT * FROM payment_requests WHERE id = ?').get(id);
  const telegramId = String(payment.telegram_id);

  broadcast({ type: 'payment_updated', leagueId: payment.league_id, paymentId: id, status: 'rejected' });

  if (/^\d+$/.test(telegramId)) {
    const lang = getUserLang(db, telegramId);
    const userMsg = lang === 'pt'
      ? `❌ <b>Seu comprovante foi recusado.</b>\n\n` +
        `Apelido: <b>${escapeHtml(payment.nickname)}</b>\n` +
        `Motivo: <b>${escapeHtml(cleanReason)}</b>\n\n` +
        `Por favor, verifique o comprovante e envie novamente pelo aplicativo:`
      : (lang === 'en'
        ? `❌ <b>Your payment receipt was rejected.</b>\n\n` +
          `Nickname: <b>${escapeHtml(payment.nickname)}</b>\n` +
          `Reason: <b>${escapeHtml(cleanReason)}</b>\n\n` +
          `Please verify your receipt and submit it again in the app:`
        : `❌ <b>To‘lovingiz rad etildi.</b>\n\n` +
          `Nickname: <b>${escapeHtml(payment.nickname)}</b>\n` +
          `Sabab: <b>${escapeHtml(cleanReason)}</b>\n\n` +
          `Iltimos, chekni tekshirib ilova orqali qayta yuboring:`);

    await sendTelegramNotification(telegramId, userMsg, {
      inline_keyboard: [[createAppButton(lang === 'pt' ? '🔄 Reenviar comprovante' : (lang === 'en' ? '🔄 Resubmit receipt' : '🔄 Chekni qayta yuborish'), config.miniAppUrl)]]
    }).catch(() => {});
  }

  return {
    success: true,
    statusCode: 200,
    payment: updatedPayment,
    message: `${payment.nickname} to‘lov so‘rovi rad etildi.`
  };
}

module.exports = {
  formatCurrencyAmount,
  getPaymentConfig,
  approvePaymentRequest,
  rejectPaymentRequest
};
