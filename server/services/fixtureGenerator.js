/**
 * Fixture Generator for Round-Robin League (Berger Tables / Circle Method)
 * Supports:
 * - Arbitrary rounds_count (1..30) across multiple legs/cycles
 * - Optional random shuffle
 * - Home/Away balancing and automatic reversal on subsequent cycles
 * - Fair rotating BYE rest when participant count is odd
 * - Appending a single round to an existing schedule
 */

const { resolveClub } = require('../../data/clubs');

function shuffleArray(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Generates circle-method pairings for a specific 0-based round index
 * given an even-length array (with null for BYE if odd player count).
 */
function buildRoundPairings(baseList, roundZeroIdx, balanceHomeAway = true) {
  const numTeams = baseList.length;
  const cycleRounds = numTeams - 1;
  const half = numTeams / 2;
  const cycleIndex = Math.floor(roundZeroIdx / cycleRounds);
  const stepInCycle = roundZeroIdx % cycleRounds;

  // Rotate elements [1..n-1] clockwise by stepInCycle keeping index 0 fixed
  const fixed = baseList[0];
  const rest = baseList.slice(1);
  const rotatedRest = new Array(rest.length);
  for (let i = 0; i < rest.length; i++) {
    rotatedRest[(i + stepInCycle) % rest.length] = rest[i];
  }
  const current = [fixed, ...rotatedRest];

  const pairings = [];
  for (let i = 0; i < half; i++) {
    let home = current[i];
    let away = current[numTeams - 1 - i];

    // Skip BYE slot (that player rests this round)
    if (home === null || away === null) continue;

    let flip = false;
    if (balanceHomeAway) {
      // Berger home/away alternation within cycle
      if (i === 0) {
        flip = (stepInCycle % 2 === 1);
      } else {
        flip = ((stepInCycle + i) % 2 === 1);
      }
      // Reverse home/away on odd cycles (2nd leg, 4th leg, etc.)
      if (cycleIndex % 2 === 1) {
        flip = !flip;
      }
    } else if (cycleIndex % 2 === 1) {
      // Even without intra-cycle balancing, still flip home/away on subsequent legs
      flip = true;
    }

    if (flip) {
      [home, away] = [away, home];
    }
    pairings.push({ homeId: home, awayId: away });
  }

  return pairings;
}

/**
 * Generates round-robin fixtures for a list of participants.
 * Backward-compatible: generateRoundRobinFixtures(participants) generates 1 full cycle.
 * Extended: generateRoundRobinFixtures(participants, { roundsCount, shuffle, balanceHomeAway, startRound })
 *
 * @param {Array<{id: number}>} participants
 * @param {Object} [options]
 * @returns {Array<{round: number, homeId: number, awayId: number}>}
 */
function generateRoundRobinFixtures(participants, options = {}) {
  if (!participants || participants.length < 2) {
    return [];
  }

  const {
    roundsCount = null,
    shuffle = true,
    balanceHomeAway = true,
    startRound = 1
  } = options;

  let baseList = participants.map(p => p.id);
  if (shuffle) {
    baseList = shuffleArray(baseList);
  }

  // If odd number of participants, add a dummy BYE (null) so 1 player rests each round
  if (baseList.length % 2 !== 0) {
    baseList.push(null);
  }

  const cycleRounds = baseList.length - 1;
  let totalRounds = cycleRounds;
  if (roundsCount !== null && roundsCount !== undefined) {
    const parsed = parseInt(roundsCount, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      totalRounds = Math.min(Math.max(parsed, 1), 30);
    }
  }

  const fixtures = [];
  for (let rIdx = 0; rIdx < totalRounds; rIdx++) {
    const roundNumber = startRound + rIdx;
    const roundPairings = buildRoundPairings(baseList, rIdx, balanceHomeAway);
    for (const pair of roundPairings) {
      fixtures.push({
        round: roundNumber,
        homeId: pair.homeId,
        awayId: pair.awayId
      });
    }
  }

  return fixtures;
}

/**
 * Generates fixtures for a single appended round (roundNumber),
 * using Berger rotation at (roundNumber - 1) and balancing home/away against existing matches.
 */
function generateSingleRoundFixtures(participants, roundNumber, existingMatches = [], options = {}) {
  if (!participants || participants.length < 2) {
    return [];
  }

  const { shuffle = false, balanceHomeAway = true } = options;

  let baseList = participants.map(p => p.id);
  if (shuffle) {
    baseList = shuffleArray(baseList);
  }
  if (baseList.length % 2 !== 0) {
    baseList.push(null);
  }

  const roundZeroIdx = Math.max(0, (parseInt(roundNumber, 10) || 1) - 1);
  const rawPairings = buildRoundPairings(baseList, roundZeroIdx, balanceHomeAway);

  // Fine-tune home/away using historical home counts if existingMatches are supplied
  if (balanceHomeAway && Array.isArray(existingMatches) && existingMatches.length > 0) {
    const homeCount = new Map();
    const pairHomeHistory = new Map();
    for (const m of existingMatches) {
      homeCount.set(m.home_participant_id, (homeCount.get(m.home_participant_id) || 0) + 1);
      const key = `${Math.min(m.home_participant_id, m.away_participant_id)}_${Math.max(m.home_participant_id, m.away_participant_id)}`;
      pairHomeHistory.set(key, m.home_participant_id);
    }

    return rawPairings.map(({ homeId, awayId }) => {
      const key = `${Math.min(homeId, awayId)}_${Math.max(homeId, awayId)}`;
      const lastHome = pairHomeHistory.get(key);
      if (lastHome === homeId) {
        return { round: roundNumber, homeId: awayId, awayId: homeId };
      }
      if (lastHome === undefined) {
        const hCnt = homeCount.get(homeId) || 0;
        const aCnt = homeCount.get(awayId) || 0;
        if (hCnt > aCnt) {
          return { round: roundNumber, homeId: awayId, awayId: homeId };
        }
      }
      return { round: roundNumber, homeId, awayId };
    });
  }

  return rawPairings.map(p => ({ round: roundNumber, homeId: p.homeId, awayId: p.awayId }));
}

/**
 * Calculate Standings Table from active participants and completed matches.
 * Note: Handles matches against removed/tech-loss participants cleanly so active
 * opponents still receive their earned points and goals (e.g. 3-0 tech wins).
 * Tie-breakers:
 * 1. Points (Win = 3, Draw = 1, Loss = 0)
 * 2. Goal Difference (TF)
 * 3. Goals Scored (UG)
 * 4. Head-to-Head (O'zaro o'yin)
 */
function calculateStandings(participants, matches) {
  const stats = {};

  participants.forEach(p => {
    const club = resolveClub(p.club_id, p.club_name);
    const isVip = (
      p.vip_type === 'permanent' && (!p.vip_expires_at || new Date(p.vip_expires_at).getTime() > Date.now())
    ) || (
      p.vip_type === 'tournament' && (!p.vip_expires_at || new Date(p.vip_expires_at).getTime() > Date.now())
    );
    const basePlayed = Number(p.base_played) || 0;
    const baseWon = Number(p.base_won) || 0;
    const baseDrawn = Number(p.base_drawn) || 0;
    const baseLost = Number(p.base_lost) || 0;
    const baseGf = Number(p.base_gf) || 0;
    const baseGa = Number(p.base_ga) || 0;
    const basePoints = (p.base_points !== undefined && p.base_points !== null && Number(p.base_points) > 0)
      ? Number(p.base_points)
      : (baseWon * 3 + baseDrawn);
    const penaltyPoints = Math.max(0, Number(p.penalty_points) || 0);

    stats[p.id] = {
      id: p.id,
      participant_id: p.id,
      status: p.status || 'active',
      player_name: p.player_name,
      club_id: club ? club.id : (p.club_id || null),
      club_name: club ? club.name : (p.club_name || ''),
      club_short: club ? club.shortName : (p.club_name ? String(p.club_name).slice(0, 3).toUpperCase() : ''),
      club_logo: club ? club.logo : null,
      club_league: club ? club.league : '',
      club_badge_color: club ? club.color : (p.club_badge_color || '#19c9ff'),
      avatar_url: p.avatar_url,
      telegram_id: p.telegram_id,
      username: p.username,
      is_vip: isVip,
      vip_type: isVip ? p.vip_type : 'none',
      ucl_direct_qualified: Boolean(Number(p.ucl_direct_qualified) === 1),
      tech_losses: Number(p.tech_losses) || 0,
      penalty_points: penaltyPoints,
      played: basePlayed,
      won: baseWon,
      drawn: baseDrawn,
      lost: baseLost,
      goals_for: baseGf,
      goals_against: baseGa,
      goal_diff: baseGf - baseGa,
      points: basePoints - penaltyPoints,
      form: [] // last 5 results: ['W', 'D', 'L']
    };
  });

  const completedMatches = matches.filter(m => m.status === 'finished' && m.home_score !== null && m.away_score !== null);

  completedMatches.forEach(m => {
    const home = stats[m.home_participant_id];
    const away = stats[m.away_participant_id];

    if (!home && !away) return;

    if (home) {
      home.played += 1;
      home.goals_for += m.home_score;
      home.goals_against += m.away_score;
      if (m.home_score > m.away_score) {
        home.won += 1;
        home.points += 3;
        home.form.push('W');
      } else if (m.home_score < m.away_score) {
        home.lost += 1;
        home.form.push('L');
      } else {
        home.drawn += 1;
        home.points += 1;
        home.form.push('D');
      }
    }

    if (away) {
      away.played += 1;
      away.goals_for += m.away_score;
      away.goals_against += m.home_score;
      if (m.away_score > m.home_score) {
        away.won += 1;
        away.points += 3;
        away.form.push('W');
      } else if (m.away_score < m.home_score) {
        away.lost += 1;
        away.form.push('L');
      } else {
        away.drawn += 1;
        away.points += 1;
        away.form.push('D');
      }
    }
  });

  // Calculate goal diff and keep only last 5 form matches
  Object.values(stats).forEach(s => {
    s.goal_diff = s.goals_for - s.goals_against;
    s.form = s.form.slice(-5);
  });

  // Sort by Points -> Goal Diff -> Goals Scored -> Head to Head
  const sorted = Object.values(stats).sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.goal_diff !== a.goal_diff) return b.goal_diff - a.goal_diff;
    if (b.goals_for !== a.goals_for) return b.goals_for - a.goals_for;

    const h2h = completedMatches.find(
      m => (m.home_participant_id === a.participant_id && m.away_participant_id === b.participant_id) ||
           (m.home_participant_id === b.participant_id && m.away_participant_id === a.participant_id)
    );

    if (h2h) {
      const aIsHome = h2h.home_participant_id === a.participant_id;
      const aScore = aIsHome ? h2h.home_score : h2h.away_score;
      const bScore = aIsHome ? h2h.away_score : h2h.home_score;
      if (aScore !== bScore) return bScore - aScore;
    }

    return (a.player_name || '').localeCompare(b.player_name || '');
  });

  return sorted.map((item, index) => ({
    rank: index + 1,
    ...item
  }));
}

module.exports = {
  generateRoundRobinFixtures,
  generateSingleRoundFixtures,
  calculateStandings
};
