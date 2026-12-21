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
 * Checks whether all matches in the current round of an active league are finished/cancelled/postponed.
 * IMPORTANT: Auto-advance is DISABLED by design — `current_round` NEVER increments automatically.
 * Only an Admin can open the next round via `POST /api/admin/leagues/:leagueId/next-round`.
 * When the current round finishes:
 *  - Sets `leagues.round_completed = 1` (keeping `current_round` unchanged)
 *  - Notifies league players ("Tur tugadi") and Admins ("Keyingi turni Admin Paneldan ochishingiz mumkin")
 *  - If this was the final round (`current_round >= total_rounds`), triggers Season Completed notifications
 *
 * @param {number} leagueId
 * @returns {{ advanced: false, roundCompleted?: boolean, isLastRound?: boolean, currentRound?: number }}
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
    const wasAlreadyCompleted = Number(league.round_completed) === 1;
    const isLastRound = (league.current_round || 1) >= (league.total_rounds || 1);

    if (!wasAlreadyCompleted) {
      db.prepare(`
        UPDATE leagues
        SET round_completed = 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(league.id);
      scheduleNeonSync('round_completed');

      console.log(`🏁 [ROUND COMPLETED] Liga #${league.id}: ${league.current_round}-tur to‘liq yakunlandi (avto-o'tish o'chirilgan — Admin ochishi kutilmoqda).`);

      try {
        const { notifyRoundCompleted, notifySeasonCompleted } = require('./notificationsService');
        notifyRoundCompleted(league.id, league.current_round).catch(() => {});
        // Non-blocking AI Round Recap draft sent to live admins for approval
        try {
          const { generateRoundRecapPost } = require('./aiMediaService');
          generateRoundRecapPost(league.id, league.current_round, { sendToAdmins: true }).catch(() => {});
        } catch (recapErr) {}
        if (isLastRound) {
          notifySeasonCompleted(league.id).catch(() => {});
          try {
            const { syncCompletedLeaguesToBrackets } = require('./playoffService');
            syncCompletedLeaguesToBrackets();
          } catch (syncErr) {
            console.warn('⚠️ [PlayoffSync] roundManager sync xatoligi:', syncErr.message);
          }
        }
      } catch (e) {}

      broadcast({
        type: 'round_completed',
        leagueId: league.id,
        round: league.current_round,
        isLastRound,
        message: `${league.current_round}-turning barcha uchrashuvlari yakunlandi! Keyingi turni Admin Paneldan ochish mumkin.`
      });
    }

    broadcast({ type: 'standings_updated', leagueId: league.id });
    return {
      advanced: false,
      roundCompleted: true,
      isLastRound,
      currentRound: league.current_round
    };
  }

  // If a match was reopened/disputed in current_round, clear round_completed flag
  if (Number(league.round_completed) === 1) {
    db.prepare('UPDATE leagues SET round_completed = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(league.id);
  }

  return { advanced: false, roundCompleted: false, currentRound: league.current_round };
}

module.exports = {
  parseRoundLocks,
  isRoundLockedForLeague,
  checkRoundLocked,
  settleWithdrawnMatchesInRound,
  checkAndAdvanceRound
};
