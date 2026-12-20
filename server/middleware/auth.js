const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { scheduleNeonSync } = require('../services/neonSync');

/**
 * Automatically binds a verified Telegram user's numeric telegram_id to a
 * pre-seeded participant row matching LOWER(username) when telegram_id is
 * not yet linked (NULL, empty, or placeholder like pending_* / import_* / manual_*).
 */
function autoLinkParticipantByUsername(tgUser) {
  if (!tgUser || tgUser.id === undefined || tgUser.id === null) return 0;
  const tgId = String(tgUser.id).trim();
  if (!/^\d+$/.test(tgId)) return 0;

  const rawUsername = tgUser.username ? String(tgUser.username).trim().replace(/^@+/, '') : '';
  if (!rawUsername) return 0;

  try {
    const candidates = db.prepare(`
      SELECT id, league_id, telegram_id, username, first_name, player_name
      FROM participants
      WHERE status != 'removed'
        AND username IS NOT NULL
        AND TRIM(username) != ''
        AND LOWER(TRIM(REPLACE(username, '@', ''))) = LOWER(?)
        AND (
          telegram_id IS NULL
          OR TRIM(telegram_id) = ''
          OR telegram_id LIKE 'pending_%'
          OR telegram_id LIKE 'import_%'
          OR telegram_id LIKE 'manual_%'
        )
    `).all(rawUsername);

    if (!candidates || candidates.length === 0) return 0;

    const cleanFirstName = tgUser.first_name ? String(tgUser.first_name).trim().slice(0, 64) : null;
    let linkedCount = 0;

    const linkTx = db.transaction(() => {
      for (const row of candidates) {
        // Ensure no other non-removed row in the same league already holds this telegram_id
        const activeConflict = db.prepare(`
          SELECT id FROM participants
          WHERE league_id = ? AND telegram_id = ? AND id != ? AND status != 'removed'
          LIMIT 1
        `).get(row.league_id, tgId, row.id);
        if (activeConflict) continue;

        // If an old removed row holds this (league_id, telegram_id), vacate its key safely
        const removedConflict = db.prepare(`
          SELECT id FROM participants
          WHERE league_id = ? AND telegram_id = ? AND id != ? AND status = 'removed'
          LIMIT 1
        `).get(row.league_id, tgId, row.id);
        if (removedConflict) {
          db.prepare('UPDATE participants SET telegram_id = ? WHERE id = ?')
            .run(`removed_${tgId}_${removedConflict.id}`, removedConflict.id);
        }

        db.prepare(`
          UPDATE participants
          SET telegram_id = ?,
              username = ?,
              first_name = COALESCE(NULLIF(?, ''), first_name)
          WHERE id = ?
        `).run(tgId, rawUsername, cleanFirstName || '', row.id);

        linkedCount += 1;
        console.log(`🔗 [AUTO-LINK] @${rawUsername} -> telegram_id=${tgId} (participant #${row.id}, league #${row.league_id})`);
      }
    });

    linkTx();

    if (linkedCount > 0) {
      scheduleNeonSync('auto_link_telegram_id');
    }
    return linkedCount;
  } catch (err) {
    console.warn('Auto-link username warning:', err.message);
    return 0;
  }
}

/**
 * Automatically synchronizes a verified Telegram user's latest @username and first_name
 * into all of their non-removed participant rows whenever they open the Mini App or bot.
 * Also upgrades auto-generated player_name ('ID_...', '@old_username', or old first_name)
 * when the player sets or changes their Telegram @username.
 * Only writes & triggers Neon sync when something actually changed.
 */
function syncParticipantTelegramProfile(tgUser) {
  if (!tgUser || tgUser.id === undefined || tgUser.id === null) return 0;
  const tgId = String(tgUser.id).trim();
  if (!/^\d+$/.test(tgId)) return 0;

  const newUsername = tgUser.username ? String(tgUser.username).trim().replace(/^@+/, '') : null;
  const newFirstName = tgUser.first_name ? String(tgUser.first_name).trim().slice(0, 64) : null;

  try {
    const rows = db.prepare(`
      SELECT id, league_id, username, first_name, player_name
      FROM participants
      WHERE telegram_id = ? AND status != 'removed'
    `).all(tgId);

    if (!rows || rows.length === 0) return 0;

    let updatedCount = 0;
    const syncTx = db.transaction(() => {
      for (const row of rows) {
        const curUsername = row.username ? String(row.username).trim().replace(/^@+/, '') : null;
        const curFirstName = row.first_name ? String(row.first_name).trim() : null;
        const curPlayerName = String(row.player_name || '').trim();

        const usernameChanged = (curUsername || null) !== (newUsername || null);
        const firstNameChanged = Boolean(newFirstName) && curFirstName !== newFirstName;

        let nextPlayerName = curPlayerName;
        if (newUsername && usernameChanged) {
          const isAutoName =
            !curPlayerName ||
            curPlayerName === `ID_${tgId}` ||
            (curUsername && curPlayerName.toLowerCase() === `@${curUsername.toLowerCase()}`) ||
            (curFirstName && curPlayerName.toLowerCase() === curFirstName.toLowerCase());
          if (isAutoName) {
            const candidate = `@${newUsername}`;
            const dup = db.prepare(`
              SELECT id FROM participants
              WHERE league_id = ? AND id != ? AND status != 'removed' AND LOWER(TRIM(player_name)) = LOWER(?)
              LIMIT 1
            `).get(row.league_id, row.id, candidate);
            if (!dup) {
              nextPlayerName = candidate;
            }
          }
        }

        const playerNameChanged = nextPlayerName !== curPlayerName;
        if (!usernameChanged && !firstNameChanged && !playerNameChanged) {
          continue;
        }

        db.prepare(`
          UPDATE participants
          SET username = ?,
              first_name = COALESCE(NULLIF(?, ''), first_name),
              player_name = ?
          WHERE id = ?
        `).run(newUsername, newFirstName || '', nextPlayerName, row.id);

        updatedCount += 1;
        console.log(`🔄 [PROFILE-SYNC] telegram_id=${tgId} (participant #${row.id}): @${curUsername || 'none'} -> @${newUsername || 'none'}`);
      }
    });

    syncTx();

    if (updatedCount > 0) {
      scheduleNeonSync('sync_telegram_profile');
    }
    return updatedCount;
  } catch (err) {
    console.warn('Telegram profile sync warning:', err.message);
    return 0;
  }
}

// In-memory server-side session store for Web Admin (token -> { createdAt, expiresAt })
const adminSessions = new Map();
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function createAdminSession() {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  adminSessions.set(token, {
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS
  });
  return token;
}

function validateAdminSession(token) {
  if (!token || typeof token !== 'string') return false;
  const session = adminSessions.get(token);
  if (!session) return false;
  if (Date.now() > session.expiresAt) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

function destroyAdminSession(token) {
  if (token) {
    adminSessions.delete(token);
  }
}

// Clean up expired sessions every hour
setInterval(() => {
  const now = Date.now();
  for (const [token, session] of adminSessions.entries()) {
    if (now > session.expiresAt) {
      adminSessions.delete(token);
    }
  }
}, 60 * 60 * 1000);

const INIT_DATA_MAX_AGE_SEC = 24 * 60 * 60; // 24 hours
const INIT_DATA_FUTURE_SKEW_SEC = 300; // 5 minutes clock skew tolerance

/**
 * Validate Telegram Mini App initData signature cryptographically
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * Rejects missing/invalid signature or auth_date older than 24 hours.
 */
function validateTelegramInitData(initData, botToken) {
  if (!initData || typeof initData !== 'string' || !botToken) return null;

  try {
    const urlParams = new URLSearchParams(initData);
    const hash = urlParams.get('hash');
    if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;

    // Validate auth_date (must exist and not be older than 24 hours)
    const authDateStr = urlParams.get('auth_date');
    if (!authDateStr) return null;
    const authDate = parseInt(authDateStr, 10);
    if (!Number.isFinite(authDate) || authDate <= 0) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - authDate > INIT_DATA_MAX_AGE_SEC) return null;
    if (authDate - nowSec > INIT_DATA_FUTURE_SKEW_SEC) return null;

    urlParams.delete('hash');

    const dataCheckArr = [];
    urlParams.sort();
    for (const [key, value] of urlParams.entries()) {
      dataCheckArr.push(`${key}=${value}`);
    }
    const dataCheckString = dataCheckArr.join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const calculatedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

    const calculatedBuf = Buffer.from(calculatedHash, 'hex');
    const providedBuf = Buffer.from(hash.toLowerCase(), 'hex');

    if (calculatedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(calculatedBuf, providedBuf)) {
      return null;
    }

    const userStr = urlParams.get('user');
    if (!userStr) return null;
    const user = JSON.parse(userStr);
    if (!user || user.id === undefined || user.id === null) return null;
    return user;
  } catch (err) {
    console.error('Telegram initData tekshirishda xatolik:', err.message);
  }
  return null;
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach(c => {
    const idx = c.indexOf('=');
    if (idx > 0) {
      const k = c.slice(0, idx).trim();
      const v = c.slice(idx + 1).trim();
      if (k && v) {
        try {
          cookies[k] = decodeURIComponent(v);
        } catch (e) {
          cookies[k] = v;
        }
      }
    }
  });
  return cookies;
}

/**
 * Express middleware to identify Telegram user and Admin privileges.
 * Security Guarantee:
 * - Unverified client headers (e.g. x-telegram-user) are NEVER trusted.
 * - Telegram users are identified ONLY via cryptographically verified x-telegram-init-data (HMAC-SHA256 + 24h auth_date).
 * - Web Admin rights are granted ONLY via a valid, unexpired server session token.
 */
function authMiddleware(req, res, next) {
  const initData = req.headers['x-telegram-init-data'];
  const cookies = parseCookies(req.headers.cookie);
  const sessionToken = req.headers['x-admin-token'] || cookies['admin_session'];

  const fullPath = String(req.originalUrl || req.url || req.path || '');
  const isAdminRoute = fullPath.startsWith('/api/admin') || String(req.path || '').startsWith('/admin');
  const isPreviewPlayer = !isAdminRoute && (
    String(req.headers['x-preview-player'] || '') === '1' ||
    String(req.query?.preview_player || '') === '1'
  );

  // Default unauthenticated state
  req.isAdmin = false;
  req.isAdminSession = false;
  req.isAuthenticated = false;
  req.isPlayerPreview = isPreviewPlayer;
  req.telegramUser = null;

  // 1. Check Web Admin Session (Header or Cookie) — bypassed on non-/api/admin routes during Player Preview Mode
  if (!isPreviewPlayer && sessionToken && validateAdminSession(sessionToken)) {
    req.isAdmin = true;
    req.isAdminSession = true;
    req.isAuthenticated = true;
    req.adminToken = sessionToken;
    req.telegramUser = {
      id: 'admin_web',
      first_name: 'Liga Admini',
      username: 'admin'
    };
    return next();
  }

  // 2. Check official Telegram WebApp initData (Cryptographic HMAC-SHA256 validation)
  if (initData && config.botToken) {
    const validatedUser = validateTelegramInitData(initData, config.botToken);
    if (validatedUser) {
      // Capture numeric user in bot_users if not already stored (zero write when already present)
      try {
        const vTgId = String(validatedUser.id || '').trim();
        if (/^\d+$/.test(vTgId)) {
          const exists = db.prepare('SELECT 1 FROM bot_users WHERE telegram_id = ? LIMIT 1').get(vTgId);
          if (!exists && typeof db.upsertBotUser === 'function') {
            db.upsertBotUser(validatedUser);
            scheduleNeonSync('auth_capture_bot_user');
          }
        }
      } catch (e) {}
      // Auto-link pre-seeded participant by LOWER(username) if telegram_id not yet bound
      autoLinkParticipantByUsername(validatedUser);
      // Auto-sync latest Telegram @username & first_name if the player added/changed them
      syncParticipantTelegramProfile(validatedUser);
      req.telegramUser = validatedUser;
      req.isAuthenticated = true;
      // Grant admin ONLY if verified Telegram ID matches ADMIN_TELEGRAM_IDS AND NOT in Player Preview Mode
      if (isPreviewPlayer) {
        req.isAdmin = false;
        req.isAdminSession = false;
      } else {
        req.isAdmin = config.adminId.includes(String(validatedUser.id));
      }
      return next();
    }
  }

  next();
}

/**
 * Route-level middleware requiring a verified Telegram user or Admin session.
 */
function requireAuth(req, res, next) {
  if (!req.isAuthenticated || !req.telegramUser || !req.telegramUser.id) {
    return res.status(401).json({
      success: false,
      code: 'UNAUTHORIZED',
      message: 'Autentifikatsiya talab qilinadi. Ilovani Telegram bot ichidan oching.'
    });
  }
  next();
}

module.exports = {
  authMiddleware,
  requireAuth,
  validateTelegramInitData,
  autoLinkParticipantByUsername,
  syncParticipantTelegramProfile,
  createAdminSession,
  validateAdminSession,
  destroyAdminSession
};
