/**
 * Admin Broadcast (Rassilka) Service
 * - Resolves recipient Telegram IDs for 'ALL' or specific league ('A' | 'B' | 'C' | 'D')
 * - Manages per-admin 3-step broadcast session state (choose_target -> awaiting_message -> confirm -> sending)
 * - Executes copyMessage with 45ms pacing, 429 retry-after support, and automatic is_blocked=1 marking
 */
const db = require('../db');
const { scheduleNeonSync } = require('./neonSync');

const VALID_TARGETS = ['ALL', 'A', 'B', 'C', 'D'];
const PACE_DELAY_MS = 45;

// Per-admin active broadcast sessions: Map<adminTgIdString, sessionObj>
const broadcastSessions = new Map();

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getTargetLabel(target) {
  const t = String(target || 'ALL').toUpperCase();
  if (t === 'ALL') return 'Barcha foydalanuvchilar';
  if (['A', 'B', 'C', 'D'].includes(t)) return `Faqat ${t} Liga`;
  return 'Barcha foydalanuvchilar';
}

/**
 * Returns deduplicated list of numeric Telegram IDs eligible to receive a broadcast.
 */
function getBroadcastRecipients(target = 'ALL') {
  const t = String(target || 'ALL').toUpperCase();
  const ids = new Set();

  if (t === 'ALL') {
    const botRows = db.prepare(`
      SELECT telegram_id FROM bot_users
      WHERE is_blocked = 0 AND telegram_id IS NOT NULL
    `).all();
    for (const r of botRows) {
      const id = String(r.telegram_id || '').trim();
      if (/^\d+$/.test(id)) ids.add(id);
    }

    // Also include any active participant with numeric telegram_id not marked blocked
    const partRows = db.prepare(`
      SELECT DISTINCT p.telegram_id
      FROM participants p
      LEFT JOIN bot_users b ON b.telegram_id = p.telegram_id
      WHERE p.status != 'removed'
        AND p.telegram_id IS NOT NULL
        AND COALESCE(b.is_blocked, 0) = 0
    `).all();
    for (const r of partRows) {
      const id = String(r.telegram_id || '').trim();
      if (/^\d+$/.test(id)) ids.add(id);
    }
    return Array.from(ids);
  }

  if (['A', 'B', 'C', 'D'].includes(t)) {
    const rows = db.prepare(`
      SELECT DISTINCT p.telegram_id
      FROM participants p
      JOIN leagues l ON p.league_id = l.id
      LEFT JOIN bot_users b ON b.telegram_id = p.telegram_id
      WHERE UPPER(COALESCE(l.code, 'A')) = ?
        AND l.status != 'completed'
        AND p.status = 'active'
        AND p.telegram_id IS NOT NULL
        AND COALESCE(b.is_blocked, 0) = 0
    `).all(t);
    for (const r of rows) {
      const id = String(r.telegram_id || '').trim();
      if (/^\d+$/.test(id)) ids.add(id);
    }
    return Array.from(ids);
  }

  return [];
}

function getAudienceCounts() {
  return {
    ALL: getBroadcastRecipients('ALL').length,
    A: getBroadcastRecipients('A').length,
    B: getBroadcastRecipients('B').length,
    C: getBroadcastRecipients('C').length,
    D: getBroadcastRecipients('D').length
  };
}

function isBlockedOrUnreachableError(err) {
  const code = err?.response?.error_code || err?.code;
  const desc = String(err?.response?.description || err?.message || '').toLowerCase();
  if (code === 403) return true;
  if (desc.includes('bot was blocked')) return true;
  if (desc.includes('user is deactivated')) return true;
  if (desc.includes('chat not found')) return true;
  if (desc.includes('forbidden')) return true;
  if (desc.includes("bot can't initiate conversation")) return true;
  return false;
}

/**
 * Execute broadcast using Telegram copyMessage so text formatting, photos, videos,
 * captions, voice messages, documents, and forwards preserve 100% fidelity.
 */
async function executeBroadcast({ telegram, sourceChatId, sourceMessageId, target, paceMs = PACE_DELAY_MS }) {
  const recipients = getBroadcastRecipients(target);
  let sentCount = 0;
  let failedCount = 0;
  let blockedMarked = 0;

  for (let i = 0; i < recipients.length; i++) {
    const targetChatId = recipients[i];
    try {
      await telegram.copyMessage(targetChatId, sourceChatId, sourceMessageId);
      sentCount += 1;
    } catch (err) {
      const code = err?.response?.error_code || err?.code;
      const retryAfter = err?.response?.parameters?.retry_after;
      if (code === 429 && Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 30) {
        await sleep((retryAfter * 1000) + 150);
        try {
          await telegram.copyMessage(targetChatId, sourceChatId, sourceMessageId);
          sentCount += 1;
        } catch (retryErr) {
          failedCount += 1;
          if (isBlockedOrUnreachableError(retryErr)) {
            db.markBotUserBlocked(targetChatId);
            blockedMarked += 1;
          }
        }
      } else {
        failedCount += 1;
        if (isBlockedOrUnreachableError(err)) {
          db.markBotUserBlocked(targetChatId);
          blockedMarked += 1;
        }
      }
    }

    if (paceMs > 0 && i < recipients.length - 1) {
      await sleep(paceMs);
    }
  }

  if (blockedMarked > 0) {
    scheduleNeonSync('broadcast_mark_blocked');
  }

  return {
    target: String(target || 'ALL').toUpperCase(),
    targetLabel: getTargetLabel(target),
    total: recipients.length,
    sent: sentCount,
    failed: failedCount,
    blockedMarked
  };
}

module.exports = {
  VALID_TARGETS,
  PACE_DELAY_MS,
  broadcastSessions,
  getTargetLabel,
  getBroadcastRecipients,
  getAudienceCounts,
  isBlockedOrUnreachableError,
  executeBroadcast
};
