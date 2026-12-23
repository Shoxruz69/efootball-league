const db = require('../db');
const config = require('../config');
const { scheduleNeonSync } = require('./neonSync');
const { broadcast } = require('./websocket');
const { createAppButton } = require('./botNotifier');

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

const SETTING_KEYS = {
  ENABLED: 'premiere_enabled',
  OPEN_AT: 'next_season_open_at',
  TITLE: 'premiere_title',
  VIP_NOTIFIED_AT: 'premiere_vip_notified_at',
  PUBLIC_NOTIFIED_AT: 'premiere_public_notified_at'
};

const DEFAULT_PREMIERE_TITLE = '2-Mavsum (2027) Premyerasi';

let _watcherTimer = null;
let _watcherBusy = false;

/**
 * Normalize an incoming open_at date string (e.g. "2027-01-05T20:00" from datetime-local
 * or "2027-01-05T20:00:00+05:00") into an explicit ISO string anchored to Asia/Tashkent (+05:00)
 * when no timezone offset is present.
 */
function normalizeOpenAt(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';

  // Already has explicit timezone (Z or +HH:MM / -HH:MM)
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) return '';
    return s;
  }

  // Format: YYYY-MM-DD[T ]HH:mm(:ss)?
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (m) {
    const sec = m[3] || '00';
    const iso = `${m[1]}T${m[2]}:${sec}+05:00`;
    return Number.isFinite(Date.parse(iso)) ? iso : '';
  }

  const parsed = Date.parse(s);
  if (!Number.isFinite(parsed)) return '';
  return formatMsToTashkentIso(parsed);
}

function formatMsToTashkentIso(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + TASHKENT_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  const Y = d.getUTCFullYear();
  const M = pad(d.getUTCMonth() + 1);
  const D = pad(d.getUTCDate());
  const h = pad(d.getUTCHours());
  const min = pad(d.getUTCMinutes());
  const sec = pad(d.getUTCSeconds());
  return `${Y}-${M}-${D}T${h}:${min}:${sec}+05:00`;
}

function toTashkentInputValue(isoStr) {
  const ms = Date.parse(String(isoStr || ''));
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + TASHKENT_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function getSystemSettingSafe(dbRef, key, fallback = '') {
  if (dbRef && typeof dbRef.getSystemSetting === 'function') {
    const val = dbRef.getSystemSetting(key, fallback);
    return val === null || val === undefined ? fallback : String(val);
  }
  try {
    const row = dbRef.prepare('SELECT value FROM system_settings WHERE key = ? LIMIT 1').get(key);
    return row && row.value !== undefined && row.value !== null ? String(row.value) : fallback;
  } catch (e) {
    return fallback;
  }
}

function setSystemSettingSafe(dbRef, key, value) {
  const strVal = value === null || value === undefined ? '' : String(value);
  if (dbRef && typeof dbRef.setSystemSetting === 'function') {
    dbRef.setSystemSetting(key, strVal);
    return;
  }
  dbRef.prepare(`
    INSERT INTO system_settings (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(String(key), strVal);
}

/**
 * Deterministic VIP check against provided server `nowMs` (works in production & unit tests).
 */
function getUserVipStatusAt(telegramId, nowMs = Date.now(), dbRef = db) {
  const tg = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (!tg) return { isVip: false, vipType: 'none', vipExpiresAt: null };

  try {
    const rows = dbRef.prepare(`
      SELECT vip_type, vip_expires_at
      FROM participants
      WHERE telegram_id = ? AND status != 'removed' AND vip_type IS NOT NULL AND vip_type != 'none'
      ORDER BY CASE vip_type WHEN 'permanent' THEN 0 ELSE 1 END, id DESC
    `).all(tg);

    for (const r of rows) {
      if (r.vip_type === 'permanent' || r.vip_type === 'tournament') {
        if (!r.vip_expires_at) {
          return { isVip: true, vipType: r.vip_type, vipExpiresAt: null };
        }
        const expMs = Date.parse(r.vip_expires_at);
        if (Number.isFinite(expMs) && expMs > nowMs) {
          return { isVip: true, vipType: r.vip_type, vipExpiresAt: r.vip_expires_at };
        }
      }
    }
  } catch (e) {}

  return { isVip: false, vipType: 'none', vipExpiresAt: null };
}

/**
 * Check if the user is a reigning champion in `reigning_titles`
 * (4 league 1st places + ChL + Challenge winners).
 */
function getUserReigningTitles(telegramId, dbRef = db) {
  const tg = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (!tg || tg.startsWith('vacant_') || tg.startsWith('seed_')) return [];

  try {
    const rows = dbRef.prepare(`
      SELECT rt.title_key, rt.club_name, rt.player_name, rt.season_label, rt.awarded_at
      FROM reigning_titles rt
      LEFT JOIN participants p ON rt.participant_id = p.id
      WHERE TRIM(COALESCE(rt.telegram_id, '')) = ?
         OR TRIM(COALESCE(p.telegram_id, '')) = ?
    `).all(tg, tg);
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    return [];
  }
}

/**
 * Read raw premiere configuration for Admin Overview & internal checks.
 */
function getPremiereConfig(dbRef = db, nowMs = Date.now()) {
  const rawEnabled = getSystemSettingSafe(dbRef, SETTING_KEYS.ENABLED, '0') === '1';
  const openAt = getSystemSettingSafe(dbRef, SETTING_KEYS.OPEN_AT, '').trim();
  const title = getSystemSettingSafe(dbRef, SETTING_KEYS.TITLE, DEFAULT_PREMIERE_TITLE).trim() || DEFAULT_PREMIERE_TITLE;
  const vipNotifiedAt = getSystemSettingSafe(dbRef, SETTING_KEYS.VIP_NOTIFIED_AT, '').trim();
  const publicNotifiedAt = getSystemSettingSafe(dbRef, SETTING_KEYS.PUBLIC_NOTIFIED_AT, '').trim();

  const publicOpenMs = openAt ? Date.parse(openAt) : NaN;
  const hasValidDate = Number.isFinite(publicOpenMs);
  const enabled = Boolean(rawEnabled && hasValidDate);
  const vipOpenMs = hasValidDate ? (publicOpenMs - ONE_DAY_MS) : null;

  let phase = 'open';
  if (enabled) {
    if (nowMs < vipOpenMs) {
      phase = 'countdown';
    } else if (nowMs < publicOpenMs) {
      phase = 'vip_early';
    } else {
      phase = 'open';
    }
  }

  return {
    enabled,
    rawEnabled,
    title,
    openAt,
    openAtInput: toTashkentInputValue(openAt),
    vipOpenAt: vipOpenMs ? formatMsToTashkentIso(vipOpenMs) : '',
    vipOpenMs,
    publicOpenMs: hasValidDate ? publicOpenMs : null,
    phase,
    serverNowMs: nowMs,
    vipNotifiedAt,
    publicNotifiedAt
  };
}

/**
 * Strictly compute Premiere state from SERVER TIME (`nowMs = Date.now()`).
 * Client clock tampering can never bypass this gate.
 */
function getPremiereState(telegramId = null, options = {}) {
  const { isAdmin = false, nowMs = Date.now(), dbRef = db } = options || {};
  const cfg = getPremiereConfig(dbRef, nowMs);

  const vipInfo = getUserVipStatusAt(telegramId, nowMs, dbRef);
  const reigningTitles = getUserReigningTitles(telegramId, dbRef);
  const isReigningChampion = reigningTitles.length > 0;
  const isFreeChampion = isReigningChampion;

  let canRegister = true;
  if (cfg.enabled) {
    if (cfg.phase === 'countdown') {
      canRegister = Boolean(isAdmin);
    } else if (cfg.phase === 'vip_early') {
      canRegister = Boolean(vipInfo.isVip || isReigningChampion || isAdmin);
    } else {
      canRegister = true;
    }
  }

  return {
    enabled: cfg.enabled,
    title: cfg.title,
    openAt: cfg.openAt,
    openAtInput: cfg.openAtInput,
    phase: cfg.phase, // 'countdown' | 'vip_early' | 'open'
    canRegister,
    isVip: vipInfo.isVip,
    vipType: vipInfo.vipType,
    isReigningChampion,
    isFreeChampion,
    reigningTitles,
    serverNowMs: nowMs,
    vipOpenMs: cfg.vipOpenMs,
    publicOpenMs: cfg.publicOpenMs
  };
}

/**
 * Save Premiere settings from Admin Panel.
 * Resets one-time notification markers whenever launch date changes or Premiere is re-enabled.
 */
function savePremiereConfig(payload = {}, options = {}) {
  const { dbRef = db, skipSync = false } = options || {};
  const prev = getPremiereConfig(dbRef);

  const openNow = Boolean(payload.openNow || payload.open_now);
  if (openNow) {
    const titleVal = String(payload.title || prev.title || DEFAULT_PREMIERE_TITLE).trim().slice(0, 90) || DEFAULT_PREMIERE_TITLE;
    setSystemSettingSafe(dbRef, SETTING_KEYS.ENABLED, '0');
    setSystemSettingSafe(dbRef, SETTING_KEYS.TITLE, titleVal);
    if (!skipSync) {
      try { scheduleNeonSync('premiere_settings'); } catch (e) {}
    }
    const nextCfg = getPremiereConfig(dbRef);
    try { broadcast({ type: 'premiere_updated', premiere: nextCfg }); } catch (e) {}
    return nextCfg;
  }

  const enabledBool = payload.enabled === true || payload.enabled === '1' || payload.enabled === 1;
  const rawOpenAt = payload.open_at !== undefined ? payload.open_at : payload.openAt;
  const normalizedOpenAt = rawOpenAt !== undefined ? normalizeOpenAt(rawOpenAt) : prev.openAt;
  const titleVal = (payload.title !== undefined ? String(payload.title).trim() : prev.title).slice(0, 90) || DEFAULT_PREMIERE_TITLE;

  if (enabledBool && !normalizedOpenAt) {
    const err = new Error("Premyerani yoqish uchun ochilish sanasi va vaqtini kiriting (Asia/Tashkent).");
    err.statusCode = 400;
    throw err;
  }

  setSystemSettingSafe(dbRef, SETTING_KEYS.ENABLED, enabledBool ? '1' : '0');
  setSystemSettingSafe(dbRef, SETTING_KEYS.OPEN_AT, normalizedOpenAt);
  setSystemSettingSafe(dbRef, SETTING_KEYS.TITLE, titleVal);

  const dateChanged = normalizedOpenAt !== prev.openAt;
  const reEnabled = enabledBool && !prev.rawEnabled;
  if (dateChanged || reEnabled || payload.resetNotifications === true) {
    setSystemSettingSafe(dbRef, SETTING_KEYS.VIP_NOTIFIED_AT, '');
    setSystemSettingSafe(dbRef, SETTING_KEYS.PUBLIC_NOTIFIED_AT, '');
  }

  if (!skipSync) {
    try { scheduleNeonSync('premiere_settings'); } catch (e) {}
  }

  const updated = getPremiereConfig(dbRef);
  try { broadcast({ type: 'premiere_updated', premiere: updated }); } catch (e) {}
  return updated;
}

function collectActiveVipAndChampionIds(nowMs = Date.now(), dbRef = db) {
  const ids = new Set();
  try {
    const vipRows = dbRef.prepare(`
      SELECT DISTINCT telegram_id, vip_type, vip_expires_at
      FROM participants
      WHERE status != 'removed' AND vip_type IS NOT NULL AND vip_type != 'none'
    `).all();
    for (const r of vipRows) {
      const tg = String(r.telegram_id || '').trim();
      if (!/^\d+$/.test(tg)) continue;
      if (!r.vip_expires_at || Date.parse(r.vip_expires_at) > nowMs) {
        ids.add(tg);
      }
    }
  } catch (e) {}

  try {
    const champRows = dbRef.prepare('SELECT DISTINCT telegram_id FROM reigning_titles').all();
    for (const r of champRows) {
      const tg = String(r.telegram_id || '').trim();
      if (/^\d+$/.test(tg)) ids.add(tg);
    }
  } catch (e) {}

  return Array.from(ids);
}

function collectAllBotUserIds(dbRef = db) {
  const ids = new Set();
  try {
    const botRows = dbRef.prepare(`
      SELECT DISTINCT telegram_id FROM bot_users
      WHERE COALESCE(is_blocked, 0) = 0
    `).all();
    for (const r of botRows) {
      const tg = String(r.telegram_id || '').trim();
      if (/^\d+$/.test(tg)) ids.add(tg);
    }
  } catch (e) {}

  try {
    const partRows = dbRef.prepare(`
      SELECT DISTINCT telegram_id FROM participants
      WHERE status != 'removed'
    `).all();
    for (const r of partRows) {
      const tg = String(r.telegram_id || '').trim();
      if (/^\d+$/.test(tg)) ids.add(tg);
    }
  } catch (e) {}

  return Array.from(ids);
}

async function sendBatchNotifications(botInstance, chatIds, text, dbRef = db, delayMs = 45) {
  let sent = 0;
  let failed = 0;
  if (!botInstance || !botInstance.telegram || !Array.isArray(chatIds) || chatIds.length === 0) {
    return { sent, failed, total: chatIds ? chatIds.length : 0 };
  }

  const replyMarkup = {
    inline_keyboard: [[createAppButton('🏆 Turnirni ochish', config.miniAppUrl)]]
  };

  for (const chatId of chatIds) {
    try {
      await botInstance.telegram.sendMessage(chatId, text, {
        parse_mode: 'HTML',
        reply_markup: replyMarkup
      });
      sent += 1;
    } catch (err) {
      failed += 1;
      const errCode = Number(err?.response?.error_code || err?.code || 0);
      if (errCode === 403) {
        try {
          dbRef.prepare('UPDATE bot_users SET is_blocked = 1 WHERE telegram_id = ?').run(String(chatId));
        } catch (e) {}
      }
    }
    if (delayMs > 0 && chatIds.length > 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return { sent, failed, total: chatIds.length };
}

/**
 * Single tick of the Premiere notification watcher.
 * Strictly guarded by persisted `premiere_vip_notified_at` / `premiere_public_notified_at`
 * so notifications fire AT MOST ONCE per launch date.
 */
async function checkAndDispatchPremiereNotifications(botInstance, options = {}) {
  const { nowMs = Date.now(), dbRef = db, delayMs = 45, skipSync = false } = options || {};
  const cfg = getPremiereConfig(dbRef, nowMs);
  if (!cfg.enabled || !Number.isFinite(cfg.publicOpenMs) || !Number.isFinite(cfg.vipOpenMs)) {
    return { action: 'none' };
  }

  // 1) VIP 24-hour early access window opened
  if (nowMs >= cfg.vipOpenMs && nowMs < cfg.publicOpenMs && !cfg.vipNotifiedAt) {
    setSystemSettingSafe(dbRef, SETTING_KEYS.VIP_NOTIFIED_AT, new Date(nowMs).toISOString());
    if (!skipSync) {
      try { scheduleNeonSync('premiere_vip_notified'); } catch (e) {}
    }

    const vipIds = collectActiveVipAndChampionIds(nowMs, dbRef);
    const msg = '👑 <b>VIP ERTA KIRISH OCHILDI!</b> 24 soat davomida hammadan oldin kirib sevimli klubingizni band qiling! ⚽';
    const result = await sendBatchNotifications(botInstance, vipIds, msg, dbRef, delayMs);
    console.log(`👑 [Premiere] VIP erta kirish xabari yuborildi: ${result.sent}/${result.total}`);
    return { action: 'vip_notified', ...result };
  }

  // 2) Public launch opened for everyone
  if (nowMs >= cfg.publicOpenMs && !cfg.publicNotifiedAt) {
    setSystemSettingSafe(dbRef, SETTING_KEYS.PUBLIC_NOTIFIED_AT, new Date(nowMs).toISOString());
    if (!skipSync) {
      try { scheduleNeonSync('premiere_public_notified'); } catch (e) {}
    }

    const allIds = collectAllBotUserIds(dbRef);
    const msg = '🔥 <b>YANGI MAVSUM OCHILDI!</b> Premyera boshlandi — tezroq kirib liga va klubingizni tanlang! 🏆';
    const result = await sendBatchNotifications(botInstance, allIds, msg, dbRef, delayMs);
    console.log(`🔥 [Premiere] Umumiy ochilish xabari yuborildi: ${result.sent}/${result.total}`);
    return { action: 'public_notified', ...result };
  }

  return { action: 'idle' };
}

/**
 * Lightweight 60-second timer for Premiere launch notifications.
 */
function startPremiereWatcher(getBotFn) {
  if (_watcherTimer) return _watcherTimer;

  const tick = async () => {
    if (_watcherBusy) return;
    _watcherBusy = true;
    try {
      const botInstance = typeof getBotFn === 'function' ? getBotFn() : getBotFn;
      if (botInstance) {
        await checkAndDispatchPremiereNotifications(botInstance);
      }
    } catch (err) {
      console.warn('⚠️ [PremiereWatcher] tick xatoligi:', err?.message || err);
    } finally {
      _watcherBusy = false;
    }
  };

  _watcherTimer = setInterval(tick, 60 * 1000);
  if (typeof _watcherTimer.unref === 'function') {
    _watcherTimer.unref();
  }

  // Initial delayed check (12s after boot so bot is connected)
  const initialTimer = setTimeout(tick, 12 * 1000);
  if (typeof initialTimer.unref === 'function') {
    initialTimer.unref();
  }

  return _watcherTimer;
}

function stopPremiereWatcher() {
  if (_watcherTimer) {
    clearInterval(_watcherTimer);
    _watcherTimer = null;
  }
}

module.exports = {
  ONE_DAY_MS,
  SETTING_KEYS,
  DEFAULT_PREMIERE_TITLE,
  normalizeOpenAt,
  formatMsToTashkentIso,
  toTashkentInputValue,
  getUserVipStatusAt,
  getUserReigningTitles,
  getPremiereConfig,
  getPremiereState,
  savePremiereConfig,
  checkAndDispatchPremiereNotifications,
  startPremiereWatcher,
  stopPremiereWatcher
};
