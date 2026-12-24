/**
 * AI Analytics, Qualification Calculator, Player DNA, Trust Score & 23:30 Night Referee Service
 *
 * Modules:
 * 1. analyzeMatchup(leagueId, homeParticipantId, awayParticipantId)
 *    - Poisson + form-weighted model (strictly integer Win% + Draw% + Lose% === 100%)
 *    - Predicted exact score, H2H history, last-5 form, avgGF/avgGA, Player DNA Scouting
 * 2. calculateQualificationPath(leagueId, participantId)
 *    - Remaining matches, ChL (Top 1-4) & Challenge (Top 5-8) cutoff gaps, probability %,
 *      exact mathematical points requirement, and next-match Win/Draw/Loss rank scenarios
 * 3. updateTrustScore(participantId, delta, reason)
 *    - Clamped [0..100] reliability score & missed_rounds_streak tracking
 * 4. buildNightRefereeReport(leagueId, roundNumber)
 *    - 23:30 summary + 1-click admin inline resolution buttons (Home 3:0 / Away 3:0 / 0:0)
 * 5. checkInactivePlayersAndSuggestSwap(leagueId)
 *    - Detects missed_rounds_streak >= 2 players, warns them, and suggests 1-click waitlist swap
 */
const db = require('../db');
const config = require('../config');
const { calculateStandings } = require('./fixtureGenerator');
const { scheduleNeonSync } = require('./neonSync');
const { escapeHtml, createAppButton } = require('./botNotifier');
const { getUserLang } = require('./i18n');

const FACTORIAL_CACHE = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800];

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function poissonPmf(k, lambda) {
  if (k < 0 || lambda <= 0) return k === 0 ? 1 : 0;
  const fact = k < FACTORIAL_CACHE.length ? FACTORIAL_CACHE[k] : (() => {
    let f = 1;
    for (let i = 2; i <= k; i++) f *= i;
    return f;
  })();
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / fact;
}

/**
 * Largest Remainder (Hamilton) apportionment guaranteeing integer sum === 100.
 */
function apportionTo100(probs) {
  const safe = probs.map((p) => (Number.isFinite(p) && p > 0 ? p : 0));
  const total = safe.reduce((a, b) => a + b, 0);
  if (total <= 0) return [34, 32, 34];

  const exact = safe.map((p) => (p / total) * 100);
  const floored = exact.map((v) => Math.floor(v));
  let remainder = 100 - floored.reduce((a, b) => a + b, 0);

  const ranked = exact
    .map((v, idx) => ({ idx, frac: v - floored[idx] }))
    .sort((a, b) => b.frac - a.frac);

  for (let i = 0; i < remainder; i++) {
    floored[ranked[i % ranked.length].idx] += 1;
  }

  return floored;
}

/**
 * Compute chronological last-5 form (W/D/L) for a participant from league matches.
 */
function computeRecentForm(participantId, finishedMatches) {
  const own = finishedMatches
    .filter((m) =>
      Number(m.home_participant_id) === Number(participantId) ||
      Number(m.away_participant_id) === Number(participantId)
    )
    .sort((a, b) => (Number(a.round) - Number(b.round)) || (Number(a.id) - Number(b.id)));

  const last5 = own.slice(-5).map((m) => {
    const isHome = Number(m.home_participant_id) === Number(participantId);
    const myG = isHome ? Number(m.home_score) : Number(m.away_score);
    const oppG = isHome ? Number(m.away_score) : Number(m.home_score);
    if (myG > oppG) return 'W';
    if (myG < oppG) return 'L';
    return 'D';
  });

  if (last5.length === 0) {
    return { form: [], formStr: '—', formScore: 0.5 };
  }

  // Slight recency weighting (newest match counts slightly more)
  let weightedPts = 0;
  let maxWeighted = 0;
  last5.forEach((res, idx) => {
    const w = 1 + idx * 0.15;
    const pts = res === 'W' ? 3 : (res === 'D' ? 1 : 0);
    weightedPts += pts * w;
    maxWeighted += 3 * w;
  });

  return {
    form: last5,
    formStr: last5.join(''),
    formScore: maxWeighted > 0 ? weightedPts / maxWeighted : 0.5
  };
}

/**
 * Compute scouting Player DNA archetype + strengths & weaknesses.
 */
function computePlayerDna(stats, totalTeams = 10) {
  const played = Number(stats.played) || 0;
  const avgGF = Number(stats.avgGF) || 0;
  const avgGA = Number(stats.avgGA) || 0;
  const winRate = Number(stats.winRate) || 0;
  const drawn = Number(stats.drawn) || 0;
  const rank = Number(stats.rank) || totalTeams;
  const formScore = Number(stats.formScore ?? 0.5);

  const strengths = [];
  const weaknesses = [];

  if (played < 2) {
    return {
      label: 'Yangi / Sirli raqib',
      code: 'unknown',
      strengths: ["Hali yetarli o'yin o'tkazmagan (uslubi kutilmagan bo'lishi mumkin)"],
      weaknesses: ["Liga ritmiga moslashish jarayonida"],
      avgGF: Number(avgGF.toFixed(2)),
      avgGA: Number(avgGA.toFixed(2)),
      winRate
    };
  }

  let label = "Muvozanatli o'yinchi";
  let code = 'balanced';

  if (avgGF >= 2.8) {
    label = 'Hujumkor mashina';
    code = 'attacking_machine';
  } else if (avgGA <= 1.0) {
    label = 'Temir himoya';
    code = 'iron_defense';
  } else if (rank <= Math.max(2, Math.ceil(totalTeams * 0.25)) && winRate >= 60) {
    label = 'Barqaror favorit';
    code = 'consistent_favorite';
  } else if (avgGF >= 2.2 && avgGA >= 2.0) {
    label = 'Golli shou ustasi';
    code = 'goal_machine_open';
  } else if (played >= 3 && (drawn / played) >= 0.4) {
    label = 'Durangchi taktika';
    code = 'draw_specialist';
  } else if (rank > Math.ceil(totalTeams * 0.6) && (avgGF >= 1.5 || formScore >= 0.45)) {
    label = 'Xavfli autsayder';
    code = 'dangerous_underdog';
  } else if (winRate < 25 && avgGA >= 2.2) {
    label = 'Himoyada bosim ostida';
    code = 'struggling_defense';
  }

  if (avgGF >= 2.5) strengths.push(`Kuchli hujum (o'yiniga o'rtacha ${avgGF.toFixed(1)} gol)`);
  else if (avgGF >= 1.8) strengths.push(`Barqaror gol urish (${avgGF.toFixed(1)} gol/o'yin)`);

  if (avgGA <= 1.0) strengths.push(`Juda zich himoya (o'yiniga atigi ${avgGA.toFixed(1)} gol o'tkazadi)`);
  else if (avgGA <= 1.4) strengths.push(`Tartibli himoya (${avgGA.toFixed(1)} gol/o'yin)`);

  if (formScore >= 0.7) strengths.push("So'nggi turlarda yuqori sport formasi");
  if (winRate >= 65) strengths.push(`Yuqori g'alaba foizi (${winRate}%)`);

  if (avgGA >= 2.2) weaknesses.push(`Ochiq himoya (o'yiniga ${avgGA.toFixed(1)} gol o'tkazmoqda)`);
  else if (avgGA >= 1.7) weaknesses.push(`Qarshi hujumlarda bo'shliq qoldiradi (${avgGA.toFixed(1)} o'tkazilgan gol)`);

  if (avgGF <= 1.1) weaknesses.push(`Gol urishda qiynalmoqda (${avgGF.toFixed(1)} gol/o'yin)`);
  if (formScore <= 0.3) weaknesses.push("So'nggi o'yinlarda formasi pasaygan");

  if (strengths.length === 0) strengths.push("O'yin davomida muvozanatni saqlaydi");
  if (weaknesses.length === 0) weaknesses.push("Kuchli raqiblarga qarshi bosim ostida xatoga yo'l qo'yishi mumkin");

  return {
    label,
    code,
    strengths,
    weaknesses,
    avgGF: Number(avgGF.toFixed(2)),
    avgGA: Number(avgGA.toFixed(2)),
    winRate
  };
}

/**
 * 1A. Pre-match AI Analytics (Poisson + Form Weight + H2H + Player DNA)
 * Guarantees: winPct + drawPct + losePct === 100 (integers).
 */
function analyzeMatchup(leagueId, homeParticipantId, awayParticipantId, options = {}) {
  const database = options.dbRef || db;
  const lid = parseInt(leagueId, 10);
  const hid = parseInt(homeParticipantId, 10);
  const aid = parseInt(awayParticipantId, 10);

  if (!Number.isFinite(lid) || !Number.isFinite(hid) || !Number.isFinite(aid)) {
    throw new Error('analyzeMatchup requires valid leagueId, homeParticipantId, and awayParticipantId');
  }

  const league = database.prepare('SELECT * FROM leagues WHERE id = ?').get(lid);
  const participants = database.prepare(
    "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant', 'archived')"
  ).all(lid);
  const matches = database.prepare('SELECT * FROM matches WHERE league_id = ?').all(lid);

  const standings = calculateStandings(participants, matches);
  const totalTeams = Math.max(1, standings.length);
  const stById = new Map(standings.map((s) => [Number(s.participant_id || s.id), s]));
  const pById = new Map(participants.map((p) => [Number(p.id), p]));

  const homeP = pById.get(hid);
  const awayP = pById.get(aid);
  if (!homeP || !awayP) {
    throw new Error('One or both participants not found in league');
  }

  const finishedMatches = matches.filter(
    (m) => m.status === 'finished' && m.home_score !== null && m.away_score !== null
  );

  // Compute league baseline average goals per side per match
  let totalGoals = 0;
  for (const m of finishedMatches) {
    totalGoals += Number(m.home_score || 0) + Number(m.away_score || 0);
  }
  const leagueAvg = finishedMatches.length > 0
    ? clamp(totalGoals / (finishedMatches.length * 2), 1.0, 3.2)
    : 1.55;

  const buildSide = (pid, pRow) => {
    const st = stById.get(pid) || {
      rank: totalTeams, points: 0, played: 0, won: 0, drawn: 0, lost: 0,
      goals_for: 0, goals_against: 0, goal_diff: 0
    };
    const played = Number(st.played) || 0;
    const gf = Number(st.goals_for) || 0;
    const ga = Number(st.goals_against) || 0;
    const won = Number(st.won) || 0;
    const drawn = Number(st.drawn) || 0;
    const lost = Number(st.lost) || 0;
    const avgGF = played > 0 ? gf / played : 0;
    const avgGA = played > 0 ? ga / played : 0;
    const winRate = played > 0 ? Math.round((won / played) * 100) : 0;
    const recent = computeRecentForm(pid, finishedMatches);
    const dna = computePlayerDna({
      played, avgGF, avgGA, winRate, drawn, rank: st.rank, formScore: recent.formScore
    }, totalTeams);

    return {
      participantId: pid,
      clubName: pRow.club_name || st.club_name || pRow.player_name,
      playerName: pRow.player_name,
      username: pRow.username || null,
      telegramId: pRow.telegram_id || null,
      rank: Number(st.rank) || totalTeams,
      totalTeams,
      points: Number(st.points) || 0,
      played,
      won,
      drawn,
      lost,
      gf,
      ga,
      gd: Number(st.goal_diff) || (gf - ga),
      avgGF: Number(avgGF.toFixed(2)),
      avgGA: Number(avgGA.toFixed(2)),
      winRate,
      form: recent.form,
      formStr: recent.formStr,
      formScore: Number(recent.formScore.toFixed(3)),
      trustScore: Number(pRow.trust_score ?? 100),
      missedRoundsStreak: Number(pRow.missed_rounds_streak ?? 0),
      dna
    };
  };

  const home = buildSide(hid, homeP);
  const away = buildSide(aid, awayP);

  // Head-to-Head (H2H) inside this league
  const h2hMatches = finishedMatches.filter((m) =>
    (Number(m.home_participant_id) === hid && Number(m.away_participant_id) === aid) ||
    (Number(m.home_participant_id) === aid && Number(m.away_participant_id) === hid)
  );
  let homeH2hWins = 0;
  let awayH2hWins = 0;
  let h2hDraws = 0;
  let homeH2hGoals = 0;
  let awayH2hGoals = 0;

  for (const m of h2hMatches) {
    const isHomeActuallyHome = Number(m.home_participant_id) === hid;
    const hg = isHomeActuallyHome ? Number(m.home_score) : Number(m.away_score);
    const ag = isHomeActuallyHome ? Number(m.away_score) : Number(m.home_score);
    homeH2hGoals += hg;
    awayH2hGoals += ag;
    if (hg > ag) homeH2hWins++;
    else if (hg < ag) awayH2hWins++;
    else h2hDraws++;
  }

  const h2h = {
    played: h2hMatches.length,
    homeWins: homeH2hWins,
    awayWins: awayH2hWins,
    draws: h2hDraws,
    homeGoals: homeH2hGoals,
    awayGoals: awayH2hGoals,
    summary: h2hMatches.length > 0
      ? `${h2hMatches.length} o'yin: ${home.clubName} ${homeH2hWins}G' / ${h2hDraws}D / ${awayH2hWins}G' ${away.clubName} (gollar ${homeH2hGoals}:${awayH2hGoals})`
      : "Joriy mavsumda hali o'zaro o'ynashmagan"
  };

  // Empirical-Bayes smoothed attack & defense ratings
  const priorGames = 2.0;
  const homeAttack = ((home.gf + priorGames * leagueAvg) / (home.played + priorGames)) / leagueAvg;
  const homeDefense = ((home.ga + priorGames * leagueAvg) / (home.played + priorGames)) / leagueAvg;
  const awayAttack = ((away.gf + priorGames * leagueAvg) / (away.played + priorGames)) / leagueAvg;
  const awayDefense = ((away.ga + priorGames * leagueAvg) / (away.played + priorGames)) / leagueAvg;

  // Form weight multiplier (0.85 .. 1.15)
  const homeFormMult = 0.85 + 0.30 * home.formScore;
  const awayFormMult = 0.85 + 0.30 * away.formScore;

  // Slight H2H edge if H2H history exists
  let h2hHomeMult = 1.0;
  let h2hAwayMult = 1.0;
  if (h2h.played > 0) {
    const h2hDiff = (homeH2hWins - awayH2hWins) / h2h.played;
    h2hHomeMult = clamp(1 + h2hDiff * 0.06, 0.94, 1.06);
    h2hAwayMult = clamp(1 - h2hDiff * 0.06, 0.94, 1.06);
  }

  // Slight home pitch nudge (1.03)
  const lambdaHome = clamp(leagueAvg * homeAttack * awayDefense * homeFormMult * 1.03 * h2hHomeMult, 0.35, 5.2);
  const lambdaAway = clamp(leagueAvg * awayAttack * homeDefense * awayFormMult * h2hAwayMult, 0.35, 5.2);

  // Full Poisson grid (0..8 goals each)
  const MAX_G = 8;
  let rawHomeWin = 0;
  let rawDraw = 0;
  let rawAwayWin = 0;
  let bestScore = { home: 1, away: 1, prob: -1 };

  for (let i = 0; i <= MAX_G; i++) {
    const pH = poissonPmf(i, lambdaHome);
    for (let j = 0; j <= MAX_G; j++) {
      const pA = poissonPmf(j, lambdaAway);
      const p = pH * pA;
      if (i > j) rawHomeWin += p;
      else if (i === j) rawDraw += p;
      else rawAwayWin += p;

      if (p > bestScore.prob) {
        bestScore = { home: i, away: j, prob: p };
      }
    }
  }

  const [winPct, drawPct, losePct] = apportionTo100([rawHomeWin, rawDraw, rawAwayWin]);

  return {
    leagueId: lid,
    leagueCode: String(league?.code || 'A').toUpperCase(),
    leagueName: league?.name || `${String(league?.code || 'A').toUpperCase()} Liga`,
    home,
    away,
    h2h,
    leagueAvgGoals: Number(leagueAvg.toFixed(2)),
    expectedGoals: {
      home: Number(lambdaHome.toFixed(2)),
      away: Number(lambdaAway.toFixed(2))
    },
    probabilities: {
      homeWin: winPct,
      draw: drawPct,
      awayWin: losePct,
      sum: winPct + drawPct + losePct
    },
    winPct,
    drawPct,
    losePct,
    predictedScore: {
      home: bestScore.home,
      away: bestScore.away,
      formatted: `${bestScore.home} : ${bestScore.away}`
    }
  };
}

/**
 * 1B. ChL (Top 1-4) & Challenge (Top 5-8) Qualification Path Calculator
 */
function calculateQualificationPath(leagueId, participantId, options = {}) {
  const database = options.dbRef || db;
  const lid = parseInt(leagueId, 10);
  const pid = parseInt(participantId, 10);

  if (!Number.isFinite(lid) || !Number.isFinite(pid)) {
    throw new Error('calculateQualificationPath requires valid leagueId and participantId');
  }

  const league = database.prepare('SELECT * FROM leagues WHERE id = ?').get(lid);
  const participants = database.prepare(
    "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant', 'archived')"
  ).all(lid);
  const matches = database.prepare('SELECT * FROM matches WHERE league_id = ?').all(lid);

  const standings = calculateStandings(participants, matches);
  const totalTeams = standings.length;
  const target = standings.find((s) => Number(s.participant_id || s.id) === pid);
  if (!target) {
    throw new Error('Participant not found in standings');
  }

  const remainingByPid = new Map();
  for (const p of participants) {
    const rem = matches.filter(
      (m) =>
        (Number(m.home_participant_id) === Number(p.id) || Number(m.away_participant_id) === Number(p.id)) &&
        m.status !== 'finished' &&
        m.status !== 'cancelled'
    ).length;
    remainingByPid.set(Number(p.id), rem);
  }

  const rank = Number(target.rank) || totalTeams;
  const points = Number(target.points) || 0;
  const played = Number(target.played) || 0;
  const remainingMatches = remainingByPid.get(pid) ?? 0;
  const maxPossiblePoints = points + remainingMatches * 3;
  const myPpg = played > 0 ? points / played : 1.4;

  // Cutoff thresholds (Top 4 = ChL, Top 8 = Challenge)
  const uclSpots = Math.min(4, totalTeams);
  const challengeSpots = Math.min(8, totalTeams);

  const fourth = standings[uclSpots - 1] || target;
  const fifth = standings[uclSpots] || null;
  const eighth = standings[challengeSpots - 1] || target;
  const ninth = standings[challengeSpots] || null;

  const uclCutoffPoints = Number(fourth.points) || 0;
  const challengeCutoffPoints = Number(eighth.points) || 0;

  // Exact mathematical clinch / elimination checks for ChL (Top 4)
  const fifthRemaining = fifth ? (remainingByPid.get(Number(fifth.participant_id || fifth.id)) ?? 0) : 0;
  const fifthMaxPoints = fifth ? (Number(fifth.points || 0) + fifthRemaining * 3) : -1;
  const fourthRemaining = remainingByPid.get(Number(fourth.participant_id || fourth.id)) ?? 0;
  const fourthPpg = (Number(fourth.played) || 0) > 0 ? (Number(fourth.points) || 0) / Number(fourth.played) : 1.5;
  const fifthPpg = fifth && (Number(fifth.played) || 0) > 0 ? (Number(fifth.points) || 0) / Number(fifth.played) : 1.3;

  let uclClinched = false;
  let uclEliminated = false;
  let uclProbability = 50;
  let pointsNeededForUcl = 0;

  if (totalTeams <= 4) {
    uclClinched = true;
    uclProbability = 100;
    pointsNeededForUcl = 0;
  } else if (remainingMatches === 0) {
    uclClinched = rank <= 4;
    uclEliminated = rank > 4;
    uclProbability = rank <= 4 ? 100 : 0;
    pointsNeededForUcl = 0;
  } else if (rank <= 4 && fifth && points > fifthMaxPoints) {
    uclClinched = true;
    uclProbability = 100;
    pointsNeededForUcl = 0;
  } else if (rank > 4 && maxPossiblePoints < uclCutoffPoints) {
    uclEliminated = true;
    uclProbability = 0;
    pointsNeededForUcl = Math.max(1, (uclCutoffPoints + 1) - points);
  } else {
    // Projected threshold to finish Top 4
    const rivalRef = rank <= 4 && fifth ? fifth : fourth;
    const rivalRem = rank <= 4 && fifth ? fifthRemaining : fourthRemaining;
    const rivalPpg = rank <= 4 && fifth ? fifthPpg : fourthPpg;
    const projectedRivalFinal = Number(rivalRef.points || 0) + rivalRem * clamp(rivalPpg, 0.7, 2.4);

    // Points needed for safe Top 4 finish (bounded by max remaining points)
    const rawNeeded = Math.ceil(projectedRivalFinal + (rank > 4 ? 0.5 : 0.0) - points);
    pointsNeededForUcl = clamp(rawNeeded, 0, remainingMatches * 3);

    // Smooth probability based on required PPG vs player's own PPG
    const requiredPpg = remainingMatches > 0 ? (rawNeeded / remainingMatches) : (rank <= 4 ? 0 : 99);
    if (rawNeeded <= 0) {
      uclProbability = rank <= 4 ? 94 : 85;
    } else if (requiredPpg > 3.0) {
      uclProbability = 4; // Needs rivals to drop points
    } else {
      const margin = myPpg - requiredPpg;
      const logistic = 1 / (1 + Math.exp(-1.75 * margin));
      uclProbability = clamp(Math.round(logistic * 100), 5, 96);
    }
  }

  // Challenge League (Top 8) probability
  const ninthRemaining = ninth ? (remainingByPid.get(Number(ninth.participant_id || ninth.id)) ?? 0) : 0;
  const ninthMaxPoints = ninth ? (Number(ninth.points || 0) + ninthRemaining * 3) : -1;
  const eighthRemaining = remainingByPid.get(Number(eighth.participant_id || eighth.id)) ?? 0;
  const eighthPpg = (Number(eighth.played) || 0) > 0 ? (Number(eighth.points) || 0) / Number(eighth.played) : 1.1;

  let challengeProbability = 50;
  let pointsNeededForChallenge = 0;
  if (totalTeams <= 8) {
    challengeProbability = 100;
  } else if (remainingMatches === 0) {
    challengeProbability = rank <= 8 ? 100 : 0;
  } else if (rank <= 8 && ninth && points > ninthMaxPoints) {
    challengeProbability = 100;
  } else if (rank > 8 && maxPossiblePoints < challengeCutoffPoints) {
    challengeProbability = 0;
    pointsNeededForChallenge = Math.max(1, (challengeCutoffPoints + 1) - points);
  } else {
    const projected8th = Number(eighth.points || 0) + eighthRemaining * clamp(eighthPpg, 0.5, 2.0);
    const rawNeedCh = Math.ceil(projected8th - points);
    pointsNeededForChallenge = clamp(rawNeedCh, 0, remainingMatches * 3);
    const reqPpgCh = remainingMatches > 0 ? rawNeedCh / remainingMatches : 0;
    const logisticCh = 1 / (1 + Math.exp(-1.7 * (myPpg - reqPpgCh)));
    challengeProbability = clamp(Math.round(logisticCh * 100), 5, 97);
  }

  // Simulate exact standings rank after next match (+3 / +1 / +0)
  const simulateRank = (addPts) => {
    const simulated = standings.map((s) => ({
      pid: Number(s.participant_id || s.id),
      pts: Number(s.points || 0) + (Number(s.participant_id || s.id) === pid ? addPts : 0),
      gd: Number(s.goal_diff || 0) + (Number(s.participant_id || s.id) === pid ? (addPts === 3 ? 1 : 0) : 0),
      gf: Number(s.goals_for || 0)
    }));
    simulated.sort((a, b) => (b.pts - a.pts) || (b.gd - a.gd) || (b.gf - a.gf));
    const idx = simulated.findIndex((s) => s.pid === pid);
    return idx >= 0 ? idx + 1 : rank;
  };

  const winRank = simulateRank(3);
  const drawRank = simulateRank(1);
  const lossRank = simulateRank(0);

  const gapToUcl = rank <= 4
    ? (fifth ? points - Number(fifth.points || 0) : 0) // positive lead above 5th
    : (uclCutoffPoints - points);                       // points behind 4th

  const gapToChallenge = rank <= 8
    ? (ninth ? points - Number(ninth.points || 0) : 0)
    : (challengeCutoffPoints - points);

  let uclSummary = '';
  if (uclClinched) {
    uclSummary = "Tabriklaymiz! Siz allaqachon Chempionlar Ligasi (Top 1–4) yo'llanmasini matematik kafolatlagansiz.";
  } else if (uclEliminated) {
    uclSummary = `Matematik jihatdan Top 4 (ChL) ga yetish imkoni qolmadi (maksimal ${maxPossiblePoints} ochko, 4-o'rin ${uclCutoffPoints} ochko). Asosiy maqsad — Chellenj Liga (Top 8)!`;
  } else if (pointsNeededForUcl <= 0) {
    uclSummary = `Ajoyib holat! Hozir ${rank}-o'rindasiz (${points} ochko). Qolgan ${remainingMatches} turda barqaror o'ynasangiz ChL (Top 1–4) kafolatlanadi.`;
  } else {
    uclSummary = `Qolgan ${remainingMatches} turda kamida ${pointsNeededForUcl} ochko olsangiz Chempionlar Ligasiga (Top 1–4) chiqasiz.`;
  }

  const challengeSummary = challengeProbability >= 100
    ? "Top 8 (Chellenj Liga / ChL) zonasi kafolatlangan."
    : (challengeProbability === 0
      ? "Top 8 zonasiga matematik imkoniyat qolmadi."
      : `Top 8 (kamida Chellenj Liga) uchun qolgan ${remainingMatches} turda taxminan ${pointsNeededForChallenge} ochko kerak (ehtimol ${challengeProbability}%).`);

  return {
    leagueId: lid,
    leagueCode: String(league?.code || 'A').toUpperCase(),
    participantId: pid,
    clubName: target.club_name || target.player_name,
    rank,
    totalTeams,
    points,
    played,
    remainingMatches,
    maxPossiblePoints,
    uclCutoffPoints,
    challengeCutoffPoints,
    gapToUcl,
    gapToChallenge,
    uclClinched,
    uclEliminated,
    uclProbability,
    challengeProbability,
    pointsNeededForUcl,
    pointsNeededForChallenge,
    nextMatchScenarios: {
      onWin: { points: points + 3, projectedRank: winRank, note: `Yutsa: ${points + 3} ochko (~${winRank}-o'rin)` },
      onDraw: { points: points + 1, projectedRank: drawRank, note: `Durang: ${points + 1} ochko (~${drawRank}-o'rin)` },
      onLoss: { points, projectedRank: lossRank, note: `Yutqazsa: ${points} ochko (~${lossRank}-o'rin)` }
    },
    uclSummary,
    challengeSummary
  };
}

/**
 * Detect if a user's Support AI / `/pes` query asks for pre-match analysis,
 * opponent scouting / DNA, or ChL qualification math (UZ / EN / PT).
 */
function detectAnalyticsIntent(text = '') {
  const s = String(text || '').toLowerCase();
  if (!s) return false;
  return /\b(analiz|tahlil|taxmin|foiz|imkoniyat|ehtimol|chl(?:ga|da)?|chempionlar\s*liga|chellenj|pley-?off|dnk|dna|scouting|raqibim\s*qanday|qanday\s*o['’]?ynaydi|keyingi\s*o['’]?yin(?:im)?|yuta\s*olamanmi|chiqa\s*olamanmi|statistika|predict|analysis|analyze|scout|chances|qualify|ucl|an[aá]lise|analisar|chance|classificar|advers[aá]rio\s*joga)\b/i.test(s);
}

/**
 * Automatically locate the player's target match (by mentioned club, mentioned round,
 * or next unplayed match) and compute real Poisson matchup + ChL path for Support AI context.
 */
function buildAnalyticsContextForPlayer(telegramId, userText = '', options = {}) {
  const database = options.dbRef || db;
  const tgId = String(telegramId || '').trim();
  if (!tgId) return { hasAnalytics: false, contextText: '', fallbackHtml: '' };

  const participant = database.prepare(`
    SELECT p.*, l.code as league_code, l.name as league_name, l.current_round, l.total_rounds, l.status as league_status
    FROM participants p
    JOIN leagues l ON p.league_id = l.id
    WHERE p.telegram_id = ? AND p.status = 'active' AND l.status != 'completed'
    ORDER BY CASE WHEN l.status = 'active' THEN 0 ELSE 1 END, p.id DESC
    LIMIT 1
  `).get(tgId);

  if (!participant) {
    return { hasAnalytics: false, contextText: '', fallbackHtml: '' };
  }

  const leagueId = participant.league_id;
  const allOwnMatches = database.prepare(`
    SELECT m.*,
      h.club_name as home_club, h.player_name as home_name, h.username as home_username,
      a.club_name as away_club, a.player_name as away_name, a.username as away_username
    FROM matches m
    JOIN participants h ON m.home_participant_id = h.id
    JOIN participants a ON m.away_participant_id = a.id
    WHERE m.league_id = ? AND (m.home_participant_id = ? OR m.away_participant_id = ?)
    ORDER BY m.round ASC, m.id ASC
  `).all(leagueId, participant.id, participant.id);

  // Extract optional round mention (e.g., "8-turda")
  const roundMatch = String(userText || '').match(/(?:^|[^\d])(\d{1,2})\s*[-–]?\s*tur|\bround\s*(\d{1,2})|\brodada\s*(\d{1,2})/i);
  const requestedRound = roundMatch ? parseInt(roundMatch[1] || roundMatch[2] || roundMatch[3], 10) : null;
  const lowerText = String(userText || '').toLowerCase();

  let targetMatch = null;

  // Priority 1: Mentioned opponent club name (prefer unplayed, else any match vs that club)
  if (lowerText.length >= 3) {
    const clubMatches = allOwnMatches.filter((m) => {
      const isHome = Number(m.home_participant_id) === Number(participant.id);
      const oppClub = String(isHome ? (m.away_club || m.away_name) : (m.home_club || m.home_name)).toLowerCase();
      if (oppClub.length < 3) return false;
      if (lowerText.includes(oppClub)) return true;
      // Match distinctive club keyword (e.g. "nasaf", "real", "barca", "arsenal", "milan")
      const tokens = oppClub.split(/\s+/).filter((w) => w.length >= 4 && !['club', 'city', 'united', 'sporting', 'real'].includes(w));
      return tokens.some((tok) => lowerText.includes(tok));
    });
    if (clubMatches.length > 0) {
      targetMatch = clubMatches.find((m) => requestedRound && Number(m.round) === requestedRound)
        || clubMatches.find((m) => m.status !== 'finished' && m.status !== 'cancelled')
        || clubMatches[clubMatches.length - 1];
    }
  }

  // Priority 2: Mentioned round
  if (!targetMatch && Number.isFinite(requestedRound)) {
    targetMatch = allOwnMatches.find((m) => Number(m.round) === requestedRound) || null;
  }

  // Priority 3: Current round or next unplayed match
  if (!targetMatch) {
    const curRound = Number(participant.current_round) || 1;
    targetMatch = allOwnMatches.find((m) => Number(m.round) === curRound && m.status !== 'finished' && m.status !== 'cancelled')
      || allOwnMatches.find((m) => m.status !== 'finished' && m.status !== 'cancelled')
      || allOwnMatches[allOwnMatches.length - 1]
      || null;
  }

  let qualification = null;
  try {
    qualification = calculateQualificationPath(leagueId, participant.id, { dbRef: database });
  } catch (e) {}

  let matchup = null;
  let playerPerspective = null;
  if (targetMatch) {
    try {
      matchup = analyzeMatchup(leagueId, targetMatch.home_participant_id, targetMatch.away_participant_id, { dbRef: database });
      const isHome = Number(targetMatch.home_participant_id) === Number(participant.id);
      const me = isHome ? matchup.home : matchup.away;
      const opp = isHome ? matchup.away : matchup.home;
      const myWinPct = isHome ? matchup.winPct : matchup.losePct;
      const myLosePct = isHome ? matchup.losePct : matchup.winPct;
      const drawPct = matchup.drawPct;
      const myPred = isHome ? matchup.predictedScore.home : matchup.predictedScore.away;
      const oppPred = isHome ? matchup.predictedScore.away : matchup.predictedScore.home;

      playerPerspective = {
        round: targetMatch.round,
        matchStatus: targetMatch.status,
        isHome,
        me,
        opp,
        myWinPct,
        drawPct,
        myLosePct,
        predictedForMe: `${myPred} : ${oppPred}`,
        predictedMatchOrder: `${matchup.home.clubName} ${matchup.predictedScore.formatted} ${matchup.away.clubName}`
      };
    } catch (e) {}
  }

  if (!qualification && !playerPerspective) {
    return { hasAnalytics: false, contextText: '', fallbackHtml: '' };
  }

  const lines = [
    `AI O'YINOLDI ANALIZ, O'YINCHI DNKSI VA CHL KALKULYATORI (REAL MATEMATIK POISSON HISOB-KITOBI — RAQAMLARNI O'ZGARTIRMASDAN ISHLAT!):`
  ];

  if (playerPerspective) {
    const { me, opp, myWinPct, drawPct, myLosePct, round, predictedMatchOrder } = playerPerspective;
    lines.push(
      `- Tahlil qilingan o'yin (${round}-tur): ${me.clubName} (Siz, ${me.rank}-o'rin, ${me.points} ochko, forma: ${me.formStr}, avgGF: ${me.avgGF}, avgGA: ${me.avgGA}, DNK: ${me.dna.label}) vs ${opp.clubName} (Raqib, ${opp.rank}-o'rin, ${opp.points} ochko, forma: ${opp.formStr}, avgGF: ${opp.avgGF}, avgGA: ${opp.avgGA}, DNK: ${opp.dna.label})`,
      `- Sizning g'alaba/durang/mag'lubiyat ehtimolingiz (yig'indisi 100%): Win ${myWinPct}% | Draw ${drawPct}% | Lose ${myLosePct}%`,
      `- Taxminiy hisob: ${predictedMatchOrder}`,
      `- O'zaro o'yin (H2H): ${matchup.h2h.summary}`,
      `- Raqib DNKsi (${opp.dna.label}): Kuchli tomoni — ${opp.dna.strengths.join('; ')}. Kuchsiz tomoni — ${opp.dna.weaknesses.join('; ')}.`,
      `- Sizning DNKingiz (${me.dna.label}): Kuchli tomoni — ${me.dna.strengths.join('; ')}.`
    );
  }

  if (qualification) {
    lines.push(
      `- ChL kalkulyatori (${qualification.leagueCode} Liga): Hozir ${qualification.rank}-o'rin (${qualification.points} ochko), qolgan o'yinlar: ${qualification.remainingMatches}, 4-o'rin (ChL chegarasi): ${qualification.uclCutoffPoints} ochko, 8-o'rin (Chellenj): ${qualification.challengeCutoffPoints} ochko.`,
      `- ChL (Top 1–4) imkoniyati: ${qualification.uclProbability}% | ${qualification.uclSummary}`,
      `- Keyingi o'yin ssenariylari: ${qualification.nextMatchScenarios.onWin.note} | ${qualification.nextMatchScenarios.onDraw.note} | ${qualification.nextMatchScenarios.onLoss.note}`
    );
  }

  // Deterministic HTML fallback if Gemini is ever unavailable
  const fallbackParts = [];
  if (playerPerspective) {
    const { me, opp, myWinPct, drawPct, myLosePct, round, predictedMatchOrder } = playerPerspective;
    fallbackParts.push(
      `📊 <b>${round}-tur AI Analiz: ${escapeHtml(me.clubName)} vs ${escapeHtml(opp.clubName)}</b>`,
      `• <b>Ehtimollar:</b> Win ${myWinPct}% | Draw ${drawPct}% | Lose ${myLosePct}%\n• 🎯 <b>Taxminiy hisob:</b> ${escapeHtml(predictedMatchOrder)}\n• <b>H2H:</b> ${escapeHtml(matchup.h2h.summary)}`,
      `🧬 <b>Raqib DNKsi (${escapeHtml(opp.clubName)}): ${escapeHtml(opp.dna.label)}</b>\n• Kuchli tomoni: ${escapeHtml(opp.dna.strengths[0] || '')}\n• Kuchsiz tomoni: ${escapeHtml(opp.dna.weaknesses[0] || '')}\n• Forma: <code>${escapeHtml(opp.formStr)}</code> (avg ${opp.avgGF} uradi / ${opp.avgGA} o'tkazadi)`
    );
  }
  if (qualification) {
    fallbackParts.push(
      `🏆 <b>ChL (Top 1–4) imkoniyati: ${qualification.uclProbability}%</b>\n• ${escapeHtml(qualification.uclSummary)}\n• ${escapeHtml(qualification.nextMatchScenarios.onWin.note)} | ${escapeHtml(qualification.nextMatchScenarios.onDraw.note)} | ${escapeHtml(qualification.nextMatchScenarios.onLoss.note)}`
    );
  }

  return {
    hasAnalytics: true,
    matchup,
    playerPerspective,
    qualification,
    contextText: lines.join('\n'),
    fallbackHtml: fallbackParts.join('\n\n')
  };
}

// ============================================================================
// 5A. TRUST SCORE (0..100) & MISSED ROUNDS STREAK
// ============================================================================

/**
 * Update a participant's trust_score (clamped 0..100) and optionally streak.
 * Standard deltas:
 *   +2  : played_on_time (resets missed_rounds_streak = 0)
 *   -15 : tech_loss (increments missed_rounds_streak + 1)
 *   -10 : unjustified_dispute
 *   -5  : late_contact_warning
 */
function updateTrustScore(participantId, delta, reason = '', options = {}) {
  const database = options.dbRef || db;
  const pid = parseInt(participantId, 10);
  const diff = Number(delta) || 0;
  if (!Number.isFinite(pid)) {
    throw new Error('Invalid participantId for updateTrustScore');
  }

  const row = database.prepare('SELECT id, trust_score, missed_rounds_streak FROM participants WHERE id = ?').get(pid);
  if (!row) return null;

  const prevScore = row.trust_score !== null && row.trust_score !== undefined ? Number(row.trust_score) : 100;
  const nextScore = clamp(Math.round(prevScore + diff), 0, 100);
  let nextStreak = Number(row.missed_rounds_streak) || 0;

  const cleanReason = String(reason || '').trim().toLowerCase();
  if (options.touchStreak !== false) {
    if (cleanReason === 'played_on_time') {
      nextStreak = 0;
    } else if (cleanReason === 'tech_loss' || cleanReason === 'missed_round') {
      nextStreak += 1;
    }
  }

  database.prepare(`
    UPDATE participants
    SET trust_score = ?, missed_rounds_streak = ?
    WHERE id = ?
  `).run(nextScore, nextStreak, pid);

  if (!options.skipSync && !options.dbRef) {
    scheduleNeonSync('update_trust_score');
  }

  return {
    participantId: pid,
    previousScore: prevScore,
    newScore: nextScore,
    delta: diff,
    missedRoundsStreak: nextStreak,
    reason: cleanReason || 'manual'
  };
}

// ============================================================================
// 5B. 23:30 "TUNGI SUDYA" (NIGHT REFEREE REPORT + 1-CLICK ADMIN BUTTONS)
// ============================================================================

function formatShortClubLabel(club, fallback) {
  const raw = String(club || fallback || 'Jamoa').trim();
  return raw.length > 14 ? `${raw.slice(0, 13)}…` : raw;
}

/**
 * Build structured 23:30 Night Referee report for all unplayed matches in a league round,
 * complete with ready-to-send 1-click inline admin buttons per match.
 */
function buildNightRefereeReport(leagueId, roundNumber = null, options = {}) {
  const database = options.dbRef || db;
  const lid = parseInt(leagueId, 10);
  const league = database.prepare('SELECT * FROM leagues WHERE id = ?').get(lid);
  if (!league) {
    return { leagueId: lid, roundNumber: roundNumber || 1, unplayedCount: 0, summaryHtml: '', matchCards: [] };
  }

  const targetRound = Number.isFinite(Number(roundNumber)) && Number(roundNumber) > 0
    ? Number(roundNumber)
    : (Number(league.current_round) || 1);
  const leagueCode = String(league.code || 'A').toUpperCase();
  const leagueName = league.name || `${leagueCode} Liga`;

  const unplayed = database.prepare(`
    SELECT
      m.id, m.round, m.status, m.agreed_time, m.proposed_time, m.proposed_by_participant_id,
      m.home_participant_id, m.away_participant_id,
      h.club_name as home_club, h.player_name as home_name, h.username as home_username, h.telegram_id as home_tg,
      COALESCE(h.trust_score, 100) as home_trust, COALESCE(h.missed_rounds_streak, 0) as home_streak,
      a.club_name as away_club, a.player_name as away_name, a.username as away_username, a.telegram_id as away_tg,
      COALESCE(a.trust_score, 100) as away_trust, COALESCE(a.missed_rounds_streak, 0) as away_streak
    FROM matches m
    JOIN participants h ON m.home_participant_id = h.id
    JOIN participants a ON m.away_participant_id = a.id
    WHERE m.league_id = ? AND m.round = ?
      AND m.status IN ('scheduled', 'live')
      AND h.status = 'active' AND a.status = 'active'
    ORDER BY m.id ASC
  `).all(lid, targetRound);

  if (unplayed.length === 0) {
    return {
      leagueId: lid,
      leagueCode,
      leagueName,
      roundNumber: targetRound,
      unplayedCount: 0,
      summaryHtml: `🌙 <b>23:30 Tungi Sudya — ${escapeHtml(leagueName)} (${targetRound}-tur)</b>\n\n✅ Barcha o'yinlar yakunlangan yoki tasdiqlash bosqichida!`,
      matchCards: []
    };
  }

  const lines = [
    `🌙 <b>23:30 Tungi Sudya — ${escapeHtml(leagueName)} (${targetRound}-tur)</b>`,
    `⚠️ O'ynalmagan o'yinlar soni: <b>${unplayed.length} ta</b>`,
    ``,
    `Quyida har bir o'yin uchun 1 bosishlik qaror tugmalari yuborildi:`
  ];

  const matchCards = unplayed.map((m, idx) => {
    const hClub = m.home_club || m.home_name || 'Mezbon';
    const aClub = m.away_club || m.away_name || 'Mehmon';
    const hHandle = m.home_username ? `@${escapeHtml(m.home_username)}` : escapeHtml(m.home_name || 'Mezbon');
    const aHandle = m.away_username ? `@${escapeHtml(m.away_username)}` : escapeHtml(m.away_name || 'Mehmon');

    let activityHint = "Hech kim vaqt taklif qilmagan";
    if (m.agreed_time) {
      activityHint = `Kelishilgan vaqt: ${escapeHtml(m.agreed_time)} (o'ynalmagan)`;
    } else if (m.proposed_time && m.proposed_by_participant_id) {
      const propClub = Number(m.proposed_by_participant_id) === Number(m.home_participant_id) ? hClub : aClub;
      activityHint = `${escapeHtml(propClub)} vaqt taklif qilgan (${escapeHtml(m.proposed_time)})`;
    }

    lines.push(`${idx + 1}. <b>${escapeHtml(hClub)}</b> vs <b>${escapeHtml(aClub)}</b> — ${activityHint}`);

    const cardHtml =
      `⚖️ <b>Tungi Sudya | ${escapeHtml(leagueCode)} Liga • ${targetRound}-tur</b>\n\n` +
      `🏠 <b>${escapeHtml(hClub)}</b> (${hHandle}) — Ishonch: <b>${m.home_trust}</b>${m.home_streak > 0 ? ` · Ketma-ket qoldirish: ${m.home_streak}` : ''}\n` +
      `✈️ <b>${escapeHtml(aClub)}</b> (${aHandle}) — Ishonch: <b>${m.away_trust}</b>${m.away_streak > 0 ? ` · Ketma-ket qoldirish: ${m.away_streak}` : ''}\n` +
      `🕒 <i>${activityHint}</i>\n\n` +
      `Qarorni 1 bosishda tanlang:`;

    const replyMarkup = {
      inline_keyboard: [
        [
          { text: `✅ ${formatShortClubLabel(hClub, 'Mezbon')} 3:0`, callback_data: `nr_res:${m.id}:home` },
          { text: `✅ ${formatShortClubLabel(aClub, 'Mehmon')} 3:0`, callback_data: `nr_res:${m.id}:away` }
        ],
        [
          { text: '❌ 0:0', callback_data: `nr_res:${m.id}:zero` }
        ]
      ]
    };

    return {
      matchId: m.id,
      round: m.round,
      homeParticipantId: m.home_participant_id,
      awayParticipantId: m.away_participant_id,
      homeClub: hClub,
      awayClub: aClub,
      homeTrust: m.home_trust,
      awayTrust: m.away_trust,
      cardHtml,
      replyMarkup
    };
  });

  return {
    leagueId: lid,
    leagueCode,
    leagueName,
    roundNumber: targetRound,
    unplayedCount: unplayed.length,
    summaryHtml: lines.join('\n'),
    matchCards
  };
}

// ============================================================================
// 5C. INACTIVE ("UYQUCHI") DETECTOR + 1-CLICK WAITLIST SWAP SUGGESTION
// ============================================================================

/**
 * Find active players with missed_rounds_streak >= 2 in `leagueId`, prepare final warning DM
 * and 1-click admin swap suggestion using the top active waitlist / waiting_room player.
 */
function checkInactivePlayersAndSuggestSwap(leagueId, options = {}) {
  const database = options.dbRef || db;
  const lid = parseInt(leagueId, 10);
  const league = database.prepare('SELECT * FROM leagues WHERE id = ?').get(lid);
  if (!league) {
    return { leagueId: lid, inactivePlayers: [], suggestedWaitlistPlayer: null, alerts: [] };
  }

  const leagueCode = String(league.code || 'A').toUpperCase();
  const leagueName = league.name || `${leagueCode} Liga`;

  const inactivePlayers = database.prepare(`
    SELECT id, league_id, telegram_id, username, first_name, player_name, club_id, club_name,
           COALESCE(trust_score, 100) as trust_score,
           COALESCE(missed_rounds_streak, 0) as missed_rounds_streak,
           COALESCE(tech_losses, 0) as tech_losses
    FROM participants
    WHERE league_id = ? AND status = 'active' AND COALESCE(missed_rounds_streak, 0) >= 2
    ORDER BY missed_rounds_streak DESC, trust_score ASC, id ASC
  `).all(lid);

  // Pick top active waiting candidate: prefer league waitlist participant, then global waiting_room
  let suggestedCandidate = null;
  const leagueWaitlist = database.prepare(`
    SELECT id, telegram_id, username, first_name, player_name, club_name
    FROM participants
    WHERE league_id = ? AND status = 'waitlist'
    ORDER BY waitlist_order ASC, id ASC
    LIMIT 1
  `).get(lid);

  if (leagueWaitlist) {
    suggestedCandidate = {
      source: 'p',
      id: leagueWaitlist.id,
      telegramId: leagueWaitlist.telegram_id,
      username: leagueWaitlist.username || null,
      name: leagueWaitlist.first_name || leagueWaitlist.player_name || 'Waitlist',
      favoriteClub: leagueWaitlist.club_name || ''
    };
  } else {
    try {
      const wr = database.prepare(`
        SELECT id, telegram_id, username, first_name, favorite_club
        FROM waiting_room
        WHERE status = 'waiting'
        ORDER BY created_at ASC, id ASC
        LIMIT 1
      `).get();
      if (wr) {
        suggestedCandidate = {
          source: 'wr',
          id: wr.id,
          telegramId: wr.telegram_id,
          username: wr.username || null,
          name: wr.first_name || (wr.username ? `@${wr.username}` : `ID_${wr.telegram_id}`),
          favoriteClub: wr.favorite_club || ''
        };
      }
    } catch (e) {}
  }

  const alerts = inactivePlayers.map((p) => {
    const clubLabel = p.club_name || p.player_name;
    const handle = p.username ? `@${escapeHtml(p.username)}` : escapeHtml(p.player_name || `ID_${p.telegram_id}`);
    const playerLang = options.dbRef ? 'uz' : getUserLang(database, p.telegram_id);

    const playerWarningHtml = playerLang === 'pt'
      ? `⚠️ <b>Último aviso (${escapeHtml(leagueName)}):</b>\n\nVocê deixou de jogar <b>${p.missed_rounds_streak} rodadas seguidas</b> (${escapeHtml(clubLabel)}). Se não jogar a próxima rodada, sua vaga poderá ser transferida para um jogador da lista de espera!`
      : (playerLang === 'en'
        ? `⚠️ <b>Final Warning (${escapeHtml(leagueName)}):</b>\n\nYou have missed <b>${p.missed_rounds_streak} rounds in a row</b> (${escapeHtml(clubLabel)}). If you miss again, your spot may be replaced by an active waitlist player!`
        : `⚠️ <b>So'nggi ogohlantirish (${escapeHtml(leagueName)}):</b>\n\nSiz ketma-ket <b>${p.missed_rounds_streak} ta turda</b> o'yin o'tkazmadingiz (<b>${escapeHtml(clubLabel)}</b>). Agar keyingi turda ham o'ynamasangiz, o'rningiz kutish ro'yxatidagi faol o'yinchiga berilishi mumkin!`);

    const candHandle = suggestedCandidate
      ? (suggestedCandidate.username ? `@${escapeHtml(suggestedCandidate.username)}` : escapeHtml(suggestedCandidate.name))
      : null;

    const adminAlertHtml = suggestedCandidate
      ? `🚨 <b>Uyquchi aniqlandi — Waitlistdagi eng faol o'yinchi bilan almashtirish</b>\n\n` +
        `🏆 Liga: <b>${escapeHtml(leagueName)}</b>\n` +
        `😴 Faol emas: <b>${escapeHtml(clubLabel)}</b> (${handle}) — ketma-ket <b>${p.missed_rounds_streak} tur</b> o'ynamagan, Ishonch: <b>${p.trust_score}</b>\n` +
        `⚡ Taklif etilayotgan nomzod: <b>${escapeHtml(suggestedCandidate.name)}</b> (${candHandle})${suggestedCandidate.favoriteClub ? ` · ${escapeHtml(suggestedCandidate.favoriteClub)}` : ''}`
      : `🚨 <b>Uyquchi aniqlandi (${escapeHtml(leagueName)})</b>\n\n` +
        `😴 Faol emas: <b>${escapeHtml(clubLabel)}</b> (${handle}) — ketma-ket <b>${p.missed_rounds_streak} tur</b> o'ynamagan, Ishonch: <b>${p.trust_score}</b>\n` +
        `ℹ️ Hozircha waitlist bo'sh — slotni bo'shatib qo'yishingiz mumkin.`;

    const keyboardRows = [];
    if (suggestedCandidate) {
      keyboardRows.push([{
        text: `🔄 ${formatShortClubLabel(suggestedCandidate.name, 'Waitlist')} bilan almashtirish`,
        callback_data: `nr_swap:${lid}:${p.id}:${suggestedCandidate.source}:${suggestedCandidate.id}`
      }]);
    }
    keyboardRows.push([{
      text: `🔓 ${formatShortClubLabel(clubLabel, 'Slot')} o'rnini bo'shatish`,
      callback_data: `nr_vacate:${lid}:${p.id}`
    }]);

    return {
      participantId: p.id,
      telegramId: p.telegram_id,
      clubName: clubLabel,
      missedRoundsStreak: p.missed_rounds_streak,
      trustScore: p.trust_score,
      playerWarningHtml,
      adminAlertHtml,
      adminReplyMarkup: { inline_keyboard: keyboardRows }
    };
  });

  return {
    leagueId: lid,
    leagueCode,
    leagueName,
    inactivePlayers,
    suggestedWaitlistPlayer: suggestedCandidate,
    alerts
  };
}

/**
 * 23:30 Asia/Tashkent automated scheduler job:
 * - Runs strictly once per league + round + day at 23:30+ Tashkent time
 * - Increments missed_rounds_streak for players who left their current-round match unplayed
 * - Sends Night Referee report + 1-click resolution buttons to live admins
 * - Warns inactive players (streak >= 2) and sends 1-click waitlist swap suggestions to admins
 */
async function runNightlyRefereeAndInactiveChecks(nowDate = new Date(), options = {}) {
  try {
    const shifted = new Date(nowDate.getTime() + 5 * 60 * 60 * 1000);
    const hour = shifted.getUTCHours();
    const minute = shifted.getUTCMinutes();
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    const dateKey = `${y}-${m}-${d}`;

    if (!options.force && !(hour === 23 && minute >= 30)) {
      return { ran: false, reason: 'outside_2330_window', hour, minute };
    }

    const database = options.dbRef || db;
    const { sendTelegramNotification } = require('./botNotifier');
    const activeLeagues = database.prepare(`
      SELECT * FROM leagues
      WHERE status = 'active' AND COALESCE(round_completed, 0) = 0
    `).all();

    let leaguesProcessed = 0;
    let totalCardsSent = 0;
    let totalInactiveAlerts = 0;

    for (const league of activeLeagues) {
      const curRound = Number(league.current_round) || 1;
      const logType = `night_referee_2330_${dateKey}`;
      const alreadyRan = database.prepare(`
        SELECT id FROM reminder_logs
        WHERE league_id = ? AND round = ? AND match_id = 0 AND reminder_type = ?
        LIMIT 1
      `).get(league.id, curRound, logType);
      if (alreadyRan && !options.force) continue;

      const report = buildNightRefereeReport(league.id, curRound, { dbRef: database });

      // Increment missed_rounds_streak once for active players whose current-round match is still scheduled
      const touchedPids = new Set();
      for (const card of report.matchCards) {
        touchedPids.add(card.homeParticipantId);
        touchedPids.add(card.awayParticipantId);
      }
      if (touchedPids.size > 0) {
        const incStmt = database.prepare('UPDATE participants SET missed_rounds_streak = COALESCE(missed_rounds_streak, 0) + 1 WHERE id = ?');
        const tx = database.transaction((pids) => {
          for (const pid of pids) incStmt.run(pid);
        });
        tx(Array.from(touchedPids));
      }

      // Send 23:30 Night Referee summary & 1-click match cards to all admins
      if (report.unplayedCount > 0) {
        for (const adminId of (config.adminId || [])) {
          if (!/^\d+$/.test(String(adminId))) continue;
          await sendTelegramNotification(String(adminId), report.summaryHtml, {
            inline_keyboard: [[createAppButton('⚙️ Admin Panel', `${config.miniAppUrl}?tab=admin`)]]
          }).catch(() => {});
          for (const card of report.matchCards) {
            await sendTelegramNotification(String(adminId), card.cardHtml, card.replyMarkup).catch(() => {});
            totalCardsSent++;
          }
        }
      }

      // Check inactive players (missed_rounds_streak >= 2) & suggest 1-click swap
      const swapReport = checkInactivePlayersAndSuggestSwap(league.id, { dbRef: database });
      for (const alert of swapReport.alerts) {
        if (/^\d+$/.test(String(alert.telegramId || ''))) {
          await sendTelegramNotification(String(alert.telegramId), alert.playerWarningHtml, {
            inline_keyboard: [[createAppButton('📱 Turnirni ochish', `${config.miniAppUrl}?view=matches`)]]
          }).catch(() => {});
        }
        for (const adminId of (config.adminId || [])) {
          if (!/^\d+$/.test(String(adminId))) continue;
          await sendTelegramNotification(String(adminId), alert.adminAlertHtml, alert.adminReplyMarkup).catch(() => {});
        }
        totalInactiveAlerts++;
      }

      try {
        database.prepare(`
          INSERT OR IGNORE INTO reminder_logs (league_id, round, match_id, telegram_id, reminder_type)
          VALUES (?, ?, 0, 'system', ?)
        `).run(league.id, curRound, logType);
      } catch (e) {}

      leaguesProcessed++;
    }

    if (leaguesProcessed > 0 && !options.skipSync && !options.dbRef) {
      scheduleNeonSync('night_referee_2330');
    }

    return {
      ran: true,
      dateKey,
      leaguesProcessed,
      totalCardsSent,
      totalInactiveAlerts
    };
  } catch (err) {
    console.warn('⚠️ [NightReferee] 23:30 check warning:', err.message);
    return { ran: false, error: err.message };
  }
}

/**
 * Detect if a message specifically asks for ChL (`UCL`) or Challenge (`CHALLENGE`) playoff analysis.
 */
function detectPlayoffAnalysisIntent(text = '') {
  const s = String(text || '').toLowerCase();
  if (!s) return false;
  const mentionsPlayoff = /\b(chl(?:ni|da|ga|ning)?|chempionlar\s*liga(?:si|sini|da)?|ucl|chellenj(?:\s*liga)?(?:ni|da|ga|ning)?|challenge|pley-?off(?:ni|da|ga|ning)?|1\/8|1\/4|1\/2|chorak\s*final|yarim\s*final|nimchorak|setka(?:ni|si)?)\b/i.test(s);
  const asksAnalysis = /\b(analiz|tahlil|taxmin|favorit|kim\s*yutadi|kim\s*chiqadi|qaysi\s*jamoa|juftlik|o['’`]?yinlar|holat|statistika|prognoz|imkoniyat|ehtimol|predict|analysis|analyze|an[aá]lise|analisar)\b/i.test(s);
  return mentionsPlayoff && asksAnalysis;
}

/**
 * Compute full league standings + form + DNA lookup map indexed by participant_id
 * (including completed leagues such as B Liga, so every playoff team has real stats).
 */
function buildParticipantStatsLookup(database, participantIds = []) {
  const uniqueIds = Array.from(new Set(participantIds.map(Number).filter(n => Number.isFinite(n) && n > 0)));
  const statsByPid = new Map();
  if (uniqueIds.length === 0) return statsByPid;

  const placeholders = uniqueIds.map(() => '?').join(',');
  const partRows = database.prepare(`
    SELECT p.id, p.league_id, l.code as league_code, l.name as league_name, l.status as league_status
    FROM participants p
    JOIN leagues l ON p.league_id = l.id
    WHERE p.id IN (${placeholders})
  `).all(...uniqueIds);

  const leagueIds = Array.from(new Set(partRows.map(r => Number(r.league_id)).filter(n => Number.isFinite(n) && n > 0)));
  for (const lid of leagueIds) {
    try {
      const league = database.prepare('SELECT id, code, name, status FROM leagues WHERE id = ?').get(lid);
      const parts = database.prepare("SELECT * FROM participants WHERE league_id = ? AND status IN ('active','withdrawn','vacant','archived')").all(lid);
      const finishedMatches = database.prepare("SELECT * FROM matches WHERE league_id = ? AND status = 'finished'").all(lid);
      const standings = calculateStandings(parts, finishedMatches);
      const totalTeams = Math.max(1, standings.length);

      for (const row of standings) {
        const pid = Number(row.participant_id || row.id);
        const played = Math.max(0, Number(row.played) || 0);
        const gf = Math.max(0, Number(row.goals_for) || 0);
        const ga = Math.max(0, Number(row.goals_against) || 0);
        const avgGF = played > 0 ? Number((gf / played).toFixed(2)) : 1.5;
        const avgGA = played > 0 ? Number((ga / played).toFixed(2)) : 1.5;
        const winRate = played > 0 ? Math.round(((Number(row.won) || 0) / played) * 100) : 50;
        const recent = computeRecentForm(pid, finishedMatches);
        const dna = computePlayerDna({
          played,
          avgGF,
          avgGA,
          winRate,
          drawn: Number(row.drawn) || 0,
          rank: Number(row.rank) || totalTeams,
          formScore: recent.formScore
        }, totalTeams);

        statsByPid.set(pid, {
          participantId: pid,
          leagueId: lid,
          leagueCode: String(league?.code || 'A').toUpperCase(),
          leagueName: league?.name || `${String(league?.code || 'A').toUpperCase()} Liga`,
          leagueStatus: league?.status || 'active',
          clubName: row.club_name || row.player_name || 'Jamoa',
          playerName: row.player_name || '',
          username: row.username ? String(row.username).replace(/^@+/, '') : '',
          rank: Number(row.rank) || 0,
          totalTeams,
          points: Number(row.points) || 0,
          played,
          won: Number(row.won) || 0,
          drawn: Number(row.drawn) || 0,
          lost: Number(row.lost) || 0,
          gf,
          ga,
          gd: Number(row.goal_diff) || (gf - ga),
          avgGF,
          avgGA,
          winRate,
          form: recent.form,
          formStr: recent.formStr,
          formScore: recent.formScore,
          dna
        });
      }
    } catch (e) {}
  }

  return statsByPid;
}

/**
 * Poisson + form-weighted projection for a cross-league playoff tie (UCL / CHALLENGE).
 */
function projectPlayoffTie(homeStats, awayStats) {
  const hAvgGF = homeStats ? homeStats.avgGF : 1.6;
  const hAvgGA = homeStats ? homeStats.avgGA : 1.4;
  const aAvgGF = awayStats ? awayStats.avgGF : 1.6;
  const aAvgGA = awayStats ? awayStats.avgGA : 1.4;
  const hForm = homeStats ? homeStats.formScore : 0.5;
  const aForm = awayStats ? awayStats.formScore : 0.5;
  const hRank = homeStats && homeStats.rank > 0 ? homeStats.rank : 4;
  const aRank = awayStats && awayStats.rank > 0 ? awayStats.rank : 4;

  const rankDelta = clamp((aRank - hRank) * 0.05, -0.35, 0.35);
  const lambdaH = clamp((hAvgGF * 0.56 + aAvgGA * 0.44) * (0.86 + hForm * 0.28) + rankDelta, 0.45, 5.2);
  const lambdaA = clamp((aAvgGF * 0.56 + hAvgGA * 0.44) * (0.86 + aForm * 0.28) - rankDelta, 0.45, 5.2);

  let pHome = 0;
  let pDraw = 0;
  let pAway = 0;
  let bestScore = { home: 2, away: 1, prob: -1 };

  for (let hg = 0; hg <= 7; hg++) {
    const ph = poissonPmf(hg, lambdaH);
    for (let ag = 0; ag <= 7; ag++) {
      const p = ph * poissonPmf(ag, lambdaA);
      if (hg > ag) pHome += p;
      else if (hg < ag) pAway += p;
      else pDraw += p;
      if (p > bestScore.prob) {
        bestScore = { home: hg, away: ag, prob: p };
      }
    }
  }

  const [homeWinPct, drawPct, awayWinPct] = apportionTo100([pHome, pDraw, pAway]);
  // Knockout tie-breaker: if draw is most probable, nudge winner by higher Poisson lambda (15 min + extra/pen)
  let predH = bestScore.home;
  let predA = bestScore.away;
  if (predH === predA && Math.abs(homeWinPct - awayWinPct) >= 8) {
    if (homeWinPct > awayWinPct) predH += 1;
    else predA += 1;
  }

  const homeName = homeStats?.clubName || 'Mezbon';
  const awayName = awayStats?.clubName || 'Mehmon';
  let favorite = 'Teng imkoniyat (50/50)';
  if (homeWinPct >= awayWinPct + 6) favorite = homeName;
  else if (awayWinPct >= homeWinPct + 6) favorite = awayName;

  return {
    homeWinPct,
    drawPct,
    awayWinPct,
    predictedScore: { home: predH, away: predA, formatted: `${predH}:${predA}` },
    favorite
  };
}

/**
 * Shared Playoff Analysis Context Helper (`getPlayoffAnalysisContext`)
 * Used by BOTH `supportAiService.js` and `adminBossAiService.js` / `adminAiService.js`.
 *
 * Reads `playoff_brackets` (`UCL` & `CHALLENGE`), all stages (`R16`, `QF`, `SF`, `FINAL`),
 * attaches real league standings/form/GF/GA/DNA for every real participant, and computes
 * Poisson win probabilities & predicted scores for every live pairing.
 */
function getPlayoffAnalysisContext(options = {}) {
  const database = options.dbRef || db;
  const STAGE_ORDER = ['R16', 'QF', 'SF', 'FINAL'];
  const STAGE_LABELS = {
    R16: '1/8 Final',
    QF: '1/4 Final (Chorak Final)',
    SF: '1/2 Final (Yarim Final)',
    FINAL: 'FINAL'
  };
  const TYPE_LABELS = {
    UCL: 'Chempionlar Ligasi (ChL / UCL)',
    CHALLENGE: 'Chellenj Liga (CHALLENGE)'
  };

  let rows = [];
  try {
    rows = database.prepare("SELECT * FROM playoff_brackets WHERE UPPER(type) IN ('UCL', 'CHALLENGE') ORDER BY CASE WHEN UPPER(type) = 'UCL' THEN 0 ELSE 1 END").all();
  } catch (e) {
    rows = [];
  }

  // First pass: collect all participant IDs across both brackets
  const parsedRows = [];
  const allPids = [];
  for (const row of rows) {
    const type = String(row.type || '').toUpperCase();
    let bracketData = null;
    let champion = null;
    try { bracketData = JSON.parse(row.bracket_json || '{}'); } catch (e) { bracketData = {}; }
    try { champion = row.champion_json ? JSON.parse(row.champion_json) : null; } catch (e) { champion = null; }
    const matchesObj = bracketData?.matches && typeof bracketData.matches === 'object' ? bracketData.matches : {};
    for (const m of Object.values(matchesObj)) {
      if (m?.home && !m.home.is_tbd && m.home.participant_id) allPids.push(Number(m.home.participant_id));
      if (m?.away && !m.away.is_tbd && m.away.participant_id) allPids.push(Number(m.away.participant_id));
    }
    parsedRows.push({ row, type, bracketData, champion, matchesObj });
  }

  const statsLookup = buildParticipantStatsLookup(database, allPids);
  const brackets = {};
  const contextLines = [];

  for (const item of parsedRows) {
    const { row, type, champion, matchesObj } = item;
    const stages = { R16: [], QF: [], SF: [], FINAL: [] };
    let totalPairings = 0;

    for (const m of Object.values(matchesObj)) {
      if (!m || !m.stage || !stages[m.stage]) continue;
      // Include matches that have at least one team/TBD slot or are finished/ready/waiting
      if (!m.home && !m.away && m.status !== 'finished') continue;

      const enrichSlot = (slot) => {
        if (!slot) return null;
        if (slot.is_tbd) {
          return {
            isTbd: true,
            clubName: slot.club_name || `${slot.league_code || '?'} Liga ${slot.seed_rank || '?'}-o'rin`,
            playerName: 'Kutilmoqda',
            leagueCode: slot.league_code || '',
            stats: null
          };
        }
        const pid = Number(slot.participant_id);
        const st = Number.isFinite(pid) ? (statsLookup.get(pid) || null) : null;
        return {
          isTbd: false,
          participantId: pid || null,
          clubName: slot.club_name || st?.clubName || slot.player_name || 'Jamoa',
          playerName: slot.player_name || st?.playerName || '',
          username: slot.username || st?.username || '',
          leagueCode: slot.league_code || st?.leagueCode || '',
          seedRank: slot.seed_rank || st?.rank || null,
          stats: st
        };
      };

      const home = enrichSlot(m.home);
      const away = enrichSlot(m.away);
      const bothReal = Boolean(home && away && !home.isTbd && !away.isTbd);
      const projection = bothReal
        ? projectPlayoffTie(
            home.stats || { clubName: home.clubName, avgGF: 1.6, avgGA: 1.4, formScore: 0.5, rank: home.seedRank || 4 },
            away.stats || { clubName: away.clubName, avgGF: 1.6, avgGA: 1.4, formScore: 0.5, rank: away.seedRank || 4 }
          )
        : null;

      stages[m.stage].push({
        id: m.id,
        stage: m.stage,
        stageLabel: STAGE_LABELS[m.stage] || m.stage,
        label: m.label || m.id,
        status: m.status || 'pending',
        submissionStatus: m.submission_status || 'none',
        homeScore: m.home_score !== undefined ? m.home_score : null,
        awayScore: m.away_score !== undefined ? m.away_score : null,
        penaltyWinner: m.penalty_winner || null,
        winnerSide: m.winner_side || null,
        winnerName: m.winner?.club_name || m.winner?.player_name || null,
        home,
        away,
        projection
      });
      totalPairings++;
    }

    brackets[type] = {
      type,
      label: TYPE_LABELS[type] || type,
      season: row.season || '1-Mavsum (2026)',
      status: row.status || 'active',
      champion: champion ? {
        clubName: champion.club_name || champion.player_name || '',
        playerName: champion.player_name || '',
        username: champion.username || '',
        leagueCode: champion.league_code || ''
      } : null,
      stages,
      totalPairings
    };

    contextLines.push(
      `=== ${TYPE_LABELS[type] || type} | Mavsum: ${brackets[type].season} | Holat: ${brackets[type].status.toUpperCase()}${brackets[type].champion ? ` | Chempion: ${brackets[type].champion.clubName}` : ''} ===`
    );

    const fmtTeamShort = (tm) => {
      if (!tm) return 'Bo\'sh slot';
      if (tm.isTbd) return `${tm.clubName} (TBD)`;
      const u = tm.username ? `@${tm.username}` : tm.playerName;
      if (tm.stats) {
        const s = tm.stats;
        const gdStr = s.gd >= 0 ? `+${s.gd}` : `${s.gd}`;
        return `${tm.clubName} (${u}, ${s.leagueName} #${s.rank}, ${s.points} ochko, ${s.won}G'-${s.drawn}D-${s.lost}M, gollar ${s.gf}:${s.ga} [${gdStr}], forma: ${s.formStr}, DNK: ${s.dna.label})`;
      }
      return `${tm.clubName} (${u}, ${tm.leagueCode || '?'} Liga)`;
    };

    for (const stKey of STAGE_ORDER) {
      const list = stages[stKey];
      if (!list || list.length === 0) continue;
      contextLines.push(`  [${STAGE_LABELS[stKey]}]:`);
      for (const tie of list) {
        const scorePart = tie.status === 'finished'
          ? `YAKUNLANDI: ${tie.homeScore}:${tie.awayScore}${tie.penaltyWinner ? ` (pen: ${tie.penaltyWinner})` : ''} -> G'olib: ${tie.winnerName || '?'}`
          : (tie.submissionStatus === 'awaiting_confirmation'
            ? `TASDIQ KUTILMOQDA`
            : (tie.submissionStatus === 'disputed' ? `BAHSLI (disputed)` : `HOLAT: ${tie.status}`));

        let projPart = '';
        if (tie.projection && tie.status !== 'finished') {
          const pr = tie.projection;
          projPart = ` | AI Poisson: ${tie.home.clubName} ${pr.homeWinPct}% / Durang ${pr.drawPct}% / ${tie.away.clubName} ${pr.awayWinPct}% | Taxminiy hisob: ${pr.predictedScore.formatted} | Favorit: ${pr.favorite}`;
        }
        contextLines.push(`    - ${tie.label}: ${fmtTeamShort(tie.home)} vs ${fmtTeamShort(tie.away)} | ${scorePart}${projPart}`);
      }
    }
  }

  const hasPlayoffs = Object.keys(brackets).length > 0;
  const contextText = hasPlayoffs
    ? [
        `PLEY-OFF SETKALARI VA REAL STATISTIKA (CHEMPIONLAR LIGASI & CHELLENJ LIGA — 15 MINUT, EXTRA/PENALTI YOQILGAN):`,
        `MUHIM: O'yinchi yoki admin ChL / Chellenj / pley-off tahlilini so'rasa, HECH QACHON "faqat liga o'yinlariga moslashtirilgan" dema! Quyidagi real liga statistikasi, forma va Poisson foizlari asosida har bir juftlikdagi favorit, kuchli/kuchsiz tomonlar va taxminiy hisobni chiqarib ber!`,
        ...contextLines
      ].join('\n')
    : `PLEY-OFF SETKALARI: Hozircha ChL (UCL) yoki Chellenj Liga (CHALLENGE) setkasi shakllantirilmagan.`;

  /**
   * Build a clean Telegram HTML summary for deterministic fallback or direct display.
   */
  function formatHtml(typeFilter = 'ALL', stageFilter = null, queryText = '') {
    const qLower = String(queryText || '').toLowerCase();
    let targetTypes = Object.keys(brackets);
    const upFilter = String(typeFilter || 'ALL').toUpperCase();
    if (upFilter === 'UCL' || upFilter === 'CHL') targetTypes = targetTypes.filter(t => t === 'UCL');
    else if (upFilter === 'CHALLENGE' || upFilter === 'CHELLENJ') targetTypes = targetTypes.filter(t => t === 'CHALLENGE');
    else if (/\b(chellenj|challenge)\b/i.test(qLower) && !/\b(chl|chempionlar|ucl)\b/i.test(qLower)) {
      targetTypes = targetTypes.filter(t => t === 'CHALLENGE');
    } else if (/\b(chl|chempionlar\s*liga|ucl)\b/i.test(qLower) && !/\b(chellenj|challenge)\b/i.test(qLower)) {
      targetTypes = targetTypes.filter(t => t === 'UCL');
    }

    if (targetTypes.length === 0) {
      return `🏆 <b>Pley-off Tahlili</b>\n\nHozircha tanlangan pley-off (ChL / Chellenj) setkasi shakllantirilmagan.`;
    }

    let wantedStage = stageFilter ? String(stageFilter).toUpperCase() : null;
    if (!wantedStage) {
      if (/\b(1\/8|nimchorak)\b/i.test(qLower)) wantedStage = 'R16';
      else if (/\b(1\/4|chorak\s*final)\b/i.test(qLower)) wantedStage = 'QF';
      else if (/\b(1\/2|yarim\s*final)\b/i.test(qLower)) wantedStage = 'SF';
      else if (/\bfinal\b/i.test(qLower) && !/1\/[248]|chorak|yarim/i.test(qLower)) wantedStage = 'FINAL';
    }

    const parts = [];
    for (const tKey of targetTypes) {
      const b = brackets[tKey];
      if (!b) continue;
      const emoji = tKey === 'UCL' ? '🏆' : '🛡️';
      parts.push(`${emoji} <b>${escapeHtml(b.label)} — Pley-off Tahlili</b>`);
      if (b.champion) {
        parts.push(`👑 Amaldagi g'olib: <b>${escapeHtml(b.champion.clubName)}</b>`);
      }

      const stageKeys = wantedStage ? [wantedStage] : STAGE_ORDER;
      let anyShown = false;
      for (const sk of stageKeys) {
        const list = b.stages[sk] || [];
        const filtered = list.filter(tie => {
          if (!tie.home && !tie.away) return false;
          if (tie.home?.isTbd && tie.away?.isTbd) return false;
          return true;
        });
        if (filtered.length === 0) continue;
        anyShown = true;
        parts.push(`\n📌 <b>${escapeHtml(STAGE_LABELS[sk])}</b>:`);
        for (const tie of filtered) {
          const hName = escapeHtml(tie.home?.clubName || 'TBD');
          const aName = escapeHtml(tie.away?.clubName || 'TBD');
          if (tie.status === 'finished') {
            parts.push(`• <b>${hName} ${tie.homeScore}:${tie.awayScore} ${aName}</b> — ✅ G'olib: <b>${escapeHtml(tie.winnerName || '')}</b>`);
          } else if (tie.projection) {
            const pr = tie.projection;
            const hMeta = tie.home.stats ? `${tie.home.stats.leagueCode}#${tie.home.stats.rank}, ${tie.home.stats.points}och, ${tie.home.stats.formStr}` : `${tie.home.leagueCode || '?'} Liga`;
            const aMeta = tie.away.stats ? `${tie.away.stats.leagueCode}#${tie.away.stats.rank}, ${tie.away.stats.points}och, ${tie.away.stats.formStr}` : `${tie.away.leagueCode || '?'} Liga`;
            parts.push(
              `• <b>${hName}</b> (${escapeHtml(hMeta)}) vs <b>${aName}</b> (${escapeHtml(aMeta)})\n` +
              `  📊 <b>${pr.homeWinPct}%</b> / ${pr.drawPct}% / <b>${pr.awayWinPct}%</b> • 🎯 Taxmin: <b>${pr.predictedScore.formatted}</b> • ⭐ Favorit: <b>${escapeHtml(pr.favorite)}</b>`
            );
          } else {
            parts.push(`• <b>${hName}</b> vs <b>${aName}</b> — ⏳ <i>Raqib kutilmoqda</i>`);
          }
        }
      }
      if (!anyShown) {
        parts.push(`<i>Hali tayyor juftliklar aniqlanmagan.</i>`);
      }
    }

    return parts.join('\n').slice(0, 3900);
  }

  return {
    hasPlayoffs,
    brackets,
    contextText,
    formatHtml
  };
}

module.exports = {
  apportionTo100,
  computeRecentForm,
  computePlayerDna,
  analyzeMatchup,
  calculateQualificationPath,
  detectAnalyticsIntent,
  detectPlayoffAnalysisIntent,
  buildAnalyticsContextForPlayer,
  getPlayoffAnalysisContext,
  updateTrustScore,
  buildNightRefereeReport,
  checkInactivePlayersAndSuggestSwap,
  runNightlyRefereeAndInactiveChecks
};
