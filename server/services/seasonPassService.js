const db = require('../db');
const { scheduleNeonSync } = require('./neonSync');

const CURRENT_PASS_SEASON = '2-mavsum';
const DEFAULT_PASS_AMOUNT = 25000;

function cleanUsername(raw) {
  if (!raw) return '';
  return String(raw).trim().replace(/^@+/, '');
}

function resolveTelegramIdByUsername(username, dbRef = db) {
  const cleanU = cleanUsername(username);
  if (!cleanU) return null;

  try {
    const bu = dbRef.prepare(`
      SELECT telegram_id FROM bot_users
      WHERE LOWER(REPLACE(COALESCE(username, ''), '@', '')) = LOWER(?)
      ORDER BY last_seen_at DESC
      LIMIT 1
    `).get(cleanU);
    if (bu && /^\d+$/.test(String(bu.telegram_id || '').trim())) {
      return String(bu.telegram_id).trim();
    }
  } catch (e) {}

  try {
    const p = dbRef.prepare(`
      SELECT telegram_id FROM participants
      WHERE LOWER(REPLACE(COALESCE(username, ''), '@', '')) = LOWER(?)
        AND telegram_id IS NOT NULL AND TRIM(telegram_id) != ''
      ORDER BY id DESC
      LIMIT 1
    `).get(cleanU);
    if (p && /^\d+$/.test(String(p.telegram_id || '').trim())) {
      return String(p.telegram_id).trim();
    }
  } catch (e) {}

  try {
    const pr = dbRef.prepare(`
      SELECT telegram_id FROM payment_requests
      WHERE LOWER(REPLACE(COALESCE(username, ''), '@', '')) = LOWER(?)
        AND telegram_id IS NOT NULL AND TRIM(telegram_id) != ''
      ORDER BY id DESC
      LIMIT 1
    `).get(cleanU);
    if (pr && /^\d+$/.test(String(pr.telegram_id || '').trim())) {
      return String(pr.telegram_id).trim();
    }
  } catch (e) {}

  return null;
}

/**
 * Find an existing pass (unused by default) for a given telegramId / username + seasonKey.
 * If matched by username while telegram_id was still NULL, binds telegram_id automatically.
 */
function findActiveSeasonPass(telegramId = null, username = null, seasonKey = CURRENT_PASS_SEASON, options = {}) {
  const { dbRef = db, includeUsed = false, skipSync = false } = options || {};
  const tg = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  const isRealTg = /^\d+$/.test(tg);
  const cleanU = cleanUsername(username);
  const sk = String(seasonKey || CURRENT_PASS_SEASON).trim();

  if (!isRealTg && !cleanU) return null;

  const usedClause = includeUsed ? '' : 'AND used_participant_id IS NULL';

  let row = null;
  try {
    if (isRealTg) {
      row = dbRef.prepare(`
        SELECT * FROM season_passes
        WHERE season_key = ? AND TRIM(COALESCE(telegram_id, '')) = ? ${usedClause}
        ORDER BY id DESC
        LIMIT 1
      `).get(sk, tg);
    }

    if (!row && cleanU) {
      row = dbRef.prepare(`
        SELECT * FROM season_passes
        WHERE season_key = ? AND LOWER(REPLACE(COALESCE(username, ''), '@', '')) = LOWER(?) ${usedClause}
        ORDER BY id DESC
        LIMIT 1
      `).get(sk, cleanU);
    }

    // Auto-bind telegram_id or username when user logs in via Telegram Mini App
    if (row && ((isRealTg && !row.telegram_id) || (cleanU && !row.username))) {
      dbRef.prepare(`
        UPDATE season_passes
        SET telegram_id = COALESCE(NULLIF(TRIM(telegram_id), ''), ?),
            username = COALESCE(NULLIF(TRIM(username), ''), ?)
        WHERE id = ?
      `).run(isRealTg ? tg : null, cleanU || null, row.id);
      row = dbRef.prepare('SELECT * FROM season_passes WHERE id = ?').get(row.id);
      if (!skipSync) {
        try { scheduleNeonSync('season_passes_bind'); } catch (e) {}
      }
    }
  } catch (e) {
    return null;
  }

  return row || null;
}

/**
 * Grant or idempotently ensure a Season Pass for a player.
 * Never creates duplicates for the same (telegram_id | username, season_key).
 */
function grantSeasonPass(
  {
    telegramId = null,
    username = null,
    seasonKey = CURRENT_PASS_SEASON,
    source = 'paid',
    amount = DEFAULT_PASS_AMOUNT
  } = {},
  options = {}
) {
  const { dbRef = db, skipSync = false } = options || {};
  const sk = String(seasonKey || CURRENT_PASS_SEASON).trim();
  const cleanU = cleanUsername(username);
  let tg = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (!/^\d+$/.test(tg)) {
    tg = resolveTelegramIdByUsername(cleanU, dbRef) || '';
  }

  if (!tg && !cleanU) {
    const err = new Error("Chipta berish uchun @username yoki Telegram ID kiritilishi shart.");
    err.statusCode = 400;
    throw err;
  }

  const validSources = ['paid', 'champion_free', 'admin_grant'];
  const safeSource = validSources.includes(source) ? source : 'paid';
  const safeAmount = safeSource === 'champion_free'
    ? 0
    : (Number.isFinite(Number(amount)) && Number(amount) >= 0 ? Math.round(Number(amount)) : DEFAULT_PASS_AMOUNT);

  const existing = findActiveSeasonPass(tg || null, cleanU || null, sk, { dbRef, includeUsed: true, skipSync: true });
  if (existing) {
    let changed = false;
    const nextTg = existing.telegram_id || (tg || null);
    const nextU = existing.username || (cleanU || null);
    if (nextTg !== existing.telegram_id || nextU !== existing.username) {
      dbRef.prepare('UPDATE season_passes SET telegram_id = ?, username = ? WHERE id = ?').run(nextTg, nextU, existing.id);
      changed = true;
    }
    const fresh = dbRef.prepare('SELECT * FROM season_passes WHERE id = ?').get(existing.id);
    if (changed && !skipSync) {
      try { scheduleNeonSync('season_passes'); } catch (e) {}
    }
    return { pass: fresh, created: false, changed };
  }

  const info = dbRef.prepare(`
    INSERT INTO season_passes (telegram_id, username, season_key, source, amount, granted_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
  `).run(tg || null, cleanU || null, sk, safeSource, safeAmount);

  const created = dbRef.prepare('SELECT * FROM season_passes WHERE id = ?').get(info.lastInsertRowid);
  if (!skipSync) {
    try { scheduleNeonSync('season_passes'); } catch (e) {}
  }
  return { pass: created, created: true, changed: true };
}

function markSeasonPassUsed(passId, leagueId, participantId, options = {}) {
  const { dbRef = db, skipSync = false } = options || {};
  const id = parseInt(passId, 10);
  if (!Number.isFinite(id)) return false;
  dbRef.prepare(`
    UPDATE season_passes
    SET used_league_id = ?, used_participant_id = ?
    WHERE id = ?
  `).run(leagueId || null, participantId || null, id);
  if (!skipSync) {
    try { scheduleNeonSync('season_passes_used'); } catch (e) {}
  }
  return true;
}

function listSeasonPasses(seasonKey = CURRENT_PASS_SEASON, dbRef = db) {
  const sk = String(seasonKey || CURRENT_PASS_SEASON).trim();
  try {
    return dbRef.prepare(`
      SELECT sp.*,
             l.code as used_league_code,
             p.club_name as used_club_name,
             p.player_name as used_player_name
      FROM season_passes sp
      LEFT JOIN leagues l ON sp.used_league_id = l.id
      LEFT JOIN participants p ON sp.used_participant_id = p.id
      WHERE sp.season_key = ?
      ORDER BY CASE WHEN sp.used_participant_id IS NULL THEN 0 ELSE 1 END, sp.id DESC
    `).all(sk);
  } catch (e) {
    return [];
  }
}

function deleteSeasonPass(passId, options = {}) {
  const { dbRef = db, skipSync = false } = options || {};
  const id = parseInt(passId, 10);
  if (!Number.isFinite(id)) return false;
  const info = dbRef.prepare('DELETE FROM season_passes WHERE id = ?').run(id);
  if (info.changes > 0 && !skipSync) {
    try { scheduleNeonSync('season_passes_delete'); } catch (e) {}
  }
  return info.changes > 0;
}

/**
 * Startup backfill (safe & idempotent):
 * 1) Every approved entry / pre_registration payment_request gets a '2-mavsum' paid pass.
 * 2) Guarantees @Asadbee3333 (case-insensitive) has a '2-mavsum' paid pass (25 000 so'm).
 */
function backfillSeasonPasses(options = {}) {
  const { dbRef = db, skipSync = false } = options || {};
  let insertedCount = 0;
  let updatedCount = 0;

  try {
    // 1. Approved entry / pre-registration payments
    const approvedRows = dbRef.prepare(`
      SELECT telegram_id, username, nickname, amount
      FROM payment_requests
      WHERE status = 'approved'
        AND COALESCE(request_type, 'entry') IN ('entry', 'pre_registration')
      ORDER BY id ASC
    `).all();

    for (const r of approvedRows) {
      const u = cleanUsername(r.username) || (String(r.nickname || '').startsWith('@') ? cleanUsername(r.nickname) : '');
      const tg = r.telegram_id ? String(r.telegram_id).trim() : null;
      if (!tg && !u) continue;
      const res = grantSeasonPass(
        {
          telegramId: tg,
          username: u || null,
          seasonKey: CURRENT_PASS_SEASON,
          source: 'paid',
          amount: Number(r.amount) > 0 ? Number(r.amount) : DEFAULT_PASS_AMOUNT
        },
        { dbRef, skipSync: true }
      );
      if (res.created) insertedCount++;
      else if (res.changed) updatedCount++;
    }
  } catch (err) {
    console.warn('[SeasonPass] Approved payments backfill warning:', err.message);
  }

  try {
    // 2. Guarantee @Asadbee3333 2-mavsum paid ticket (case-insensitive, auto-attaches telegram_id if found)
    const asadRes = grantSeasonPass(
      {
        telegramId: resolveTelegramIdByUsername('Asadbee3333', dbRef),
        username: 'Asadbee3333',
        seasonKey: CURRENT_PASS_SEASON,
        source: 'paid',
        amount: DEFAULT_PASS_AMOUNT
      },
      { dbRef, skipSync: true }
    );
    if (asadRes.created) insertedCount++;
    else if (asadRes.changed) updatedCount++;
  } catch (err) {
    console.warn('[SeasonPass] Asadbee3333 backfill warning:', err.message);
  }

  const changed = insertedCount > 0 || updatedCount > 0;
  if (changed && !skipSync) {
    try { scheduleNeonSync('backfill_season_passes'); } catch (e) {}
  }

  return { insertedCount, updatedCount, changed };
}

module.exports = {
  CURRENT_PASS_SEASON,
  DEFAULT_PASS_AMOUNT,
  cleanUsername,
  resolveTelegramIdByUsername,
  findActiveSeasonPass,
  grantSeasonPass,
  markSeasonPassUsed,
  listSeasonPasses,
  deleteSeasonPass,
  backfillSeasonPasses
};
