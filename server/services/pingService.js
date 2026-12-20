/**
 * Opponent Call / Ping Service (via Telegram Bot DM)
 * Allows registered participants or admins to notify a player (especially those
 * without a Telegram @username) via the official bot with a 5-minute per-pair rate limit.
 */
const db = require('../db');
const config = require('../config');
const { sendTelegramNotification, createAppButton, escapeHtml } = require('./botNotifier');
const { t, getUserLang } = require('./i18n');

const PING_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes per sender -> target
const pingRateLimitMap = new Map();

// Periodic cleanup of expired rate-limit entries
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, ts] of pingRateLimitMap.entries()) {
    if (now - ts >= PING_COOLDOWN_MS) {
      pingRateLimitMap.delete(key);
    }
  }
}, 10 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

function cleanUsername(u) {
  if (!u) return '';
  return String(u).trim().replace(/^@+/, '');
}

function formatRemainingWait(ms, lang = 'uz') {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (lang === 'pt') {
    if (mins > 0 && secs > 0) return `${mins} min ${secs} seg`;
    if (mins > 0) return `${mins} min`;
    return `${secs} seg`;
  }
  if (lang === 'en') {
    if (mins > 0 && secs > 0) return `${mins}m ${secs}s`;
    if (mins > 0) return `${mins}m`;
    return `${secs}s`;
  }
  if (mins > 0 && secs > 0) return `${mins} daqiqa ${secs} soniya`;
  if (mins > 0) return `${mins} daqiqa`;
  return `${secs} soniya`;
}

async function pingOpponent({ req, targetParticipantId = null, matchId = null }) {
  if (!req.isAuthenticated || !req.telegramUser || !req.telegramUser.id) {
    return {
      status: 401,
      body: {
        success: false,
        code: 'UNAUTHORIZED',
        message: 'Autentifikatsiya talab qilinadi. Ilovani Telegram bot ichidan oching.'
      }
    };
  }

  const senderTgId = String(req.telegramUser.id).trim();
  const senderLang = getUserLang(db, senderTgId);
  const isAdmin = Boolean(req.isAdmin);

  // Locate target participant (either directly by id or from match_id)
  let resolvedTargetId = targetParticipantId ? parseInt(targetParticipantId, 10) : null;
  let matchRow = null;

  if (matchId) {
    const numMatchId = parseInt(matchId, 10);
    if (Number.isFinite(numMatchId)) {
      matchRow = db.prepare(`
        SELECT m.*, h.telegram_id as home_tg, a.telegram_id as away_tg
        FROM matches m
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.id = ?
      `).get(numMatchId);

      if (!resolvedTargetId && matchRow) {
        if (String(matchRow.home_tg) === senderTgId) {
          resolvedTargetId = matchRow.away_participant_id;
        } else if (String(matchRow.away_tg) === senderTgId) {
          resolvedTargetId = matchRow.home_participant_id;
        }
      }
    }
  }

  if (!Number.isFinite(resolvedTargetId)) {
    return {
      status: 400,
      body: { success: false, message: "Chaqiriladigan o'yinchi aniqlanmadi." }
    };
  }

  const target = db.prepare(`
    SELECT p.*, UPPER(COALESCE(l.code, 'A')) as league_code, l.name as league_name
    FROM participants p
    JOIN leagues l ON p.league_id = l.id
    WHERE p.id = ? AND p.status != 'removed'
  `).get(resolvedTargetId);

  if (!target) {
    return {
      status: 404,
      body: { success: false, message: "O'yinchi topilmadi." }
    };
  }

  if (target.status === 'withdrawn') {
    return {
      status: 400,
      body: { success: false, message: "Bu o'yinchi turnirdan chetlatilgan." }
    };
  }

  // Find caller's active participant record (preferring target's league)
  let senderParticipant = null;
  if (/^\d+$/.test(senderTgId)) {
    senderParticipant = db.prepare(`
      SELECT p.*, UPPER(COALESCE(l.code, 'A')) as league_code
      FROM participants p
      JOIN leagues l ON p.league_id = l.id
      WHERE p.telegram_id = ? AND p.status = 'active' AND l.status != 'completed'
      ORDER BY CASE WHEN p.league_id = ? THEN 0 ELSE 1 END, p.id DESC
      LIMIT 1
    `).get(senderTgId, target.league_id);
  }

  // Authorization: ONLY registered active participants or admins can ping
  if (!senderParticipant && !isAdmin) {
    return {
      status: 403,
      body: {
        success: false,
        code: 'FORBIDDEN',
        message: "Faqat ro'yxatdan o'tgan ishtirokchilar yoki adminlar raqibni o'yinga chaqira oladi."
      }
    };
  }

  // Prevent pinging yourself
  if (senderParticipant && senderParticipant.id === target.id) {
    return {
      status: 400,
      body: { success: false, message: "O'zingizga chaqiruv yubora olmaysiz." }
    };
  }
  if (/^\d+$/.test(senderTgId) && String(target.telegram_id || '').trim() === senderTgId) {
    return {
      status: 400,
      body: { success: false, message: "O'zingizga chaqiruv yubora olmaysiz." }
    };
  }

  const targetTgId = String(target.telegram_id || '').trim();
  if (!/^\d+$/.test(targetTgId)) {
    return {
      status: 400,
      body: {
        success: false,
        code: 'NO_TELEGRAM_ID',
        message: t(senderLang, 'bot.pingNoTgId')
      }
    };
  }

  // Anti-spam rate limit: 1 ping per 5 minutes per (sender -> target)
  const rateKey = `${senderTgId}:${target.id}`;
  const lastPingAt = pingRateLimitMap.get(rateKey) || 0;
  const elapsed = Date.now() - lastPingAt;
  if (elapsed < PING_COOLDOWN_MS) {
    const remainingMs = PING_COOLDOWN_MS - elapsed;
    return {
      status: 429,
      body: {
        success: false,
        code: 'RATE_LIMITED',
        retryAfterSeconds: Math.ceil(remainingMs / 1000),
        message: t(senderLang, 'bot.pingRateLimited', { wait: formatRemainingWait(remainingMs, senderLang) })
      }
    };
  }

  // Build localized Telegram notification message for recipient
  const targetLang = getUserLang(db, targetTgId);
  const leagueCodeUpper = (target.league_code || 'A').toUpperCase();
  const leagueLabel = targetLang === 'pt' ? `Liga ${leagueCodeUpper}` : (targetLang === 'en' ? `League ${leagueCodeUpper}` : `${leagueCodeUpper} Liga`);
  const senderUsername = cleanUsername(req.telegramUser?.username || senderParticipant?.username);
  const senderClub = senderParticipant?.club_name || (isAdmin
    ? (targetLang === 'pt' ? 'Admin da Liga' : (targetLang === 'en' ? 'League Admin' : 'Liga Admini'))
    : (targetLang === 'pt' ? 'Adversário' : (targetLang === 'en' ? 'Opponent' : 'Raqib')));
  const senderDisplay = senderUsername
    ? `${senderClub} — @${senderUsername}`
    : `${senderClub} — ${senderParticipant?.player_name || req.telegramUser?.first_name || (targetLang === 'pt' ? 'Jogador' : (targetLang === 'en' ? 'Player' : "O'yinchi"))}`;

  const targetHasUsername = Boolean(cleanUsername(target.username));
  const messageText = t(targetLang, targetHasUsername ? 'bot.pingWithUsername' : 'bot.pingNoUsername', {
    league: escapeHtml(leagueLabel),
    sender: escapeHtml(senderDisplay)
  });

  const inlineKeyboard = [];
  if (senderUsername) {
    inlineKeyboard.push([
      { text: t(targetLang, 'bot.dmOpponentBtn'), url: `https://t.me/${senderUsername}` }
    ]);
  } else if (/^\d+$/.test(senderTgId)) {
    inlineKeyboard.push([
      { text: t(targetLang, 'bot.dmOpponentBtn'), url: `tg://user?id=${senderTgId}` }
    ]);
  }
  if (config.miniAppUrl && config.miniAppUrl.startsWith('https://')) {
    inlineKeyboard.push([
      createAppButton(t(targetLang, 'bot.openAppBtn'), config.miniAppUrl)
    ]);
  }

  const replyMarkup = inlineKeyboard.length > 0 ? { inline_keyboard: inlineKeyboard } : null;
  const result = await sendTelegramNotification(targetTgId, messageText, replyMarkup);

  if (!result.sent && !result.simulated) {
    return {
      status: 400,
      body: {
        success: false,
        code: 'BOT_UNREACHABLE',
        message: t(senderLang, 'bot.pingUnreachable')
      }
    };
  }

  pingRateLimitMap.set(rateKey, Date.now());

  return {
    status: 200,
    body: {
      success: true,
      simulated: Boolean(result.simulated),
      cooldownSeconds: Math.round(PING_COOLDOWN_MS / 1000),
      targetClub: target.club_name || target.player_name,
      message: t(senderLang, 'bot.pingSentSuccess', { club: target.club_name || target.player_name })
    }
  };
}

module.exports = {
  PING_COOLDOWN_MS,
  pingRateLimitMap,
  pingOpponent
};
