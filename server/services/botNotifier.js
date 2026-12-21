const config = require('../config');
const db = require('../db');
const { t, getUserLang } = require('./i18n');
const fs = require('fs');
const path = require('path');

let botInstance = null;

function setBotInstance(bot) {
  botInstance = bot;
}

function getBotInstance() {
  return botInstance;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getBotDeepLink(fallbackUrl = '') {
  const username = botInstance?.botInfo?.username;
  if (username) return `https://t.me/${username}?start=open`;
  const cleanUrl = String(fallbackUrl || config.miniAppUrl || '').trim();
  if (cleanUrl.startsWith('https://')) return cleanUrl;
  return 'https://t.me/Efootbal_League_bot';
}

/**
 * Helper to create a valid Telegram inline button compatible with both private & group chats.
 * CRITICAL Telegram Bot API rule:
 * - `web_app` inline keyboard buttons are ONLY valid in PRIVATE chats (and require HTTPS).
 * - Sending a `web_app` button in a group/supergroup/channel throws `400: Bad Request: BUTTON_TYPE_INVALID`!
 * - In non-private chats, automatically returns a standard `url` button pointing to the bot.
 */
function createAppButton(text, url, options = {}) {
  const safeText = String(text || '🏆 Turnirni ochish').trim() || '🏆 Turnirni ochish';
  const safeUrl = String(url || '').trim();
  const isNonPrivate = options?.isPrivate === false || (options?.chatType && options.chatType !== 'private');

  if (isNonPrivate) {
    return { text: safeText, url: getBotDeepLink(safeUrl) };
  }
  if (safeUrl.startsWith('https://')) {
    return { text: safeText, web_app: { url: safeUrl } };
  }
  // NEVER send http://localhost to Telegram inline keyboard as it throws 400 Bad Request
  return { text: safeText, callback_data: 'rules_and_guide' };
}

/**
 * Defensive sanitizer: strips/converts `web_app` inline buttons to valid `url` buttons
 * whenever target chat is a group/supergroup/channel (negative chat ID or non-private chatType).
 */
function sanitizeReplyMarkupForChat(replyMarkup, targetChatIdOrType) {
  if (!replyMarkup || !Array.isArray(replyMarkup.inline_keyboard)) return replyMarkup;
  const targetStr = String(targetChatIdOrType || '').trim();
  const isNonPrivate =
    targetStr.startsWith('-') ||
    targetStr.startsWith('@') ||
    ['group', 'supergroup', 'channel'].includes(targetStr.toLowerCase());

  return {
    ...replyMarkup,
    inline_keyboard: replyMarkup.inline_keyboard
      .filter(row => Array.isArray(row) && row.length > 0)
      .map(row => row.map(btn => {
        if (!btn || typeof btn !== 'object') return null;
        const safeText = String(btn.text || 'Open').trim() || 'Open';
        if (btn.web_app) {
          const webAppUrl = String(btn.web_app?.url || '').trim();
          if (isNonPrivate) {
            return { text: safeText, url: getBotDeepLink(webAppUrl) };
          }
          if (!webAppUrl.startsWith('https://')) {
            return { text: safeText, callback_data: 'rules_and_guide' };
          }
          return { text: safeText, web_app: { url: webAppUrl } };
        }
        return { ...btn, text: safeText };
      }).filter(Boolean))
      .filter(row => row.length > 0)
  };
}

/**
 * Send a notification to a specific Telegram user ID.
 * Supports extra Telegram options such as { protect_content: true } for VIP screenshot protection.
 */
async function sendTelegramNotification(telegramId, message, replyMarkup = null, extraOptions = {}) {
  if (!botInstance || !config.botToken) {
    console.log(`[Bot Notification (Simulation)] To: ${telegramId}${extraOptions?.protect_content ? ' [PROTECT_CONTENT=true]' : ''}\nMsg: ${message}`);
    return { sent: false, simulated: true, protect_content: Boolean(extraOptions?.protect_content) };
  }

  try {
    const extra = { parse_mode: 'HTML', ...extraOptions };
    if (replyMarkup) {
      extra.reply_markup = sanitizeReplyMarkupForChat(replyMarkup, telegramId);
    }
    const sent = await botInstance.telegram.sendMessage(telegramId, message, extra);
    return {
      sent: true,
      simulated: false,
      messageId: sent?.message_id || null,
      chatId: sent?.chat?.id !== undefined ? String(sent.chat.id) : String(telegramId),
      protect_content: Boolean(extra.protect_content)
    };
  } catch (err) {
    console.error(`Telegram xabar yuborishda xatolik (${telegramId}):`, err.message);
    return { sent: false, error: err.message, protect_content: Boolean(extraOptions?.protect_content) };
  }
}

/**
 * Send photo notification with caption and fallback
 */
async function sendTelegramPhoto(telegramId, photoUrlOrPath, caption, replyMarkup = null) {
  if (!botInstance || !config.botToken) {
    console.log(`[Bot Notification (Simulation Photo)] To: ${telegramId}\nCaption: ${caption}`);
    return false;
  }

  try {
    const extra = { parse_mode: 'HTML', caption };
    if (replyMarkup) extra.reply_markup = sanitizeReplyMarkupForChat(replyMarkup, telegramId);

    // If local relative upload path like /uploads/filename.jpg
    if (photoUrlOrPath && photoUrlOrPath.startsWith('/uploads/')) {
      const fileName = path.basename(photoUrlOrPath);
      const configuredPath = path.join(config.uploadDir, fileName);
      const legacyPath = path.join(__dirname, '..', '..', photoUrlOrPath);
      const localPath = fs.existsSync(configuredPath) ? configuredPath : legacyPath;
      if (fs.existsSync(localPath)) {
        await botInstance.telegram.sendPhoto(telegramId, { source: localPath }, extra);
        return true;
      }
    }

    // Direct Telegram file_id via /api/media/<file_id>
    if (photoUrlOrPath && photoUrlOrPath.startsWith('/api/media/')) {
      const fileId = photoUrlOrPath.slice('/api/media/'.length).split('?')[0];
      if (fileId) {
        await botInstance.telegram.sendPhoto(telegramId, fileId, extra);
        return true;
      }
    }

    // Direct URL or source
    if (photoUrlOrPath && photoUrlOrPath.startsWith('http')) {
      await botInstance.telegram.sendPhoto(telegramId, photoUrlOrPath, extra);
      return true;
    }

    // Fallback to text message if photo file unavailable
    await botInstance.telegram.sendMessage(telegramId, caption, extra);
    return true;
  } catch (err) {
    console.warn(`[Bot Notification] ${telegramId} ga xabar/skrinshot yetkazilmadi (${err.message}) - Sabab: foydalanuvchi botga /start bosmagan yoki chat ochilmagan`);
    return false;
  }
}

function formatUserHtml(username, firstName, playerName, telegramId) {
  const cleanU = username ? String(username).trim().replace(/^@+/, '') : '';
  if (cleanU && cleanU.toLowerCase() !== 'undefined' && cleanU.toLowerCase() !== 'null') {
    return `@${escapeHtml(cleanU)}`;
  }
  const safeName = escapeHtml(String(firstName || playerName || "O'yinchi").trim() || "O'yinchi");
  const cleanId = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (/^\d+$/.test(cleanId)) {
    return `<a href="tg://user?id=${cleanId}">${safeName}</a>`;
  }
  return safeName;
}

function formatClubUserHtml(clubName, username, firstName, playerName, telegramId) {
  const club = escapeHtml(String(clubName || playerName || 'Klub').trim());
  const userTag = formatUserHtml(username, firstName, playerName, telegramId);
  return `<b>${club}</b> (${userTag})`;
}

/**
 * Notify ONLY the opponent when a result is submitted (4G.1 + Module 2 club names & safe HTML mentions).
 * The submitter's Telegram ID is strictly excluded from recipients.
 */
async function notifyBothPlayersOfResult(match, uploaderTg, scoreText, screenshotUrl) {
  const miniAppUrl = config.miniAppUrl;
  const uploaderStr = uploaderTg ? String(uploaderTg) : '';
  const isUploaderHome = String(match.home_tg) === uploaderStr;
  const opponentTg = isUploaderHome ? match.away_tg : match.home_tg;

  // Strict rule: exclude the submitter's Telegram ID from receiving the notification!
  if (!opponentTg || String(opponentTg) === uploaderStr) {
    return;
  }

  const leagueName = match.league_code
    ? `${String(match.league_code).toUpperCase()} Liga`
    : (match.league_name || 'EFOOTBALL SUPERLIGA');
  const homeTag = formatClubUserHtml(match.home_club || match.home_club_name || match.home_name, match.home_username, match.home_first_name, match.home_name, match.home_tg);
  const awayTag = formatClubUserHtml(match.away_club || match.away_club_name || match.away_name, match.away_username, match.away_first_name, match.away_name, match.away_tg);
  const uploaderTag = isUploaderHome ? homeTag : awayTag;
  const cleanScore = String(scoreText || '').replace('-', ':');

  const oppLang = getUserLang(db, opponentTg);
  const oppCaption = t(oppLang, 'bot.scoreSubmitted', {
    uploader: uploaderTag,
    round: match.round || 1,
    score: escapeHtml(cleanScore),
    league: escapeHtml(leagueName),
    home: homeTag,
    away: awayTag
  });

  const oppMarkup = {
    inline_keyboard: [
      [
        { text: t(oppLang, 'bot.confirmMatchBtn'), callback_data: `confirm_match_${match.id}` },
        { text: t(oppLang, 'bot.disputeMatchBtn'), callback_data: `dispute_match_${match.id}` }
      ],
      [
        createAppButton(t(oppLang, 'bot.openAppBtn'), `${miniAppUrl}?match_id=${match.id}&view=matches`)
      ]
    ]
  };

  // Send ONLY private DM to the opponent (no channel auto-posts)
  await sendTelegramPhoto(opponentTg, screenshotUrl, oppCaption, oppMarkup);
}

/**
 * Notify both players about upcoming match
 */
async function notifyMatchReminder(homeTelegramId, awayTelegramId, homeName, awayName, round) {
  const miniAppUrl = config.miniAppUrl;
  for (const tgId of [homeTelegramId, awayTelegramId]) {
    if (!tgId || !/^\d+$/.test(String(tgId))) continue;
    const lang = getUserLang(db, tgId);
    const msg = t(lang, 'bot.matchReminder', {
      round,
      home: escapeHtml(homeName),
      away: escapeHtml(awayName)
    });
    const markup = {
      inline_keyboard: [
        [createAppButton(t(lang, 'bot.openAppBtn'), `${miniAppUrl}?view=matches`)]
      ]
    };
    await sendTelegramNotification(tgId, msg, markup);
  }
}

/**
 * Notify both players when result is finalized and confirmed (4G.2 + Module 2 club names)
 */
async function notifyResultConfirmed(homeTg, awayTg, homeClubOrName, awayClubOrName, scoreText) {
  const miniAppUrl = config.miniAppUrl;
  const cleanScore = String(scoreText || '').replace('-', ':');

  for (const tgId of [homeTg, awayTg]) {
    if (!tgId || !/^\d+$/.test(String(tgId))) continue;
    const lang = getUserLang(db, tgId);
    const message = t(lang, 'bot.scoreConfirmed', {
      home: escapeHtml(homeClubOrName),
      score: escapeHtml(cleanScore),
      away: escapeHtml(awayClubOrName)
    });
    const markup = {
      inline_keyboard: [
        [createAppButton(t(lang, 'bot.openAppBtn'), `${miniAppUrl}?view=standings`)]
      ]
    };
    await sendTelegramNotification(tgId, message, markup);
  }
}

/**
 * Notify opponent(s) when Admin enters/saves match result for confirmation (with club names & safe HTML mentions).
 * The submitter's Telegram ID is strictly excluded from recipients.
 */
async function notifyAdminSubmissionForConfirmation(match, scoreText, screenshotUrl, submitterTg = null) {
  const miniAppUrl = config.miniAppUrl;
  const leagueName = match.league_code
    ? `${String(match.league_code).toUpperCase()} Liga`
    : (match.league_name || 'EFOOTBALL SUPERLIGA');
  const homeTag = formatClubUserHtml(match.home_club || match.home_club_name || match.home_name, match.home_username, match.home_first_name, match.home_name, match.home_tg);
  const awayTag = formatClubUserHtml(match.away_club || match.away_club_name || match.away_name, match.away_username, match.away_first_name, match.away_name, match.away_tg);
  const cleanScore = String(scoreText || '').replace('-', ':');

  // STRICT RULE: Exclude the submitter's Telegram ID from receiving the notification!
  const submitterStr = submitterTg ? String(submitterTg) : null;
  const recipients = [];
  if (match.home_tg && String(match.home_tg) !== submitterStr) {
    recipients.push(match.home_tg);
  }
  if (match.away_tg && String(match.away_tg) !== submitterStr) {
    recipients.push(match.away_tg);
  }

  for (const tgId of recipients) {
    const lang = getUserLang(db, tgId);
    const locCaption = t(lang, 'bot.scoreSubmitted', {
      uploader: 'Admin',
      round: match.round || 1,
      score: escapeHtml(cleanScore),
      league: escapeHtml(leagueName),
      home: homeTag,
      away: awayTag
    });
    const locMarkup = {
      inline_keyboard: [
        [
          { text: t(lang, 'bot.confirmMatchBtn'), callback_data: `confirm_match_${match.id}` },
          { text: t(lang, 'bot.disputeMatchBtn'), callback_data: `dispute_match_${match.id}` }
        ],
        [
          createAppButton(t(lang, 'bot.openAppBtn'), `${miniAppUrl}?match_id=${match.id}&view=matches`)
        ]
      ]
    };
    await sendTelegramPhoto(tgId, screenshotUrl, locCaption, locMarkup);
  }
}

/**
 * Notify all configured Admins when a user submits a payment receipt for tournament entry.
 * Includes receipt photo, nickname, username, amount, and inline Approve / Reject buttons.
 */
async function notifyAdminsOfPaymentRequest(payment, league) {
  if (!config.adminId || config.adminId.length === 0) {
    return;
  }

  const formattedNum = (Number(payment.amount) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const amountText = payment.currency === 'KGS' ? `${formattedNum} KGS` : `${formattedNum} so'm`;
  const safeNick = escapeHtml(payment.nickname);
  const safeUsername = payment.username ? `@${escapeHtml(payment.username)}` : 'yo‘q';
  const safeLeague = escapeHtml(league?.name || 'eFootball Liga');

  const typeLabel = payment.request_type === 'vip_permanent'
    ? "👑 1 mavsum VIP (20 000 so'm)"
    : payment.request_type === 'vip_tournament'
      ? "⭐ Yarim mavsum VIP (10 000 so'm)"
      : "⚽ Turnirga kirish to'lovi";

  const caption = `💳 <b>Yangi to‘lov cheki yuborildi! (#${payment.id})</b>\n\n` +
    `📌 Turi: <b>${typeLabel}</b>\n` +
    `🏆 Turnir: <b>${safeLeague}</b>\n` +
    `👤 Nickname: <b>${safeNick}</b>\n` +
    `📱 Username: ${safeUsername}\n` +
    `🆔 Telegram ID: <code>${escapeHtml(payment.telegram_id)}</code>\n` +
    `💰 Summa: <b>${amountText}</b> (${escapeHtml(payment.currency)})\n\n` +
    `Chekni tekshirib, quyidagi tugmalar orqali tasdiqlang yoki rad eting:`;

  const markup = {
    inline_keyboard: [
      [
        { text: '✓ Tasdiqlash', callback_data: `approve_payment_${payment.id}` },
        { text: '✕ Rad etish', callback_data: `reject_payment_${payment.id}` }
      ],
      [
        createAppButton('⚙️ Admin panelda ko‘rish', `${config.miniAppUrl}?view=admin`)
      ]
    ]
  };

  for (const adminTgId of config.adminId) {
    if (!adminTgId) continue;
    await sendTelegramPhoto(adminTgId, payment.receipt_url, caption, markup).catch(() => {});
  }
}

/**
 * Notify a champion via Telegram DM when Admin awards a rotating reigning champion title.
 */
async function notifyTitleAwarded(participant, meta, seasonLabel = '') {
  const tgId = participant?.telegram_id ? String(participant.telegram_id).trim() : '';
  if (!/^\d+$/.test(tgId)) {
    return { sent: false, skipped: true };
  }

  const lang = getUserLang(db, tgId);
  const titleLabel = `${meta.emoji} ${meta.label}`;
  const seasonLine = seasonLabel
    ? `\n📅 ${lang === 'pt' ? 'Temporada' : (lang === 'en' ? 'Season' : 'Mavsum')}: <b>${escapeHtml(seasonLabel)}</b>`
    : '';
  const vipReward = meta.vipTier === 'permanent'
    ? (lang === 'pt' ? '1 temporada VIP grátis' : (lang === 'en' ? '1 season free VIP' : '1 mavsum bepul VIP'))
    : (lang === 'pt' ? 'Meia temporada VIP grátis' : (lang === 'en' ? 'Half-season free VIP' : 'Yarim mavsum bepul VIP'));
  const extraReward = meta.grantsUclTicket
    ? (lang === 'pt'
      ? '\n• 🎫 Vaga direta para a Liga dos Campeões da próxima temporada!'
      : (lang === 'en'
        ? '\n• 🎫 Direct qualification to next season\'s Champions League!'
        : "\n• 🎫 Keyingi mavsum Chempionlar Ligasiga to'g'ridan-to'g'ri yo'llanma!"))
    : '';

  const msg = t(lang, 'bot.titleAwarded', {
    titleLabel: escapeHtml(titleLabel),
    seasonLine,
    vipReward: escapeHtml(vipReward),
    extraReward
  });

  const markup = {
    inline_keyboard: [[createAppButton(t(lang, 'bot.openAppBtn'), config.miniAppUrl)]]
  };

  return sendTelegramNotification(tgId, msg, markup);
}

module.exports = {
  setBotInstance,
  getBotInstance,
  escapeHtml,
  createAppButton,
  sanitizeReplyMarkupForChat,
  sendTelegramNotification,
  sendTelegramPhoto,
  notifyBothPlayersOfResult,
  notifyMatchReminder,
  notifyResultConfirmed,
  notifyAdminSubmissionForConfirmation,
  notifyAdminsOfPaymentRequest,
  notifyTitleAwarded
};

