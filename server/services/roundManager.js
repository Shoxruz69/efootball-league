const db = require('../db');
const { broadcast } = require('./websocket');
const { scheduleNeonSync } = require('./neonSync');

function parseRoundLocks(league) {
  if (!league || !league.round_locks_json) return {};
  try {
    const parsed = JSON.parse(league.round_locks_json);
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (e) {
    return {};
  }
}

/**
 * Determine whether a specific round is locked for a given league.
 * Explicit admin override in round_locks_json takes precedence over default (round > current_round).
 */
function isRoundLockedForLeague(league, roundNum) {
  if (!league) return false;
  const locks = parseRoundLocks(league);
  const key = String(roundNum);
  if (Object.prototype.hasOwnProperty.call(locks, key)) {
    return Boolean(locks[key]);
  }
  return roundNum > (league.current_round || 1) && league.status !== 'completed';
}

/**
 * Checks if a match belongs to a round that is currently locked.
 * Respects explicit admin locks/unlocks in round_locks_json first;
 * otherwise locks future rounds (round > current_round) until current_round completes.
 *
 * @param {number} leagueId
 * @param {number} matchRound
 * @returns {{ locked: boolean, currentRound?: number, pendingMatches?: Array }}
 */
function checkRoundLocked(leagueId, matchRound) {
  const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(leagueId);
  if (!league) return { locked: false };

  const locks = parseRoundLocks(league);
  const key = String(matchRound);

  // Explicit admin unlock or lock override
  if (Object.prototype.hasOwnProperty.call(locks, key)) {
    if (locks[key] === false) {
      return { locked: false, currentRound: league.current_round };
    }
    if (locks[key] === true) {
      return {
        locked: true,
        adminLocked: true,
        currentRound: league.current_round,
        matchRound,
        pendingMatches: []
      };
    }
  }

  if (matchRound > league.current_round) {
    const pending = db.prepare(`
      SELECT 
        m.id, 
        m.round, 
        h.player_name as home_name, 
        a.player_name as away_name, 
        m.status
      FROM matches m
      LEFT JOIN participants h ON m.home_participant_id = h.id
      LEFT JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ? AND m.round = ? AND m.status NOT IN ('finished', 'cancelled', 'postponed')
      ORDER BY m.id ASC
    `).all(league.id, league.current_round);

    if (pending.length > 0) {
      return {
        locked: true,
        currentRound: league.current_round,
        matchRound,
        pendingMatches: pending.map(p => ({
          id: p.id,
          title: `${p.home_name || 'Mezbon'} vs ${p.away_name || 'Mehmon'}`,
          status: p.status === 'submitted' ? 'tasdiqlash kutilmoqda' : 'kutilmoqda'
        }))
      };
    }
  }

  return { locked: false };
}

/**
 * Automatically awards a 3:0 technical win to the active opponent for any
 * scheduled match in `roundNumber` against a participant with status = 'withdrawn'.
 */
function settleWithdrawnMatchesInRound(leagueId, roundNumber) {
  const candidates = db.prepare(`
    SELECT
      m.id,
      m.round,
      m.home_participant_id,
      m.away_participant_id,
      h.status as home_status,
      h.club_name as home_club,
      h.player_name as home_name,
      a.status as away_status,
      a.club_name as away_club,
      a.player_name as away_name
    FROM matches m
    JOIN participants h ON m.home_participant_id = h.id
    JOIN participants a ON m.away_participant_id = a.id
    WHERE m.league_id = ?
      AND m.round = ?
      AND m.status = 'scheduled'
      AND (h.status = 'withdrawn' OR a.status = 'withdrawn')
  `).all(leagueId, roundNumber);

  if (!candidates || candidates.length === 0) {
    return { settledCount: 0, matches: [] };
  }

  const settled = [];
  const updateStmt = db.prepare(`
    UPDATE matches
    SET home_score = ?,
        away_score = ?,
        status = 'finished',
        home_confirmed = 1,
        away_confirmed = 1,
        dispute_reason = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  const tx = db.transaction(() => {
    for (const m of candidates) {
      const homeWithdrawn = m.home_status === 'withdrawn';
      const awayWithdrawn = m.away_status === 'withdrawn';
      if (homeWithdrawn && awayWithdrawn) {
        db.prepare(`
          UPDATE matches
          SET status = 'cancelled', home_score = NULL, away_score = NULL,
              dispute_reason = 'Bekor qilindi (Ikkala jamoa chiqib ketgan)',
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(m.id);
        settled.push({ id: m.id, round: m.round, status: 'cancelled' });
        continue;
      }

      const homeScore = homeWithdrawn ? 0 : 3;
      const awayScore = awayWithdrawn ? 0 : 3;
      const withdrawnLabel = homeWithdrawn ? (m.home_club || m.home_name) : (m.away_club || m.away_name);
      updateStmt.run(
        homeScore,
        awayScore,
        `Texnik g‘alaba 3:0 (${withdrawnLabel} turnirdan chiqib ketgan)`,
        m.id
      );
      settled.push({
        id: m.id,
        round: m.round,
        home_score: homeScore,
        away_score: awayScore,
        status: 'finished'
      });
    }
  });

  tx();

  if (settled.length > 0) {
    console.log(`⚡ [WITHDRAWN AUTO 3:0] Liga #${leagueId}, ${roundNumber}-tur: ${settled.length} ta o'yin texnik 3:0 bilan yakunlandi.`);
    broadcast({ type: 'standings_updated', leagueId });
    scheduleNeonSync('settle_withdrawn_round');
  }

  return { settledCount: settled.length, matches: settled };
}

/**
 * Verifies if all matches in the current round of an active league are finished.
 * If only withdrawn-opponent matches remain unfinished in the current round, settles them 3:0 automatically.
 * If all are finished/cancelled, automatically advances the league to the next round,
 * settles any withdrawn-opponent match in the newly opened round, updates standings, and broadcasts WebSocket events.
 *
 * @param {number} leagueId
 * @returns {{ advanced: boolean, newRound?: number, allRoundsCompleted?: boolean, currentRound?: number }}
 */
function checkAndAdvanceRound(leagueId) {
  const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(leagueId);
  if (!league || league.status === 'completed') {
    return { advanced: false };
  }

  const totalInCurrent = db.prepare(`
    SELECT COUNT(*) as count
    FROM matches
    WHERE league_id = ? AND round = ?
  `).get(league.id, league.current_round).count;

  if (totalInCurrent === 0) {
    return { advanced: false, currentRound: league.current_round };
  }

  // If all non-withdrawn active matches in the current round are complete,
  // auto-settle any remaining scheduled match against a withdrawn team as 3:0.
  const activeUnfinishedCount = db.prepare(`
    SELECT COUNT(*) as count
    FROM matches m
    JOIN participants h ON m.home_participant_id = h.id
    JOIN participants a ON m.away_participant_id = a.id
    WHERE m.league_id = ?
      AND m.round = ?
      AND m.status NOT IN ('finished', 'cancelled', 'postponed')
      AND h.status != 'withdrawn'
      AND a.status != 'withdrawn'
  `).get(league.id, league.current_round).count;

  if (activeUnfinishedCount === 0) {
    settleWithdrawnMatchesInRound(league.id, league.current_round);
  }

  const unfinishedCount = db.prepare(`
    SELECT COUNT(*) as count 
    FROM matches 
    WHERE league_id = ? AND round = ? AND status NOT IN ('finished', 'cancelled', 'postponed')
  `).get(league.id, league.current_round).count;

  if (unfinishedCount === 0) {
    if (league.current_round < league.total_rounds) {
      const nextRound = league.current_round + 1;
      const locks = parseRoundLocks(league);
      if (locks[String(nextRound)] === true) {
        // Respect explicit admin lock on the next round
        broadcast({ type: 'standings_updated', leagueId: league.id });
        return { advanced: false, currentRound: league.current_round };
      }

      const nextDeadline = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      db.prepare(`
        UPDATE leagues 
        SET current_round = ?, round_deadline_at = ?, updated_at = CURRENT_TIMESTAMP 
        WHERE id = ?
      `).run(nextRound, nextDeadline, league.id);

      // Automatically grant 3:0 technical win vs withdrawn teams in the newly opened round
      settleWithdrawnMatchesInRound(league.id, nextRound);

      console.log(`⚡ [AUTO ROUND ADVANCE] Liga #${league.id}: ${league.current_round}-tur to‘liq yakunlandi. ${nextRound}-tur avtomatik ochildi!`);

      // Send private DM reminders to players for the newly opened round (no channel auto-posts)
      try {
        const { sendRoundOpenReminders } = require('./reminderService');
        sendRoundOpenReminders(league.id, nextRound).catch(() => {});
      } catch (e) {}

      broadcast({
        type: 'round_advanced',
        leagueId: league.id,
        previousRound: league.current_round,
        newRound: nextRound,
        message: `${league.current_round}-turning barcha uchrashuvlari yakunlandi! ${nextRound}-tur rasman boshlandi.`
      });
      broadcast({ type: 'standings_updated', leagueId: league.id });

      return { advanced: true, newRound: nextRound };
    } else {
      console.log(`🏆 [LEAGUE STAGE] Liga #${league.id}: Barcha ${league.total_rounds} ta turning o‘yinlari to‘liq yakunlandi.`);
      broadcast({ type: 'standings_updated', leagueId: league.id });
      return { advanced: false, allRoundsCompleted: true, currentRound: league.current_round };
    }
  }

  return { advanced: false, currentRound: league.current_round };
}

module.exports = {
  parseRoundLocks,
  isRoundLockedForLeague,
  checkRoundLocked,
  settleWithdrawnMatchesInRound,
  checkAndAdvanceRound
};
