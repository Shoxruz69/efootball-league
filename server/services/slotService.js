/**
 * League Match Slot Inheritance & Replacement Service
 *
 * Solves orphaned match slots when a participant leaves/is removed mid-season
 * and a new participant enters the league — WITHOUT re-drawing the schedule
 * and WITHOUT touching any completed match scores or opponents' standings points.
 */
const crypto = require('crypto');
const db = require('../db');
const { resolveClub, getClubById } = require('../../data/clubs');
const { findGlobalClubHolder, resolveLeague, enrichClubFields } = require('./leagueHelper');
const { calculateStandings } = require('./fixtureGenerator');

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
            reminded18_at = NULL,
            reminded21_at = NULL,
            proposed_time = NULL,
            proposed_by_participant_id = NULL,
            agreed_time = NULL,
            agreed_at = NULL,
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
            reminded18_at = NULL,
            reminded21_at = NULL,
            proposed_time = NULL,
            proposed_by_participant_id = NULL,
            agreed_time = NULL,
            agreed_at = NULL,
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
 * Lookup a user's known Telegram ID / first_name across bot_users, waiting_room, and other leagues.
 */
function lookupKnownTelegramUserByUsername(cleanUsername) {
  if (!cleanUsername) return null;

  const fromBot = db.prepare(`
    SELECT telegram_id, username, first_name
    FROM bot_users
    WHERE username IS NOT NULL
      AND TRIM(username) != ''
      AND LOWER(TRIM(REPLACE(username, '@', ''))) = LOWER(?)
    ORDER BY last_seen_at DESC
    LIMIT 1
  `).get(cleanUsername);
  if (fromBot && /^\d+$/.test(String(fromBot.telegram_id || '').trim())) {
    return {
      telegram_id: String(fromBot.telegram_id).trim(),
      username: fromBot.username ? String(fromBot.username).trim().replace(/^@+/, '') : cleanUsername,
      first_name: fromBot.first_name || null
    };
  }

  const fromWait = db.prepare(`
    SELECT telegram_id, username, first_name
    FROM waiting_room
    WHERE username IS NOT NULL
      AND TRIM(username) != ''
      AND LOWER(TRIM(REPLACE(username, '@', ''))) = LOWER(?)
    ORDER BY id DESC
    LIMIT 1
  `).get(cleanUsername);
  if (fromWait && /^\d+$/.test(String(fromWait.telegram_id || '').trim())) {
    return {
      telegram_id: String(fromWait.telegram_id).trim(),
      username: fromWait.username ? String(fromWait.username).trim().replace(/^@+/, '') : cleanUsername,
      first_name: fromWait.first_name || null
    };
  }

  const fromOtherLeague = db.prepare(`
    SELECT telegram_id, username, first_name
    FROM participants
    WHERE username IS NOT NULL
      AND TRIM(username) != ''
      AND LOWER(TRIM(REPLACE(username, '@', ''))) = LOWER(?)
    ORDER BY CASE WHEN telegram_id GLOB '[0-9]*' THEN 0 ELSE 1 END, id DESC
    LIMIT 1
  `).get(cleanUsername);
  if (fromOtherLeague && /^\d+$/.test(String(fromOtherLeague.telegram_id || '').trim())) {
    return {
      telegram_id: String(fromOtherLeague.telegram_id).trim(),
      username: fromOtherLeague.username ? String(fromOtherLeague.username).trim().replace(/^@+/, '') : cleanUsername,
      first_name: fromOtherLeague.first_name || null
    };
  }

  return null;
}

/**
 * Replace an old/leaving slot in a league by specifying the new player's Telegram @username
 * (and optional newClubName).
 * - Preserves ALL completed matches and opponents' standings points untouched.
 * - Reuses an existing participant in the league if found, or creates a new active participant
 *   (pulling telegram_id from bot_users/waiting_room if known, otherwise pending_* placeholder
 *   that auto-links the moment the player opens the Mini App).
 * - If newClubName is omitted, keeps the existing participant's club or inherits the old club.
 * - Transfers all unplayed matches via replaceLeagueSlot and marks old slot as 'removed'.
 */
function replaceLeagueSlotByUsername(leagueId, oldPlayerId, newUsername, options = {}) {
  const oldId = parseInt(oldPlayerId, 10);
  const cleanUsername = String(newUsername || '').trim().replace(/^@+/, '');
  const rawClubName = String(options.newClubName || '').trim();
  const includeCompleted = Boolean(options.includeCompleted);

  if (!Number.isFinite(leagueId) || !Number.isFinite(oldId)) {
    const err = new Error("Liga va chiqib ketgan klub to'g'ri tanlanishi shart.");
    err.statusCode = 400;
    throw err;
  }
  if (!cleanUsername || cleanUsername.length < 2 || cleanUsername.length > 32) {
    const err = new Error("Yangi o'yinchining @username ini to'g'ri kiriting.");
    err.statusCode = 400;
    throw err;
  }
  if (!/^[a-zA-Z0-9_]{2,32}$/.test(cleanUsername)) {
    const err = new Error("Telegram @username faqat harf, raqam va '_' dan iborat bo'lishi kerak.");
    err.statusCode = 400;
    throw err;
  }

  const oldPlayer = db.prepare('SELECT * FROM participants WHERE id = ? AND league_id = ?').get(oldId, leagueId);

  // Resolve requested new club (if typed)
  const matchedNewClub = rawClubName ? resolveClub(null, rawClubName) : null;

  let targetParticipantId = null;
  let reactivatedSameRow = false;
  let createdNewParticipant = false;

  const prepareTx = db.transaction(() => {
    // 1. Check if another participant in THIS league already matches this username
    let existing = db.prepare(`
      SELECT * FROM participants
      WHERE league_id = ?
        AND id != ?
        AND (
          LOWER(TRIM(REPLACE(COALESCE(username, ''), '@', ''))) = LOWER(?)
          OR LOWER(TRIM(REPLACE(COALESCE(player_name, ''), '@', ''))) = LOWER(?)
        )
      ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'waitlist' THEN 1 ELSE 2 END, id DESC
      LIMIT 1
    `).get(leagueId, oldId, cleanUsername, cleanUsername);

    const knownUser = lookupKnownTelegramUserByUsername(cleanUsername);

    // Also check by known numeric telegram_id in THIS league (e.g. user changed username)
    if (!existing && knownUser?.telegram_id) {
      const byTg = db.prepare(`
        SELECT * FROM participants
        WHERE league_id = ? AND telegram_id = ? AND id != ?
        ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'waitlist' THEN 1 ELSE 2 END, id DESC
        LIMIT 1
      `).get(leagueId, knownUser.telegram_id, oldId);
      if (byTg) {
        existing = byTg;
      }
    }

    // Special case: admin typed the EXACT same username as the removed oldPlayer (reactivating them)
    if (!existing && oldPlayer) {
      const oldU = String(oldPlayer.username || '').trim().replace(/^@+/, '').toLowerCase();
      const oldP = String(oldPlayer.player_name || '').trim().replace(/^@+/, '').toLowerCase();
      if (oldU === cleanUsername.toLowerCase() || oldP === cleanUsername.toLowerCase()) {
        // Compute club update if requested
        let clubIdVal = oldPlayer.club_id;
        let clubNameVal = oldPlayer.club_name || '';
        let clubColorVal = oldPlayer.club_badge_color || '#19c9ff';

        if (rawClubName) {
          if (matchedNewClub) {
            const holder = findGlobalClubHolder(matchedNewClub.id, oldId);
            if (holder) {
              const err = new Error(`Bu klub (${matchedNewClub.name}) allaqachon ${holder.league_code} Ligada band! Boshqa klub nomini kiriting.`);
              err.statusCode = 409;
              throw err;
            }
            clubIdVal = matchedNewClub.id;
            clubNameVal = matchedNewClub.name;
            clubColorVal = matchedNewClub.color;
          } else {
            clubIdVal = null;
            clubNameVal = rawClubName;
          }
        } else if (clubIdVal) {
          // Ensure old club_id isn't now held by another active team before reactivating
          const holder = findGlobalClubHolder(clubIdVal, oldId);
          if (holder) {
            clubIdVal = null;
          }
        }

        db.prepare(`
          UPDATE participants
          SET status = 'active',
              waitlist_order = 0,
              username = ?,
              player_name = ?,
              club_id = ?,
              club_name = ?,
              club_badge_color = ?
          WHERE id = ?
        `).run(cleanUsername, `@${cleanUsername}`, clubIdVal, clubNameVal, clubColorVal, oldId);

        targetParticipantId = oldId;
        reactivatedSameRow = true;
        return;
      }
    }

    // Validate global club conflict BEFORE mutating (exclude oldId & existing.id)
    if (rawClubName && matchedNewClub) {
      const holder = findGlobalClubHolder(matchedNewClub.id, existing ? existing.id : null);
      if (holder && holder.id !== oldId) {
        const err = new Error(`Bu klub (${matchedNewClub.name}) allaqachon ${holder.league_code} Ligada band! Boshqa klub nomini kiriting.`);
        err.statusCode = 409;
        throw err;
      }
    }

    // Mark oldPlayer as 'removed' first so its club_id is safely freed in the global unique index
    if (oldPlayer && oldPlayer.status !== 'removed') {
      db.prepare("UPDATE participants SET status = 'removed', waitlist_order = 0 WHERE id = ?").run(oldId);
    }

    if (existing) {
      // Decide final club fields for existing participant
      let clubIdVal = existing.club_id;
      let clubNameVal = existing.club_name || '';
      let clubColorVal = existing.club_badge_color || '#19c9ff';

      if (rawClubName) {
        if (matchedNewClub) {
          clubIdVal = matchedNewClub.id;
          clubNameVal = matchedNewClub.name;
          clubColorVal = matchedNewClub.color;
        } else {
          clubIdVal = null;
          clubNameVal = rawClubName;
        }
      } else if (!clubNameVal && oldPlayer) {
        // Existing participant had no club — inherit old player's club
        const oldClubHolder = oldPlayer.club_id ? findGlobalClubHolder(oldPlayer.club_id, existing.id) : null;
        clubIdVal = oldClubHolder ? null : (oldPlayer.club_id || null);
        clubNameVal = oldPlayer.club_name || '';
        clubColorVal = oldPlayer.club_badge_color || '#19c9ff';
      } else if (clubIdVal) {
        // Ensure existing.club_id doesn't conflict when re-activating a removed/waitlist row
        const holder = findGlobalClubHolder(clubIdVal, existing.id);
        if (holder) {
          clubIdVal = null;
        }
      }

      // Upgrade placeholder telegram_id if we know the real numeric ID
      let nextTgId = existing.telegram_id;
      if (knownUser?.telegram_id && !/^\d+$/.test(String(existing.telegram_id || ''))) {
        const tgConflict = db.prepare('SELECT id, status FROM participants WHERE league_id = ? AND telegram_id = ? AND id != ? LIMIT 1')
          .get(leagueId, knownUser.telegram_id, existing.id);
        if (!tgConflict) {
          nextTgId = knownUser.telegram_id;
        } else if (tgConflict.status === 'removed') {
          db.prepare('UPDATE participants SET telegram_id = ? WHERE id = ?')
            .run(`removed_${knownUser.telegram_id}_${tgConflict.id}`, tgConflict.id);
          nextTgId = knownUser.telegram_id;
        }
      }

      db.prepare(`
        UPDATE participants
        SET telegram_id = ?,
            username = ?,
            first_name = COALESCE(NULLIF(?, ''), first_name),
            player_name = ?,
            club_id = ?,
            club_name = ?,
            club_badge_color = ?,
            status = 'active',
            waitlist_order = 0
        WHERE id = ?
      `).run(
        nextTgId,
        cleanUsername,
        knownUser?.first_name || '',
        existing.player_name && existing.player_name.startsWith('@') ? `@${cleanUsername}` : (existing.player_name || `@${cleanUsername}`),
        clubIdVal,
        clubNameVal,
        clubColorVal,
        existing.id
      );

      targetParticipantId = existing.id;
    } else {
      // Create brand-new active participant in this league
      let clubIdVal = null;
      let clubNameVal = '';
      let clubColorVal = '#19c9ff';

      if (rawClubName) {
        if (matchedNewClub) {
          clubIdVal = matchedNewClub.id;
          clubNameVal = matchedNewClub.name;
          clubColorVal = matchedNewClub.color;
        } else {
          clubIdVal = null;
          clubNameVal = rawClubName;
        }
      } else if (oldPlayer) {
        // Keep old club when newClubName is left empty
        const oldClubHolder = oldPlayer.club_id ? findGlobalClubHolder(oldPlayer.club_id) : null;
        clubIdVal = oldClubHolder ? null : (oldPlayer.club_id || null);
        clubNameVal = oldPlayer.club_name || '';
        clubColorVal = oldPlayer.club_badge_color || '#19c9ff';
      }

      // Determine telegram_id: real ID from bot_users/waiting_room if known, else pending_* (auto-links on Mini App open)
      let tgId = knownUser?.telegram_id || `pending_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
      if (/^\d+$/.test(tgId)) {
        const tgConflict = db.prepare('SELECT id, status FROM participants WHERE league_id = ? AND telegram_id = ? LIMIT 1')
          .get(leagueId, tgId);
        if (tgConflict && tgConflict.status === 'removed') {
          db.prepare('UPDATE participants SET telegram_id = ? WHERE id = ?')
            .run(`removed_${tgId}_${tgConflict.id}`, tgConflict.id);
        } else if (tgConflict) {
          tgId = `pending_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
        }
      }

      const firstNameVal = knownUser?.first_name || cleanUsername;
      const playerNameVal = `@${cleanUsername}`;

      const ins = db.prepare(`
        INSERT INTO participants (
          league_id, telegram_id, username, first_name, player_name,
          club_id, club_name, club_badge_color, avatar_url, status, waitlist_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'active', 0)
      `).run(
        leagueId,
        tgId,
        cleanUsername,
        firstNameVal,
        playerNameVal,
        clubIdVal,
        clubNameVal,
        clubColorVal
      );

      targetParticipantId = ins.lastInsertRowid;
      createdNewParticipant = true;

      // If this user was waiting in the 50-seat waiting room, mark them assigned cleanly
      if (/^\d+$/.test(tgId)) {
        const leagueRow = db.prepare('SELECT code FROM leagues WHERE id = ?').get(leagueId);
        db.prepare(`
          UPDATE waiting_room
          SET status = 'assigned', assigned_league_code = ?, assigned_club_id = ?, updated_at = CURRENT_TIMESTAMP
          WHERE telegram_id = ? AND status = 'waiting'
        `).run((leagueRow?.code || 'A').toUpperCase(), clubIdVal, tgId);
      }
    }
  });

  prepareTx();

  if (reactivatedSameRow) {
    const reactivated = db.prepare('SELECT id, player_name, club_id, club_name, username FROM participants WHERE id = ?').get(oldId);
    const unplayedCount = db.prepare(`
      SELECT COUNT(*) as c FROM matches
      WHERE league_id = ? AND (home_participant_id = ? OR away_participant_id = ?)
        AND status NOT IN ('finished', 'cancelled')
    `).get(leagueId, oldId, oldId).c;

    return {
      success: true,
      leagueId,
      oldPlayerId: oldId,
      newPlayerId: oldId,
      replacedMatchesCount: unplayedCount,
      reactivatedSameRow: true,
      createdNewParticipant: false,
      includeCompleted,
      oldSlot: oldPlayer
        ? { id: oldPlayer.id, player_name: oldPlayer.player_name, club_name: oldPlayer.club_name }
        : { id: oldId, player_name: `#${oldId}`, club_name: `Slot #${oldId}` },
      newPlayer: reactivated
    };
  }

  const res = replaceLeagueSlot(leagueId, oldId, targetParticipantId, { includeCompleted });
  return {
    ...res,
    createdNewParticipant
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

/**
 * Admin vacates an active/withdrawn participant's slot in-place WITHOUT touching id, club, stats, or matches.
 * The vacated slot remains in the league with status='vacant' so a new player can claim it directly.
 */
function vacateLeagueSlot(participantId, leagueCodeOrId = null) {
  const pid = parseInt(participantId, 10);
  if (!Number.isFinite(pid)) {
    const err = new Error("Ishtirokchi ID noto'g'ri.");
    err.statusCode = 400;
    throw err;
  }

  let leagueFilter = null;
  if (leagueCodeOrId !== null && leagueCodeOrId !== undefined && String(leagueCodeOrId).trim() !== '') {
    leagueFilter = resolveLeague(leagueCodeOrId);
  }

  let updatedRow = null;
  let leagueRow = null;
  let previousPlayerName = '';

  const vacateTx = db.transaction(() => {
    const p = db.prepare('SELECT * FROM participants WHERE id = ?').get(pid);
    if (!p) {
      const err = new Error('Ishtirokchi topilmadi.');
      err.statusCode = 404;
      throw err;
    }
    if (leagueFilter && Number(p.league_id) !== Number(leagueFilter.id)) {
      const err = new Error("Ishtirokchi tanlangan ligada topilmadi.");
      err.statusCode = 404;
      throw err;
    }
    if (p.status === 'vacant') {
      const err = new Error("Bu slot allaqachon bo'shatilgan.");
      err.statusCode = 409;
      throw err;
    }
    if (p.status === 'removed') {
      const err = new Error("O'chirilgan ishtirokchini bo'shatib bo'lmaydi.");
      err.statusCode = 400;
      throw err;
    }

    leagueRow = db.prepare('SELECT * FROM leagues WHERE id = ?').get(p.league_id);
    if (!leagueRow || leagueRow.status === 'completed') {
      const err = new Error("Yakunlangan ligada slotni bo'shatib bo'lmaydi.");
      err.statusCode = 400;
      throw err;
    }

    previousPlayerName = p.player_name || (p.username ? `@${p.username}` : `ID_${p.telegram_id}`);
    const vacantTgId = `vacant_${p.id}`;

    // Only clear personal user fields & set status = 'vacant'.
    // NEVER touch id, club_id, club_name, club_badge_color, tech_losses, base_*, or matches!
    db.prepare(`
      UPDATE participants
      SET status = 'vacant',
          telegram_id = ?,
          username = NULL,
          first_name = 'Bo''sh o''rin',
          player_name = 'Bo''sh o''rin',
          avatar_url = NULL,
          club_locked = 0,
          vacated_at = CURRENT_TIMESTAMP,
          waitlist_order = 0
      WHERE id = ?
    `).run(vacantTgId, p.id);

    updatedRow = enrichClubFields(db.prepare('SELECT * FROM participants WHERE id = ?').get(p.id));
  });

  vacateTx();

  const remainingMatches = db.prepare(`
    SELECT COUNT(*) as c FROM matches
    WHERE league_id = ? AND (home_participant_id = ? OR away_participant_id = ?)
      AND status NOT IN ('finished', 'cancelled')
  `).get(leagueRow.id, pid, pid).c;

  return {
    success: true,
    slot: updatedRow,
    league: {
      id: leagueRow.id,
      code: (leagueRow.code || 'A').toUpperCase(),
      name: leagueRow.name,
      currentRound: leagueRow.current_round || 1
    },
    previousPlayerName,
    remainingMatches
  };
}

/**
 * List all open vacant slots across all non-completed leagues with live inherited stats & remaining matches.
 * Public-safe: never returns real telegram_id.
 */
function listVacantSlots() {
  const leagues = db.prepare(`
    SELECT id, code, name, season, status, current_round, total_rounds
    FROM leagues
    WHERE status != 'completed'
    ORDER BY code ASC, id ASC
  `).all();

  const results = [];

  for (const league of leagues) {
    const vacantRows = db.prepare(`
      SELECT * FROM participants
      WHERE league_id = ? AND status = 'vacant'
      ORDER BY vacated_at DESC, id ASC
    `).all(league.id);

    if (!vacantRows.length) continue;

    const leagueParticipants = db.prepare(
      "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')"
    ).all(league.id);
    const leagueMatches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(league.id);
    const standings = calculateStandings(leagueParticipants, leagueMatches);
    const stMap = new Map(standings.map(s => [s.participant_id || s.id, s]));

    const leagueCode = (league.code || 'A').toUpperCase();

    for (const v of vacantRows) {
      const enriched = enrichClubFields(v);
      const st = stMap.get(v.id) || {
        rank: null, played: 0, won: 0, drawn: 0, lost: 0, goals_for: 0, goals_against: 0, points: 0
      };
      const remainingMatches = leagueMatches.filter(
        m => (m.home_participant_id === v.id || m.away_participant_id === v.id)
          && m.status !== 'finished' && m.status !== 'cancelled'
      ).length;

      results.push({
        slotId: v.id,
        leagueId: league.id,
        leagueCode,
        leagueName: league.name || `${leagueCode} Liga`,
        season: league.season || '',
        currentRound: league.current_round || 1,
        totalRounds: league.total_rounds || 1,
        club_id: enriched.club_id,
        club_name: enriched.club_name,
        club_short: enriched.club_short,
        club_logo: enriched.club_logo,
        club_badge_color: enriched.club_badge_color,
        tech_losses: Number(v.tech_losses) || 0,
        rank: st.rank,
        played: Number(st.played) || 0,
        won: Number(st.won) || 0,
        drawn: Number(st.drawn) || 0,
        lost: Number(st.lost) || 0,
        gf: Number(st.goals_for) || 0,
        ga: Number(st.goals_against) || 0,
        points: Number(st.points) || 0,
        remainingMatches,
        vacated_at: v.vacated_at || null
      });
    }
  }

  return results;
}

/**
 * Claim a vacant slot in-place as an authenticated Telegram user.
 * - Atomic transaction prevents race condition when 2 players click simultaneously (409 Conflict).
 * - Allows changing the club ONCE at claim time (to any club not taken by active/vacant in league or globally).
 * - Sets club_locked = 1 permanently so regular users can NEVER change club afterwards.
 * - Preserves participant.id and ALL matches (played + unplayed) untouched!
 */
function claimVacantSlot(tgUser, { slotId, newClubId = null } = {}) {
  const sid = parseInt(slotId, 10);
  if (!Number.isFinite(sid)) {
    const err = new Error("Slot ID noto'g'ri.");
    err.statusCode = 400;
    throw err;
  }

  const telegramId = tgUser?.id !== undefined && tgUser?.id !== null ? String(tgUser.id).trim() : '';
  if (!telegramId) {
    const err = new Error('Telegram autentifikatsiyasi talab qilinadi.');
    err.statusCode = 401;
    throw err;
  }

  const cleanUsername = tgUser.username ? String(tgUser.username).trim().replace(/^@+/, '') : null;
  const cleanFirstName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ').trim().slice(0, 64)
    || (cleanUsername ? cleanUsername : `ID_${telegramId}`);
  const avatarUrl = tgUser.photo_url ? String(tgUser.photo_url).trim() : null;
  const reqClubId = newClubId !== undefined && newClubId !== null && String(newClubId).trim() !== ''
    ? String(newClubId).trim()
    : null;

  let claimedParticipant = null;
  let leagueInfo = null;
  let clubChanged = false;
  let previousClubName = '';

  const claimTx = db.transaction(() => {
    // 1. Ensure user is NOT already an active participant in ANY active league
    const alreadyPlaying = db.prepare(`
      SELECT p.id, p.club_name, UPPER(COALESCE(l.code, 'A')) as league_code
      FROM participants p
      JOIN leagues l ON p.league_id = l.id
      WHERE p.telegram_id = ? AND p.status = 'active' AND l.status != 'completed'
      LIMIT 1
    `).get(telegramId);

    if (alreadyPlaying) {
      const err = new Error(`Siz allaqachon ${alreadyPlaying.league_code} Ligada (${alreadyPlaying.club_name || 'jamoa'}) faol ishtirokchisiz.`);
      err.statusCode = 409;
      err.code = 'ALREADY_ACTIVE';
      throw err;
    }

    // 2. Atomically verify slot is still 'vacant'
    const slot = db.prepare(`
      SELECT p.*, l.code as league_code, l.name as league_name, l.status as league_status, l.current_round
      FROM participants p
      JOIN leagues l ON p.league_id = l.id
      WHERE p.id = ? AND p.status = 'vacant'
      LIMIT 1
    `).get(sid);

    if (!slot) {
      const err = new Error("Bu bo'sh o'rin allaqachon boshqa o'yinchi tomonidan egallangan.");
      err.statusCode = 409;
      err.code = 'SLOT_ALREADY_CLAIMED';
      throw err;
    }
    if (slot.league_status === 'completed') {
      const err = new Error("Bu liga allaqachon yakunlangan.");
      err.statusCode = 400;
      throw err;
    }

    previousClubName = slot.club_name || '';

    // 3. Optional one-time club change on entry
    let finalClubId = slot.club_id || null;
    let finalClubName = slot.club_name || '';
    let finalClubColor = slot.club_badge_color || '#19c9ff';

    if (reqClubId && reqClubId.toLowerCase() !== String(slot.club_id || '').trim().toLowerCase()) {
      const chosenClub = getClubById(reqClubId);
      if (!chosenClub) {
        const err = new Error("Tanlangan klub katalogda topilmadi.");
        err.statusCode = 400;
        throw err;
      }

      // Check within this league (active or vacant)
      const leagueClubTaken = db.prepare(`
        SELECT id, player_name FROM participants
        WHERE league_id = ? AND id != ? AND status IN ('active', 'vacant')
          AND LOWER(TRIM(COALESCE(club_id, ''))) = LOWER(?)
        LIMIT 1
      `).get(slot.league_id, slot.id, chosenClub.id);

      if (leagueClubTaken) {
        const err = new Error(`Bu klub (${chosenClub.name}) ushbu ligada allaqachon band!`);
        err.statusCode = 409;
        err.code = 'CLUB_TAKEN';
        throw err;
      }

      // Also enforce global uniqueness across active/vacant divisions so DB unique index never trips
      const globalHolder = findGlobalClubHolder(chosenClub.id, slot.id);
      if (globalHolder) {
        const err = new Error(`Bu klub (${chosenClub.name}) ${globalHolder.league_code} Ligada allaqachon band!`);
        err.statusCode = 409;
        err.code = 'CLUB_TAKEN';
        throw err;
      }

      finalClubId = chosenClub.id;
      finalClubName = chosenClub.name;
      finalClubColor = chosenClub.color;
      clubChanged = true;
    } else if (finalClubId) {
      // Ensure original club_id is not blocked by any other active team globally
      const globalHolder = findGlobalClubHolder(finalClubId, slot.id);
      if (globalHolder) {
        finalClubId = null;
      }
    }

    // 4. Handle any stale removed/waitlist row in THIS league holding (league_id, telegram_id)
    const staleDup = db.prepare(`
      SELECT id, status FROM participants
      WHERE league_id = ? AND telegram_id = ? AND id != ?
      LIMIT 1
    `).get(slot.league_id, telegramId, slot.id);

    if (staleDup) {
      const mRefs = db.prepare('SELECT COUNT(*) as c FROM matches WHERE home_participant_id = ? OR away_participant_id = ?')
        .get(staleDup.id, staleDup.id).c;
      const cRefs = db.prepare('SELECT COUNT(*) as c FROM cup_matches WHERE home_participant_id = ? OR away_participant_id = ?')
        .get(staleDup.id, staleDup.id).c;
      if (mRefs === 0 && cRefs === 0 && staleDup.status !== 'active') {
        db.prepare('DELETE FROM participants WHERE id = ?').run(staleDup.id);
      } else {
        db.prepare('UPDATE participants SET telegram_id = ? WHERE id = ?')
          .run(`archived_${telegramId}_${staleDup.id}`, staleDup.id);
      }
    }

    // 5. Auto player_name (same convention as register)
    let autoPlayerName = cleanUsername ? `@${cleanUsername}` : cleanFirstName;
    const nameCollision = db.prepare(`
      SELECT id FROM participants
      WHERE league_id = ? AND id != ? AND status != 'removed' AND LOWER(TRIM(player_name)) = LOWER(?)
      LIMIT 1
    `).get(slot.league_id, slot.id, autoPlayerName);
    if (nameCollision) {
      autoPlayerName = `${autoPlayerName} #${telegramId.slice(-4)}`;
    }

    // 6. Update the EXACT vacant participant row IN-PLACE (never touching id or matches!)
    const upd = db.prepare(`
      UPDATE participants
      SET telegram_id = ?,
          username = ?,
          first_name = ?,
          player_name = ?,
          avatar_url = ?,
          club_id = ?,
          club_name = ?,
          club_badge_color = ?,
          status = 'active',
          club_locked = 1,
          vacated_at = NULL,
          waitlist_order = 0,
          trust_score = 100,
          missed_rounds_streak = 0,
          registered_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'vacant'
    `).run(
      telegramId,
      cleanUsername,
      cleanFirstName,
      autoPlayerName,
      avatarUrl,
      finalClubId,
      finalClubName,
      finalClubColor,
      slot.id
    );

    if (!upd || upd.changes !== 1) {
      const err = new Error("Bu bo'sh o'rin allaqachon band qilingan.");
      err.statusCode = 409;
      err.code = 'SLOT_ALREADY_CLAIMED';
      throw err;
    }

    // Mark user assigned in waiting_room if they were queued
    db.prepare(`
      UPDATE waiting_room
      SET status = 'assigned', assigned_league_code = ?, assigned_club_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE telegram_id = ? AND status = 'waiting'
    `).run((slot.league_code || 'A').toUpperCase(), finalClubId, telegramId);

    claimedParticipant = enrichClubFields(db.prepare('SELECT * FROM participants WHERE id = ?').get(slot.id));
    leagueInfo = {
      id: slot.league_id,
      code: (slot.league_code || 'A').toUpperCase(),
      name: slot.league_name || `${(slot.league_code || 'A').toUpperCase()} Liga`,
      currentRound: slot.current_round || 1
    };
  });

  claimTx();

  const remainingMatches = db.prepare(`
    SELECT COUNT(*) as c FROM matches
    WHERE league_id = ? AND (home_participant_id = ? OR away_participant_id = ?)
      AND status NOT IN ('finished', 'cancelled')
  `).get(leagueInfo.id, claimedParticipant.id, claimedParticipant.id).c;

  return {
    success: true,
    participant: claimedParticipant,
    league: leagueInfo,
    clubChanged,
    previousClubName,
    remainingMatches
  };
}

module.exports = {
  findOrphanedSlots,
  getLeagueSlotDiagnostics,
  replaceLeagueSlot,
  replaceLeagueSlotByUsername,
  autoInheritOrphanedSlot,
  vacateLeagueSlot,
  listVacantSlots,
  claimVacantSlot
};
