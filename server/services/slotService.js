/**
 * League Match Slot Inheritance & Replacement Service
 *
 * Solves orphaned match slots when a participant leaves/is removed mid-season
 * and a new participant enters the league — WITHOUT re-drawing the schedule
 * and WITHOUT touching any completed match scores or opponents' standings points.
 */
const db = require('../db');

/**
 * Find orphaned participant slots in a league that still own unplayed matches
 * (status NOT IN ('finished', 'cancelled')), where the participant is 'removed'
 * or missing from the participants table.
 */
function findOrphanedSlots(leagueId) {
  const rows = db.prepare(`
    SELECT
      slot_id as id,
      SUM(CASE WHEN m_status NOT IN ('finished', 'cancelled') THEN 1 ELSE 0 END) as unplayed_count,
      SUM(CASE WHEN m_status = 'finished' THEN 1 ELSE 0 END) as finished_count,
      MIN(CASE WHEN m_status NOT IN ('finished', 'cancelled') THEN m_round ELSE NULL END) as first_unplayed_round,
      MAX(CASE WHEN m_status NOT IN ('finished', 'cancelled') THEN m_round ELSE NULL END) as last_unplayed_round
    FROM (
      SELECT home_participant_id as slot_id, status as m_status, round as m_round
      FROM matches
      WHERE league_id = ?
      UNION ALL
      SELECT away_participant_id as slot_id, status as m_status, round as m_round
      FROM matches
      WHERE league_id = ?
    ) t
    GROUP BY slot_id
    HAVING SUM(CASE WHEN m_status NOT IN ('finished', 'cancelled') THEN 1 ELSE 0 END) > 0
  `).all(leagueId, leagueId);

  const pStmt = db.prepare('SELECT id, telegram_id, username, first_name, player_name, club_id, club_name, status FROM participants WHERE id = ?');
  const orphans = [];

  for (const r of rows) {
    const p = pStmt.get(r.id);
    // Strict rule: do NOT treat 'active' or 'withdrawn' (e.g. A Liga Chetlatilgan 3:0 auto-wins) as auto-orphan.
    // Orphaned = missing participant row OR status = 'removed' (or 'waitlist').
    if (!p || p.status === 'removed' || p.status === 'waitlist') {
      orphans.push({
        id: r.id,
        telegram_id: p ? p.telegram_id : null,
        username: p ? p.username : null,
        player_name: p ? p.player_name : `O'chirilgan #${r.id}`,
        club_id: p ? p.club_id : null,
        club_name: p ? (p.club_name || p.player_name) : `Bo'sh slot #${r.id}`,
        status: p ? p.status : 'missing',
        unplayed_count: Number(r.unplayed_count) || 0,
        finished_count: Number(r.finished_count) || 0,
        first_unplayed_round: r.first_unplayed_round,
        last_unplayed_round: r.last_unplayed_round
      });
    }
  }

  // Prefer slots with most unplayed matches, then oldest ID
  orphans.sort((a, b) => (b.unplayed_count - a.unplayed_count) || (a.id - b.id));
  return orphans;
}

/**
 * Return full slot diagnostics for a league (orphaned slots + active players with match counts).
 */
function getLeagueSlotDiagnostics(leagueId) {
  const orphanedSlots = findOrphanedSlots(leagueId);

  const activePlayers = db.prepare(`
    SELECT
      p.id, p.username, p.player_name, p.club_id, p.club_name, p.status,
      COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.status NOT IN ('finished', 'cancelled') THEN 1 ELSE 0 END), 0) as unplayed_count,
      COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.status = 'finished' THEN 1 ELSE 0 END), 0) as finished_count
    FROM participants p
    LEFT JOIN matches m
      ON m.league_id = p.league_id
      AND (m.home_participant_id = p.id OR m.away_participant_id = p.id)
    WHERE p.league_id = ? AND p.status = 'active'
    GROUP BY p.id
    ORDER BY unplayed_count ASC, p.id DESC
  `).all(leagueId).map(r => ({
    ...r,
    unplayed_count: Number(r.unplayed_count) || 0,
    finished_count: Number(r.finished_count) || 0
  }));

  const unassignedPlayers = activePlayers.filter(p => p.unplayed_count === 0);

  return {
    orphanedSlots,
    unassignedPlayers,
    activePlayers
  };
}

/**
 * Transfer unplayed (or optionally all) matches from oldPlayerId to newPlayerId within a league.
 * - Never deletes or alters finished matches when includeCompleted === false (default).
 * - Prevents self-matches (home === away).
 * - Marks oldPlayer as 'removed' if still active so Standings never show duplicate rows.
 * - Preserves oldPlayer's row in DB if finished matches reference it (FK safety).
 */
function replaceLeagueSlot(leagueId, oldPlayerId, newPlayerId, options = {}) {
  const oldId = parseInt(oldPlayerId, 10);
  const newId = parseInt(newPlayerId, 10);
  const includeCompleted = Boolean(options.includeCompleted);

  if (!Number.isFinite(leagueId) || !Number.isFinite(oldId) || !Number.isFinite(newId)) {
    const err = new Error("Liga, eski slot va yangi o'yinchi ID lari to'g'ri bo'lishi shart.");
    err.statusCode = 400;
    throw err;
  }
  if (oldId === newId) {
    const err = new Error("Eski slot va yangi o'yinchi bir xil bo'lishi mumkin emas.");
    err.statusCode = 400;
    throw err;
  }

  const newPlayer = db.prepare('SELECT * FROM participants WHERE id = ? AND league_id = ?').get(newId, leagueId);
  if (!newPlayer) {
    const err = new Error("Yangi o'yinchi ushbu ligada topilmadi.");
    err.statusCode = 404;
    throw err;
  }

  const oldPlayer = db.prepare('SELECT * FROM participants WHERE id = ? AND league_id = ?').get(oldId, leagueId);

  const statusClause = includeCompleted
    ? ''
    : "AND status NOT IN ('finished', 'cancelled')";

  let homeChanged = 0;
  let awayChanged = 0;

  const tx = db.transaction(() => {
    // Prevent duplicate rows in Standings & release club_id unique index BEFORE activating newPlayer
    // (Never hard-delete if completed matches still reference oldId!)
    if (oldPlayer && oldPlayer.status !== 'removed') {
      db.prepare("UPDATE participants SET status = 'removed', waitlist_order = 0 WHERE id = ?").run(oldId);
    }

    // Ensure target participant is active
    if (newPlayer.status !== 'active') {
      db.prepare("UPDATE participants SET status = 'active', waitlist_order = 0 WHERE id = ?").run(newId);
    }

    // Reassign home matches (guard against self-match)
    if (includeCompleted) {
      const rHome = db.prepare(`
        UPDATE matches
        SET home_participant_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE league_id = ? AND home_participant_id = ? AND away_participant_id != ?
      `).run(newId, leagueId, oldId, newId);

      const rAway = db.prepare(`
        UPDATE matches
        SET away_participant_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE league_id = ? AND away_participant_id = ? AND home_participant_id != ?
      `).run(newId, leagueId, oldId, newId);

      homeChanged = rHome.changes || 0;
      awayChanged = rAway.changes || 0;
    } else {
      const rHome = db.prepare(`
        UPDATE matches
        SET home_participant_id = ?,
            home_score = NULL,
            away_score = NULL,
            status = 'scheduled',
            uploader_participant_id = NULL,
            screenshot_url = NULL,
            home_confirmed = 0,
            away_confirmed = 0,
            home_postpone_req = 0,
            away_postpone_req = 0,
            dispute_reason = NULL,
            reminded16_at = NULL,
            reminded21_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE league_id = ? AND home_participant_id = ? AND away_participant_id != ? ${statusClause}
      `).run(newId, leagueId, oldId, newId);

      const rAway = db.prepare(`
        UPDATE matches
        SET away_participant_id = ?,
            home_score = NULL,
            away_score = NULL,
            status = 'scheduled',
            uploader_participant_id = NULL,
            screenshot_url = NULL,
            home_confirmed = 0,
            away_confirmed = 0,
            home_postpone_req = 0,
            away_postpone_req = 0,
            dispute_reason = NULL,
            reminded16_at = NULL,
            reminded21_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE league_id = ? AND away_participant_id = ? AND home_participant_id != ? ${statusClause}
      `).run(newId, leagueId, oldId, newId);

      homeChanged = rHome.changes || 0;
      awayChanged = rAway.changes || 0;
    }
  });

  tx();

  const replacedMatchesCount = homeChanged + awayChanged;

  return {
    success: true,
    leagueId,
    oldPlayerId: oldId,
    newPlayerId: newId,
    replacedMatchesCount,
    includeCompleted,
    oldSlot: oldPlayer
      ? { id: oldPlayer.id, player_name: oldPlayer.player_name, club_name: oldPlayer.club_name }
      : { id: oldId, player_name: `#${oldId}`, club_name: `Slot #${oldId}` },
    newPlayer: {
      id: newPlayer.id,
      player_name: newPlayer.player_name,
      club_id: newPlayer.club_id,
      club_name: newPlayer.club_name
    }
  };
}

/**
 * Automatically inherit the first orphaned slot (if any) when a new player becomes active in a league.
 * Safe & idempotent: does nothing if the player already owns unplayed matches or no orphaned slot exists.
 */
function autoInheritOrphanedSlot(leagueId, newPlayerId) {
  const pid = parseInt(newPlayerId, 10);
  if (!Number.isFinite(leagueId) || !Number.isFinite(pid)) {
    return { inherited: false, count: 0 };
  }

  // Does this league even have a schedule yet?
  const totalMatches = db.prepare('SELECT COUNT(*) as c FROM matches WHERE league_id = ?').get(leagueId).c;
  if (totalMatches === 0) {
    return { inherited: false, count: 0 };
  }

  // Does newPlayer already have unplayed matches in this league?
  const alreadyHas = db.prepare(`
    SELECT COUNT(*) as c FROM matches
    WHERE league_id = ?
      AND (home_participant_id = ? OR away_participant_id = ?)
      AND status NOT IN ('finished', 'cancelled')
  `).get(leagueId, pid, pid).c;
  if (alreadyHas > 0) {
    return { inherited: false, count: 0 };
  }

  const orphans = findOrphanedSlots(leagueId).filter(o => o.id !== pid);
  if (orphans.length === 0) {
    return { inherited: false, count: 0 };
  }

  const chosenOrphan = orphans[0];
  const res = replaceLeagueSlot(leagueId, chosenOrphan.id, pid, { includeCompleted: false });
  return {
    inherited: res.replacedMatchesCount > 0,
    count: res.replacedMatchesCount,
    oldSlot: res.oldSlot,
    newPlayer: res.newPlayer
  };
}

module.exports = {
  findOrphanedSlots,
  getLeagueSlotDiagnostics,
  replaceLeagueSlot,
  autoInheritOrphanedSlot
};
