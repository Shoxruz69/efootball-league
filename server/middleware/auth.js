const crypto = require('crypto');
const config = require('../config');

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

  // Default unauthenticated state
  req.isAdmin = false;
  req.isAdminSession = false;
  req.isAuthenticated = false;
  req.telegramUser = null;

  // 1. Check Web Admin Session (Header or Cookie)
  if (sessionToken && validateAdminSession(sessionToken)) {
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
      req.telegramUser = validatedUser;
      req.isAuthenticated = true;
      // Grant admin ONLY if verified Telegram ID matches ADMIN_TELEGRAM_IDS
      req.isAdmin = config.adminId.includes(String(validatedUser.id));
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
  createAdminSession,
  validateAdminSession,
  destroyAdminSession
};
