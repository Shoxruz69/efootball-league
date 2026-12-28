const db = require('../db');
const config = require('../config');
const { resolveClub } = require('../../data/clubs');
const { calculateStandings } = require('./fixtureGenerator');
const { scheduleNeonSync } = require('./neonSync');
const { broadcast, sendToUser } = require('./websocket');
const { awardReigningTitle } = require('./titlesService');
const { grantSeasonPass, CURRENT_PASS_SEASON } = require('./seasonPassService');
const { sendTelegramNotification, getBotInstance, createAppButton, escapeHtml } = require('./botNotifier');

const R16_IDS = [
  'L_R16_1', 'L_R16_2', 'L_R16_3', 'L_R16_4',
  'R_R16_1', 'R_R16_2', 'R_R16_3', 'R_R16_4'
];

const NEXT_SLOT_MAP = {
  L_R16_1: { nextId: 'L_QF_1', side: 'home' },
  L_R16_2: { nextId: 'L_QF_1', side: 'away' },
  L_R16_3: { nextId: 'L_QF_2', side: 'home' },
  L_R16_4: { nextId: 'L_QF_2', side: 'away' },
  L_QF_1: { nextId: 'L_SF_1', side: 'home' },
  L_QF_2: { nextId: 'L_SF_1', side: 'away' },
  L_SF_1: { nextId: 'FINAL_1', side: 'home' },

  R_R16_1: { nextId: 'R_QF_1', side: 'home' },
  R_R16_2: { nextId: 'R_QF_1', side: 'away' },
  R_R16_3: { nextId: 'R_QF_2', side: 'home' },
  R_R16_4: { nextId: 'R_QF_2', side: 'away' },
  R_QF_1: { nextId: 'R_SF_1', side: 'home' },
  R_QF_2: { nextId: 'R_SF_1', side: 'away' },
  R_SF_1: { nextId: 'FINAL_1', side: 'away' },

  FINAL_1: { nextId: 'CHAMPION', side: 'champion' }
};

const FEEDERS_MAP = {
  L_QF_1: ['L_R16_1', 'L_R16_2'],
  L_QF_2: ['L_R16_3', 'L_R16_4'],
  L_SF_1: ['L_QF_1', 'L_QF_2'],
  R_QF_1: ['R_R16_1', 'R_R16_2'],
  R_QF_2: ['R_R16_3', 'R_R16_4'],
  R_SF_1: ['R_QF_1', 'R_QF_2'],
  FINAL_1: ['L_SF_1', 'R_SF_1']
};

/**
 * Canonical 4-League UEFA Symmetric R16 Template (indices into 4 distinct leagues [L0, L1, L2, L3]
 * and 0-based tier offsets: 0=rank1/5, 1=rank2/6, 2=rank3/7, 3=rank4/8):
 *   Left Path:
 *     L_R16_1: L0[1] vs L1[4]   (default: A1 vs B4 | A5 vs B8)
 *     L_R16_2: L2[2] vs L3[3]   (default: C2 vs D3 | C6 vs D7)
 *     L_R16_3: L1[1] vs L2[4]   (default: B1 vs C4 | B5 vs C8)
 *     L_R16_4: L3[2] vs L0[3]   (default: D2 vs A3 | D6 vs A7)
 *   Right Path:
 *     R_R16_1: L2[1] vs L3[4]   (default: C1 vs D4 | C5 vs D8)
 *     R_R16_2: L0[2] vs L1[3]   (default: A2 vs B3 | A6 vs B7)
 *     R_R16_3: L3[1] vs L0[4]   (default: D1 vs A4 | D5 vs A8)
 *     R_R16_4: L1[2] vs L2[3]   (default: B2 vs C3 | B6 vs C7)
 *
 * Guarantees for ANY permutation of [L0, L1, L2, L3]:
 *   1. ZERO same-league clashes in R16 (home.league_code !== away.league_code)
 *   2. STRICT seeding: only (1 vs 4) and (2 vs 3) [or (5 vs 8) and (6 vs 7)]
 *   3. Top #1 seeds NEVER meet in QF (earliest possible clash is SF)
 *   4. Same-league teams are separated across opposite feeders so they avoid QF clashes too!
 */
const UEFA_4_LEAGUE_TEMPLATE = [
  { matchId: 'L_R16_1', homeLeagueIdx: 0, homeTier: 0, awayLeagueIdx: 1, awayTier: 3 },
  { matchId: 'L_R16_2', homeLeagueIdx: 2, homeTier: 1, awayLeagueIdx: 3, awayTier: 2 },
  { matchId: 'L_R16_3', homeLeagueIdx: 1, homeTier: 0, awayLeagueIdx: 2, awayTier: 3 },
  { matchId: 'L_R16_4', homeLeagueIdx: 3, homeTier: 1, awayLeagueIdx: 0, awayTier: 2 },
  { matchId: 'R_R16_1', homeLeagueIdx: 2, homeTier: 0, awayLeagueIdx: 3, awayTier: 3 },
  { matchId: 'R_R16_2', homeLeagueIdx: 0, homeTier: 1, awayLeagueIdx: 1, awayTier: 2 },
  { matchId: 'R_R16_3', homeLeagueIdx: 3, homeTier: 0, awayLeagueIdx: 0, awayTier: 3 },
  { matchId: 'R_R16_4', homeLeagueIdx: 1, homeTier: 1, awayLeagueIdx: 2, awayTier: 2 }
];

// 3-League cross-league derangement (6 pairs = 12 teams, 0 same-league clashes, strict 1v4 & 2v3)
const UEFA_3_LEAGUE_TEMPLATE = [
  { matchId: 'L_R16_1', homeLeagueIdx: 0, homeTier: 0, awayLeagueIdx: 1, awayTier: 3 },
  { matchId: 'L_R16_2', homeLeagueIdx: 2, homeTier: 1, awayLeagueIdx: 1, awayTier: 2 },
  { matchId: 'L_R16_3', homeLeagueIdx: 1, homeTier: 0, awayLeagueIdx: 2, awayTier: 3 },
  { matchId: 'R_R16_1', homeLeagueIdx: 2, homeTier: 0, awayLeagueIdx: 0, awayTier: 3 },
  { matchId: 'R_R16_2', homeLeagueIdx: 0, homeTier: 1, awayLeagueIdx: 2, awayTier: 2 },
  { matchId: 'R_R16_3', homeLeagueIdx: 1, homeTier: 1, awayLeagueIdx: 0, awayTier: 2 }
];

// 2-League cross-league derangement (4 pairs = 8 teams, 0 same-league clashes, strict 1v4 & 2v3)
const UEFA_2_LEAGUE_TEMPLATE = [
  { matchId: 'L_R16_1', homeLeagueIdx: 0, homeTier: 0, awayLeagueIdx: 1, awayTier: 3 },
  { matchId: 'L_R16_3', homeLeagueIdx: 0, homeTier: 1, awayLeagueIdx: 1, awayTier: 2 },
  { matchId: 'R_R16_1', homeLeagueIdx: 1, homeTier: 0, awayLeagueIdx: 0, awayTier: 3 },
  { matchId: 'R_R16_3', homeLeagueIdx: 1, homeTier: 1, awayLeagueIdx: 0, awayTier: 2 }
];

function normalizePlayoffType(raw) {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'UCL' || up === 'CHL') return 'UCL';
  if (up === 'CHALLENGE' || up === 'CHELLENJ') return 'CHALLENGE';
  return null;
}

function buildTelegramLink(username, telegramId) {
  const cleanU = username ? String(username).trim().replace(/^@+/, '') : '';
  if (cleanU) return `https://t.me/${cleanU}`;
  const cleanId = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (/^\d+$/.test(cleanId)) return `tg://user?id=${cleanId}`;
  return null;
}

function shuffleArray(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function isTbdSlot(slot) {
  return Boolean(slot && slot.is_tbd === true);
}

function isRealTeam(slot) {
  return Boolean(slot && !slot.is_tbd && (slot.participant_id !== null && slot.participant_id !== undefined));
}

function makeTbdSlot(leagueCode, seedRank) {
  const code = String(leagueCode || 'A').trim().toUpperCase();
  const rank = Number(seedRank) || 1;
  return {
    is_tbd: true,
    participant_id: null,
    club_id: null,
    club_name: `${code} Liga • ${rank}-o'rin`,
    club_short: `${code}${rank}`,
    club_logo: null,
    club_badge_color: '#64748b',
    player_name: 'Kutilmoqda...',
    username: null,
    telegram_link: null,
    league_code: code,
    seed_rank: rank
  };
}

function makeTeamSlot(standingRow, leagueCode, seedRank = null) {
  const club = resolveClub(standingRow.club_id, standingRow.club_name);
  const cleanU = standingRow.username ? String(standingRow.username).trim().replace(/^@+/, '') : null;
  const displayName = standingRow.player_name || (cleanU ? `@${cleanU}` : 'O‘yinchi');
  const code = String(leagueCode || 'A').trim().toUpperCase();
  const resolvedRank = Number.isFinite(Number(seedRank)) ? Number(seedRank) : (Number(standingRow.rank) || null);
  return {
    is_tbd: false,
    participant_id: standingRow.participant_id || standingRow.id,
    club_id: club ? club.id : (standingRow.club_id || null),
    club_name: club ? club.name : (standingRow.club_name || displayName),
    club_short: club ? club.shortName : (displayName.slice(0, 3).toUpperCase()),
    club_logo: club ? club.logo : (standingRow.club_logo || null),
    club_badge_color: club ? club.color : (standingRow.club_badge_color || '#19c9ff'),
    player_name: displayName,
    username: cleanU,
    telegram_link: buildTelegramLink(cleanU, standingRow.telegram_id),
    league_code: code,
    seed_rank: resolvedRank
  };
}

function makeEmptyMatch(id, stage, pathSide, label) {
  return {
    id,
    stage, // 'R16' | 'QF' | 'SF' | 'FINAL'
    path: pathSide, // 'left' | 'right' | 'center'
    label,
    home: null,
    away: null,
    home_score: null,
    away_score: null,
    penalty_winner: null, // 'home' | 'away' | null
    winner_side: null, // 'home' | 'away'
    winner: null,
    submitted_by: null,
    submitted_home_score: null,
    submitted_away_score: null,
    submitted_penalty_winner: null,
    screenshot_url: null,
    submission_status: 'none', // 'none' | 'awaiting_confirmation' | 'disputed' | 'confirmed'
    dispute_reason: null,
    submitted_at: null,
    notified_pair_key: null,
    status: 'pending' // 'pending' | 'waiting_qualifier' | 'ready' | 'finished' | 'bye' | 'empty'
  };
}

function normalizeMatchSubmissionFields(m) {
  if (!m || typeof m !== 'object') return m;
  return {
    ...m,
    penalty_winner: m.penalty_winner || null,
    submitted_by: m.submitted_by || null,
    submitted_home_score: m.submitted_home_score !== undefined ? m.submitted_home_score : null,
    submitted_away_score: m.submitted_away_score !== undefined ? m.submitted_away_score : null,
    submitted_penalty_winner: m.submitted_penalty_winner || null,
    screenshot_url: m.screenshot_url || null,
    submission_status: m.submission_status || (m.status === 'finished' ? 'confirmed' : 'none'),
    dispute_reason: m.dispute_reason || null,
    submitted_at: m.submitted_at || null
  };
}

function createSkeletonMatches() {
  return {
    // Left Path (Silver / Kumush)
    L_R16_1: makeEmptyMatch('L_R16_1', 'R16', 'left', '1/8 Final • Chap 1'),
    L_R16_2: makeEmptyMatch('L_R16_2', 'R16', 'left', '1/8 Final • Chap 2'),
    L_R16_3: makeEmptyMatch('L_R16_3', 'R16', 'left', '1/8 Final • Chap 3'),
    L_R16_4: makeEmptyMatch('L_R16_4', 'R16', 'left', '1/8 Final • Chap 4'),
    L_QF_1: makeEmptyMatch('L_QF_1', 'QF', 'left', 'Chorak Final • Chap 1'),
    L_QF_2: makeEmptyMatch('L_QF_2', 'QF', 'left', 'Chorak Final • Chap 2'),
    L_SF_1: makeEmptyMatch('L_SF_1', 'SF', 'left', 'Yarim Final • Chap'),

    // Right Path (Cyan / Havorang)
    R_R16_1: makeEmptyMatch('R_R16_1', 'R16', 'right', '1/8 Final • O‘ng 1'),
    R_R16_2: makeEmptyMatch('R_R16_2', 'R16', 'right', '1/8 Final • O‘ng 2'),
    R_R16_3: makeEmptyMatch('R_R16_3', 'R16', 'right', '1/8 Final • O‘ng 3'),
    R_R16_4: makeEmptyMatch('R_R16_4', 'R16', 'right', '1/8 Final • O‘ng 4'),
    R_QF_1: makeEmptyMatch('R_QF_1', 'QF', 'right', 'Chorak Final • O‘ng 1'),
    R_QF_2: makeEmptyMatch('R_QF_2', 'QF', 'right', 'Chorak Final • O‘ng 2'),
    R_SF_1: makeEmptyMatch('R_SF_1', 'SF', 'right', 'Yarim Final • O‘ng'),

    // Center Final
    FINAL_1: makeEmptyMatch('FINAL_1', 'FINAL', 'center', 'FINAL')
  };
}

/**
 * Resolve BYEs safely:
 * - NEVER auto-advances a team against an `is_tbd: true` placeholder (waiting for an unfinished league)!
 * - NEVER overwrites already `finished` matches.
 */
function autoResolveByes(matches) {
  // Pass 1: R16
  for (const id of R16_IDS) {
    const m = matches[id];
    if (!m || m.status === 'finished') continue;
    const next = NEXT_SLOT_MAP[id];
    const homeReal = isRealTeam(m.home);
    const awayReal = isRealTeam(m.away);
    const hasTbd = isTbdSlot(m.home) || isTbdSlot(m.away);

    if (homeReal && awayReal) {
      m.status = 'ready';
    } else if (hasTbd) {
      // Strictly keep waiting until unfinished league finishes — NO BYE auto-advance!
      m.status = 'waiting_qualifier';
      m.winner_side = null;
      m.winner = null;
    } else if (homeReal && !m.away) {
      m.status = 'bye';
      m.winner_side = 'home';
      m.winner = m.home;
      if (matches[next.nextId] && matches[next.nextId].status !== 'finished') {
        matches[next.nextId][next.side] = m.home;
      }
    } else if (!m.home && awayReal) {
      m.status = 'bye';
      m.winner_side = 'away';
      m.winner = m.away;
      if (matches[next.nextId] && matches[next.nextId].status !== 'finished') {
        matches[next.nextId][next.side] = m.away;
      }
    } else {
      m.status = 'empty';
    }
  }

  // Pass 2: QF BYEs (ONLY when one feeder is genuinely 'empty', NEVER when 'waiting_qualifier'!)
  for (const id of ['L_QF_1', 'L_QF_2', 'R_QF_1', 'R_QF_2']) {
    const m = matches[id];
    if (!m || m.status === 'finished') continue;
    const [f1, f2] = FEEDERS_MAP[id];
    const f1Empty = matches[f1]?.status === 'empty';
    const f2Empty = matches[f2]?.status === 'empty';
    const next = NEXT_SLOT_MAP[id];
    const homeReal = isRealTeam(m.home);
    const awayReal = isRealTeam(m.away);

    if (homeReal && awayReal) {
      m.status = 'ready';
    } else if (homeReal && f2Empty) {
      m.status = 'bye';
      m.winner_side = 'home';
      m.winner = m.home;
      if (matches[next.nextId] && matches[next.nextId].status !== 'finished') {
        matches[next.nextId][next.side] = m.home;
      }
    } else if (awayReal && f1Empty) {
      m.status = 'bye';
      m.winner_side = 'away';
      m.winner = m.away;
      if (matches[next.nextId] && matches[next.nextId].status !== 'finished') {
        matches[next.nextId][next.side] = m.away;
      }
    } else if (f1Empty && f2Empty) {
      m.status = 'empty';
    } else {
      m.status = 'pending';
    }
  }

  // Pass 3: SF BYEs
  for (const id of ['L_SF_1', 'R_SF_1']) {
    const m = matches[id];
    if (!m || m.status === 'finished') continue;
    const [f1, f2] = FEEDERS_MAP[id];
    const f1Empty = matches[f1]?.status === 'empty';
    const f2Empty = matches[f2]?.status === 'empty';
    const next = NEXT_SLOT_MAP[id];
    const homeReal = isRealTeam(m.home);
    const awayReal = isRealTeam(m.away);

    if (homeReal && awayReal) {
      m.status = 'ready';
    } else if (homeReal && f2Empty) {
      m.status = 'bye';
      m.winner_side = 'home';
      m.winner = m.home;
      if (matches[next.nextId] && matches[next.nextId].status !== 'finished') {
        matches[next.nextId][next.side] = m.home;
      }
    } else if (awayReal && f1Empty) {
      m.status = 'bye';
      m.winner_side = 'away';
      m.winner = m.away;
      if (matches[next.nextId] && matches[next.nextId].status !== 'finished') {
        matches[next.nextId][next.side] = m.away;
      }
    } else if (f1Empty && f2Empty) {
      m.status = 'empty';
    } else {
      m.status = 'pending';
    }
  }

  if (matches.FINAL_1 && matches.FINAL_1.status !== 'finished') {
    if (isRealTeam(matches.FINAL_1.home) && isRealTeam(matches.FINAL_1.away)) {
      matches.FINAL_1.status = 'ready';
    } else {
      matches.FINAL_1.status = 'pending';
    }
  }
}

/**
 * Fetch the latest league record per division code (A, B, C, D) so completed divisions
 * from the current season are always recognized alongside still-active divisions.
 */
function getCurrentSeasonDivisions(database = db) {
  const all = database.prepare('SELECT * FROM leagues ORDER BY id DESC').all();
  const byCode = new Map();
  for (const row of all) {
    const code = String(row.code || 'A').trim().toUpperCase();
    if (!byCode.has(code)) {
      byCode.set(code, row);
    }
  }
  return Array.from(byCode.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, row]) => row);
}

/**
 * Determine whether a division league has finished all of its matches.
 */
function isLeagueCompleted(league, database = db) {
  if (!league) return false;
  if (league.status === 'completed') return true;
  const stats = database.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN status NOT IN ('finished', 'cancelled') THEN 1 ELSE 0 END) as unfinished
    FROM matches
    WHERE league_id = ?
  `).get(league.id);
  const total = Number(stats?.total) || 0;
  const unfinished = Number(stats?.unfinished) || 0;
  return total > 0 && unfinished === 0;
}

/**
 * Compute ranked qualifiers (1..4 for UCL, 5..8 for CHALLENGE) for a single league.
 * Returns a Map<seedRank, teamSlot> (excluding withdrawn/vacant slots from playoff entry).
 */
function getLeagueQualifierSlots(league, minRank, maxRank, database = db) {
  const code = String(league.code || 'A').trim().toUpperCase();
  const participants = database.prepare(
    "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'archived')"
  ).all(league.id);
  const matches = database.prepare('SELECT * FROM matches WHERE league_id = ?').all(league.id);
  const standings = calculateStandings(participants, matches);

  const byId = new Map(participants.map(p => [p.id, p]));
  const eligible = standings.filter(s => {
    const pRow = byId.get(s.participant_id);
    return !pRow || (pRow.status !== 'withdrawn' && pRow.status !== 'vacant' && pRow.status !== 'removed');
  });

  const rankMap = new Map();
  eligible.forEach((row, idx) => {
    const effectiveRank = idx + 1;
    if (effectiveRank >= minRank && effectiveRank <= maxRank) {
      rankMap.set(effectiveRank, makeTeamSlot(row, code, effectiveRank));
    }
  });
  return rankMap;
}

/**
 * Build R16 matches using STRICT UEFA Seeding:
 * - Zero same-league matchups (home.league_code !== away.league_code)
 * - Strictly 1 vs 4 and 2 vs 3 (UCL) or 5 vs 8 and 6 vs 7 (CHALLENGE)
 * - Supports 4, 3, or 2 leagues (and graceful 1-league fallback)
 * - When `randomize = true`, permutes the league codes randomly while keeping all UEFA rules 100% intact!
 */
function buildSeededR16Matches(leagueCodes, slotsByLeague, minRank, { randomize = false } = {}) {
  const matches = createSkeletonMatches();
  const orderedCodes = randomize ? shuffleArray(leagueCodes) : [...leagueCodes];
  const n = orderedCodes.length;

  const getSlot = (leagueCode, tierOffset) => {
    const rank = minRank + tierOffset;
    const map = slotsByLeague.get(leagueCode);
    return map ? (map.get(rank) || null) : null;
  };

  if (n >= 4) {
    // Prefer canonical 4 divisions (first 4 codes)
    const codes4 = orderedCodes.slice(0, 4);
    for (const tpl of UEFA_4_LEAGUE_TEMPLATE) {
      const hCode = codes4[tpl.homeLeagueIdx];
      const aCode = codes4[tpl.awayLeagueIdx];
      matches[tpl.matchId].home = getSlot(hCode, tpl.homeTier);
      matches[tpl.matchId].away = getSlot(aCode, tpl.awayTier);
    }
  } else if (n === 3) {
    for (const tpl of UEFA_3_LEAGUE_TEMPLATE) {
      const hCode = orderedCodes[tpl.homeLeagueIdx];
      const aCode = orderedCodes[tpl.awayLeagueIdx];
      matches[tpl.matchId].home = getSlot(hCode, tpl.homeTier);
      matches[tpl.matchId].away = getSlot(aCode, tpl.awayTier);
    }
  } else if (n === 2) {
    for (const tpl of UEFA_2_LEAGUE_TEMPLATE) {
      const hCode = orderedCodes[tpl.homeLeagueIdx];
      const aCode = orderedCodes[tpl.awayLeagueIdx];
      matches[tpl.matchId].home = getSlot(hCode, tpl.homeTier);
      matches[tpl.matchId].away = getSlot(aCode, tpl.awayTier);
    }
  } else if (n === 1) {
    // Single-league fallback: still preserves 1 vs 4 and 2 vs 3
    const c = orderedCodes[0];
    matches.L_R16_1.home = getSlot(c, 0);
    matches.L_R16_1.away = getSlot(c, 3);
    matches.R_R16_1.home = getSlot(c, 1);
    matches.R_R16_1.away = getSlot(c, 2);
  }

  autoResolveByes(matches);
  return matches;
}

function countRealTeamsInR16(matches) {
  let count = 0;
  for (const id of R16_IDS) {
    const m = matches[id];
    if (!m) continue;
    if (isRealTeam(m.home)) count++;
    if (isRealTeam(m.away)) count++;
  }
  return count;
}

function countTbdSlotsInR16(matches) {
  let count = 0;
  for (const id of R16_IDS) {
    const m = matches[id];
    if (!m) continue;
    if (isTbdSlot(m.home)) count++;
    if (isTbdSlot(m.away)) count++;
  }
  return count;
}

function formatBracketResponse(row, type) {
  if (!row) {
    const empty = createSkeletonMatches();
    return {
      success: true,
      type,
      title: type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi',
      exists: false,
      season: '1-Mavsum (2026)',
      status: 'not_started',
      R16: [empty.L_R16_1, empty.L_R16_2, empty.L_R16_3, empty.L_R16_4, empty.R_R16_1, empty.R_R16_2, empty.R_R16_3, empty.R_R16_4],
      QF: [empty.L_QF_1, empty.L_QF_2, empty.R_QF_1, empty.R_QF_2],
      SF: [empty.L_SF_1, empty.R_SF_1],
      FINAL: empty.FINAL_1,
      champion: null,
      matchesById: empty
    };
  }

  let parsed = {};
  let champ = null;
  try { parsed = JSON.parse(row.bracket_json || '{}'); } catch (e) {}
  try { champ = row.champion_json ? JSON.parse(row.champion_json) : null; } catch (e) {}

  const rawMap = parsed.matches || createSkeletonMatches();
  const m = {};
  for (const [k, v] of Object.entries(rawMap)) {
    m[k] = normalizeMatchSubmissionFields(v);
  }
  return {
    success: true,
    type,
    title: type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi',
    exists: true,
    season: row.season || '1-Mavsum (2026)',
    status: row.status || 'active',
    updated_at: row.updated_at || null,
    R16: [m.L_R16_1, m.L_R16_2, m.L_R16_3, m.L_R16_4, m.R_R16_1, m.R_R16_2, m.R_R16_3, m.R_R16_4],
    QF: [m.L_QF_1, m.L_QF_2, m.R_QF_1, m.R_QF_2],
    SF: [m.L_SF_1, m.R_SF_1],
    FINAL: m.FINAL_1,
    champion: champ,
    matchesById: m
  };
}

function getPlayoffBracket(rawType, { dbRef = null } = {}) {
  const database = dbRef || db;
  const type = normalizePlayoffType(rawType);
  if (!type) return null;
  const row = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return formatBracketResponse(row, type);
}

/**
 * Generate a UEFA-seeded Playoff Bracket (UCL: 1 vs 4, 2 vs 3 | CHALLENGE: 5 vs 8, 6 vs 7).
 * Guarantees home.league_code !== away.league_code for every R16 tie across >= 2 leagues.
 *
 * @param {string} rawType - 'UCL' | 'CHALLENGE'
 * @param {object} [options] - { randomize?: boolean, dbRef?: Database, skipSideEffects?: boolean }
 */
function generatePlayoffBracket(rawType, options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const randomize = Boolean(options.randomize);
  const type = normalizePlayoffType(rawType);
  if (!type) {
    throw Object.assign(new Error("Pley-off turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak."), { statusCode: 400 });
  }

  const divisions = getCurrentSeasonDivisions(database);
  const minRank = type === 'CHALLENGE' ? 5 : 1;
  const maxRank = type === 'CHALLENGE' ? 8 : 4;

  const slotsByLeague = new Map();
  const activeLeagueCodes = [];
  let totalQualifiers = 0;

  for (const div of divisions) {
    const code = String(div.code || 'A').trim().toUpperCase();
    const rankMap = getLeagueQualifierSlots(div, minRank, maxRank, database);
    if (rankMap.size > 0) {
      slotsByLeague.set(code, rankMap);
      activeLeagueCodes.push(code);
      totalQualifiers += rankMap.size;
    }
  }

  if (totalQualifiers < 2) {
    const needed = type === 'CHALLENGE' ? '5–8-o‘rinlarda kamida 2 ta jamoa' : 'Top 1–4 o‘rinlarda kamida 2 ta jamoa';
    throw Object.assign(new Error(`Setka tuzish uchun ligalarda ${needed} bo‘lishi kerak (hozir: ${totalQualifiers}).`), { statusCode: 400 });
  }

  const matches = buildSeededR16Matches(activeLeagueCodes, slotsByLeague, minRank, { randomize });
  const teamsCount = countRealTeamsInR16(matches);
  const seasonName = divisions[0]?.season || '1-Mavsum (2026)';
  const payloadJson = JSON.stringify({
    matches,
    teamsCount,
    seeding: 'uefa_strict',
    randomized: randomize,
    leagueCodes: activeLeagueCodes
  });

  database.prepare(`
    INSERT INTO playoff_brackets (type, season, status, bracket_json, champion_json, created_at, updated_at)
    VALUES (?, ?, 'active', ?, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(type) DO UPDATE SET
      season = excluded.season,
      status = 'active',
      bracket_json = excluded.bracket_json,
      champion_json = NULL,
      updated_at = CURRENT_TIMESTAMP
  `).run(type, seasonName, payloadJson);

  if (!skipSideEffects) {
    scheduleNeonSync('playoff_brackets_generate');
  }

  const row = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return {
    bracket: formatBracketResponse(row, type),
    teamsCount
  };
}

/**
 * Progressive Auto-Sync:
 * Whenever ANY division league completes (e.g. B Liga finishes while A/C/D are still ongoing),
 * immediately places that completed league's Top 1–4 into UCL and 5–8 into CHALLENGE using
 * the strict UEFA seeded bracket, filling unfinished leagues with `is_tbd: true` placeholders
 * (and NEVER resolving TBD slots as BYEs!).
 * Preserves any already-finished playoff matches.
 * Does NOT send draw SMS notifications (admin still confirms/sends SMS explicitly).
 */
function syncCompletedLeaguesToBrackets(options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const divisions = getCurrentSeasonDivisions(database);
  if (!divisions.length) {
    return { synced: false, completedLeagues: [], updatedTypes: [] };
  }

  const completedMap = new Map();
  const completedLeagues = [];
  const allCodes = [];

  for (const div of divisions) {
    const code = String(div.code || 'A').trim().toUpperCase();
    allCodes.push(code);
    const done = isLeagueCompleted(div, database);
    completedMap.set(code, { league: div, completed: done });
    if (done) completedLeagues.push(code);
  }

  if (completedLeagues.length === 0) {
    return { synced: false, completedLeagues: [], updatedTypes: [] };
  }

  const seasonName = divisions[0]?.season || '1-Mavsum (2026)';
  const updatedTypes = [];
  const brackets = {};

  for (const type of ['UCL', 'CHALLENGE']) {
    const minRank = type === 'CHALLENGE' ? 5 : 1;
    const maxRank = type === 'CHALLENGE' ? 8 : 4;

    const slotsByLeague = new Map();
    let realCount = 0;

    for (const code of allCodes) {
      const info = completedMap.get(code);
      if (info.completed) {
        const rankMap = getLeagueQualifierSlots(info.league, minRank, maxRank, database);
        realCount += rankMap.size;
        slotsByLeague.set(code, rankMap);
      } else {
        // Unfinished league -> fill all 4 positions with clear TBD placeholders
        const tbdMap = new Map();
        for (let r = minRank; r <= maxRank; r++) {
          tbdMap.set(r, makeTbdSlot(code, r));
        }
        slotsByLeague.set(code, tbdMap);
      }
    }

    if (realCount === 0) continue;

    const existingRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
    let matches = null;
    let championJson = existingRow?.champion_json || null;
    let bracketStatus = 'active';

    if (existingRow && existingRow.bracket_json) {
      let parsed = {};
      try { parsed = JSON.parse(existingRow.bracket_json || '{}'); } catch (e) {}
      const existingMatches = parsed.matches;
      const hasFinishedMatches = existingMatches && Object.values(existingMatches).some(m => m && m.status === 'finished');
      const hasSeededMetadata = existingMatches && R16_IDS.some(id => {
        const m = existingMatches[id];
        return (m?.home && m.home.seed_rank) || (m?.away && m.away.seed_rank);
      });

      if (existingMatches && (hasFinishedMatches || hasSeededMetadata)) {
        // Preserve existing bracket & all finished matches; ONLY upgrade TBD/empty slots for newly completed leagues
        matches = existingMatches;
        for (const id of R16_IDS) {
          const m = matches[id];
          if (!m || m.status === 'finished') continue;
          for (const side of ['home', 'away']) {
            const slot = m[side];
            if (!slot) continue;
            const slotCode = String(slot.league_code || '').toUpperCase();
            const slotRank = Number(slot.seed_rank);
            if (!slotCode || !Number.isFinite(slotRank)) continue;
            const info = completedMap.get(slotCode);
            if (info && info.completed && (isTbdSlot(slot) || slot.is_tbd)) {
              const replacement = slotsByLeague.get(slotCode)?.get(slotRank) || null;
              m[side] = replacement;
            }
          }
        }
        autoResolveByes(matches);
        if (existingRow.status === 'completed' && championJson) {
          bracketStatus = 'completed';
        }
      }
    }

    if (!matches) {
      // Fresh progressive UEFA seeded bracket (completed leagues populated, unfinished leagues = TBD)
      matches = buildSeededR16Matches(allCodes, slotsByLeague, minRank, { randomize: false });
      championJson = null;
    }

    const teamsCount = countRealTeamsInR16(matches);
    const tbdCount = countTbdSlotsInR16(matches);
    if (bracketStatus !== 'completed') {
      bracketStatus = tbdCount > 0 ? 'waiting_qualifiers' : 'active';
    }

    const payloadJson = JSON.stringify({
      matches,
      teamsCount,
      tbdCount,
      seeding: 'uefa_strict',
      completedLeagues,
      leagueCodes: allCodes
    });

    database.prepare(`
      INSERT INTO playoff_brackets (type, season, status, bracket_json, champion_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(type) DO UPDATE SET
        season = excluded.season,
        status = excluded.status,
        bracket_json = excluded.bracket_json,
        champion_json = excluded.champion_json,
        updated_at = CURRENT_TIMESTAMP
    `).run(type, seasonName, bracketStatus, payloadJson, championJson);

    const updatedRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
    brackets[type] = formatBracketResponse(updatedRow, type);
    updatedTypes.push(type);

    if (!skipSideEffects) {
      try { broadcast({ type: 'playoffs_updated', playoffType: type }); } catch (e) {}
    }
  }

  if (updatedTypes.length > 0 && !skipSideEffects) {
    scheduleNeonSync('playoff_brackets_sync');
    for (const uType of updatedTypes) {
      notifyResolvedPlayoffMatches(uType).catch(() => {});
    }
  }

  return {
    synced: updatedTypes.length > 0,
    completedLeagues,
    updatedTypes,
    brackets
  };
}

/**
 * Reset/clear a playoff bracket back to clean `not_started` skeleton.
 */
function resetPlayoffBracket(rawType, options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const type = normalizePlayoffType(rawType);
  if (!type) {
    throw Object.assign(new Error("Pley-off turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak."), { statusCode: 400 });
  }

  database.prepare('DELETE FROM playoff_brackets WHERE type = ?').run(type);
  try {
    database.prepare('DELETE FROM playoff_rounds WHERE tournament_type = ?').run(type);
  } catch (e) {}

  if (!skipSideEffects) {
    scheduleNeonSync('playoff_brackets');
  }

  return {
    success: true,
    type,
    bracket: formatBracketResponse(null, type)
  };
}

function clearDownstreamIfChanged(matches, startMatchId, expectedSlotSide, newTeam) {
  const next = NEXT_SLOT_MAP[startMatchId];
  if (!next || next.nextId === 'CHAMPION') return;

  const targetMatch = matches[next.nextId];
  if (!targetMatch) return;
  const prevTeam = targetMatch[expectedSlotSide];
  const sameTeam = prevTeam && newTeam && prevTeam.participant_id === newTeam.participant_id;
  targetMatch[expectedSlotSide] = newTeam;

  if (!sameTeam) {
    targetMatch.home_score = null;
    targetMatch.away_score = null;
    targetMatch.penalty_winner = null;
    targetMatch.winner_side = null;
    targetMatch.winner = null;
    targetMatch.submitted_by = null;
    targetMatch.submitted_home_score = null;
    targetMatch.submitted_away_score = null;
    targetMatch.submitted_penalty_winner = null;
    targetMatch.screenshot_url = null;
    targetMatch.submission_status = 'none';
    targetMatch.dispute_reason = null;
    targetMatch.submitted_at = null;
    targetMatch.notified_pair_key = null;
    targetMatch.status = (isRealTeam(targetMatch.home) && isRealTeam(targetMatch.away)) ? 'ready' : 'pending';
    const nextOfNext = NEXT_SLOT_MAP[targetMatch.id];
    if (nextOfNext && nextOfNext.nextId !== 'CHAMPION') {
      clearDownstreamIfChanged(matches, targetMatch.id, nextOfNext.side, null);
    }
  } else if (isRealTeam(targetMatch.home) && isRealTeam(targetMatch.away) && targetMatch.status === 'pending') {
    targetMatch.status = 'ready';
  }
}

const STAGE_LABELS_UZ = {
  R16: '1/8 Final',
  QF: '1/4 Final',
  SF: '1/2 Final',
  FINAL: 'FINAL'
};

/**
 * Send deduplicated Telegram DM notifications for every resolved (!is_tbd) playable playoff pairing
 * that has not yet been notified (tracked via `playoff_sent_messages.match_key` + `notified_pair_key`).
 */
async function notifyResolvedPlayoffMatches(rawType, options = {}) {
  const database = options.dbRef || db;
  const skipSync = Boolean(options.skipSync || options.dbRef);
  const telegram = options.telegramRef !== undefined
    ? options.telegramRef
    : (getBotInstance()?.telegram || null);
  const delayMs = options.delayMs !== undefined ? options.delayMs : 45;

  const type = normalizePlayoffType(rawType);
  if (!type) return { sent: 0, skipped: 0, pairsNotified: 0 };

  const row = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  if (!row || !row.bracket_json) return { sent: 0, skipped: 0, pairsNotified: 0 };

  let parsed = {};
  try { parsed = JSON.parse(row.bracket_json || '{}'); } catch (e) { return { sent: 0, skipped: 0, pairsNotified: 0 }; }
  const matches = parsed.matches || {};

  const pLookup = database.prepare('SELECT id, telegram_id, username, first_name, player_name, club_name FROM participants WHERE id = ?');
  const checkSentStmt = database.prepare(`
    SELECT id FROM playoff_sent_messages
    WHERE UPPER(playoff_type) = ? AND COALESCE(match_key, '') = ? AND chat_id = ?
    LIMIT 1
  `);
  const insertSentStmt = database.prepare(`
    INSERT INTO playoff_sent_messages (playoff_type, match_key, chat_id, message_id, created_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
  `);

  const cupIcon = type === 'CHALLENGE' ? '🛡️' : '🏆';
  const cupTitle = type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi';
  let sent = 0;
  let skipped = 0;
  let pairsNotified = 0;
  let bracketMutated = false;

  const allMatches = Object.values(matches);
  for (const m of allMatches) {
    if (!m || m.status === 'finished' || m.status === 'bye' || m.status === 'empty') continue;
    if (!isRealTeam(m.home) || !isRealTeam(m.away)) continue;

    const pairKey = `${m.home.participant_id}_${m.away.participant_id}`;
    const matchKey = `${m.id}:${pairKey}`;
    if (m.notified_pair_key === pairKey && !options.ignoreMemoryFlag) {
      skipped += 2;
      continue;
    }

    const hRow = pLookup.get(m.home.participant_id);
    const aRow = pLookup.get(m.away.participant_id);
    const hTg = String(hRow?.telegram_id || '').trim();
    const aTg = String(aRow?.telegram_id || '').trim();
    const stageLbl = STAGE_LABELS_UZ[m.stage] || m.label || m.stage;

    const recipients = [
      { tg: hTg, myClub: m.home.club_name || hRow?.club_name, opp: m.away, oppRow: aRow },
      { tg: aTg, myClub: m.away.club_name || aRow?.club_name, opp: m.home, oppRow: hRow }
    ];

    let sentForThisMatch = 0;
    for (const rec of recipients) {
      if (!/^\d+$/.test(rec.tg)) continue;
      try {
        const already = checkSentStmt.get(type, matchKey, rec.tg);
        if (already) {
          skipped += 1;
          continue;
        }
      } catch (e) {}

      const oppClub = rec.opp.club_name || rec.oppRow?.club_name || 'Raqib';
      const oppUserRaw = rec.opp.username || rec.oppRow?.username || '';
      const oppCleanU = String(oppUserRaw).trim().replace(/^@+/, '');
      const oppTag = oppCleanU ? `@${oppCleanU}` : (rec.opp.player_name || rec.oppRow?.player_name || '');
      const text =
        `${cupIcon} <b>${escapeHtml(cupTitle)} • ${escapeHtml(stageLbl)}</b>\n\n` +
        `⚔️ Sizning juftligingiz aniqlandi!\n` +
        `🏟️ <b>${escapeHtml(rec.myClub || 'Siz')}</b> vs <b>${escapeHtml(oppClub)}</b>\n` +
        `👤 Raqib: <b>${escapeHtml(oppClub)}</b>${oppTag ? ` (${escapeHtml(oppTag)})` : ''}\n` +
        `⏱ <b>15 minut • Extra/Penalti: Yoqilgan • 23:30 gacha</b>\n\n` +
        `📸 O'yindan so'ng hisob va skrinshotni <b>O'yinlar</b> bo'limiga yuklang!`;

      const inlineKeyboard = [];
      if (oppCleanU) {
        inlineKeyboard.push([{ text: `💬 Raqibga yozish (@${oppCleanU})`, url: `https://t.me/${oppCleanU}` }]);
      }
      inlineKeyboard.push([createAppButton('⚔️ Setkani ochish', `${config.miniAppUrl}?view=matches`)]);

      if (telegram && typeof telegram.sendMessage === 'function') {
        try {
          const sentMsg = await telegram.sendMessage(rec.tg, text, {
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: inlineKeyboard }
          });
          sent += 1;
          sentForThisMatch += 1;
          try {
            insertSentStmt.run(type, matchKey, rec.tg, Number(sentMsg?.message_id || 0));
          } catch (e) {}
        } catch (err) {
          console.warn(`[PlayoffNotify] ${rec.tg} ga SMS xatosi:`, err?.message || err);
        }
        if (delayMs > 0) {
          await new Promise(r => setTimeout(r, delayMs));
        }
      }
    }

    if (sentForThisMatch > 0) {
      m.notified_pair_key = pairKey;
      pairsNotified += 1;
      bracketMutated = true;
    }
  }

  if (bracketMutated) {
    database.prepare('UPDATE playoff_brackets SET bracket_json = ?, updated_at = CURRENT_TIMESTAMP WHERE type = ?')
      .run(JSON.stringify({ ...parsed, matches }), type);
  }

  if ((sent > 0 || bracketMutated) && !skipSync) {
    scheduleNeonSync('playoff_sent_messages');
  }

  return { sent, skipped, pairsNotified };
}

/**
 * Automatic Final Completion handler:
 * 1) Awards rotating reigning title ('ucl' / 'challenge') -> Chempionlar zali + automatic free VIP
 * 2) Grants automatic free '2-mavsum' Season Pass (`source = 'champion_free'`)
 * 3) Sends celebratory DM to champion (zero VIP prices!)
 * 4) Syncs Neon (`playoff_completed`)
 */
function handlePlayoffFinalCompleted(type, champion, seasonLabel = '', options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  if (!champion || !champion.participant_id) return { awarded: false };

  const titleKey = type === 'CHALLENGE' ? 'challenge' : 'ucl';
  let titleRes = null;
  let passRes = null;

  // 1. Award rotating reigning title + automatic free VIP (ChL: 1 season, Challenge: half-season + direct ChL ticket)
  if (!options.dbRef) {
    try {
      titleRes = awardReigningTitle({
        titleKey,
        participantId: champion.participant_id,
        seasonLabel: seasonLabel || '1-Mavsum (2026)'
      });
    } catch (err) {
      console.warn(`[PlayoffFinal] awardReigningTitle (${titleKey}) warning:`, err.message);
    }
  } else {
    // Support isolated memory DB testing
    try {
      const pRow = database.prepare('SELECT * FROM participants WHERE id = ?').get(champion.participant_id);
      if (pRow) {
        const tgId = String(pRow.telegram_id || `p_${pRow.id}`).trim();
        database.prepare(`
          INSERT INTO reigning_titles (title_key, telegram_id, participant_id, club_name, player_name, season_label, awarded_at)
          VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(title_key) DO UPDATE SET
            telegram_id = excluded.telegram_id,
            participant_id = excluded.participant_id,
            club_name = excluded.club_name,
            player_name = excluded.player_name,
            season_label = excluded.season_label,
            awarded_at = CURRENT_TIMESTAMP
        `).run(titleKey, tgId, pRow.id, pRow.club_name || champion.club_name || '', pRow.player_name || champion.player_name || '', seasonLabel || '1-Mavsum (2026)');
        const vipType = titleKey === 'ucl' ? 'permanent' : 'tournament';
        const vipDays = titleKey === 'ucl' ? 120 : 45;
        const vipExp = new Date(Date.now() + vipDays * 86400 * 1000).toISOString();
        database.prepare('UPDATE participants SET vip_type = ?, vip_expires_at = ? WHERE id = ?').run(vipType, vipExp, pRow.id);
        if (titleKey === 'challenge') {
          try { database.prepare('UPDATE participants SET ucl_direct_qualified = 1 WHERE id = ?').run(pRow.id); } catch (e) {}
        }
        titleRes = { titleKey, vipType };
      }
    } catch (err) {
      console.warn('[PlayoffFinal] isolated title award warning:', err.message);
    }
  }

  // 2. Grant free 2-mavsum Season Pass (source = 'champion_free', amount = 0)
  const pRow = database.prepare('SELECT telegram_id, username, club_name, player_name FROM participants WHERE id = ?').get(champion.participant_id);
  const champTg = String(pRow?.telegram_id || '').trim();
  const champUser = pRow?.username || champion.username || null;
  const champClub = champion.club_name || pRow?.club_name || '';
  const champClubCode = db.deriveClubCode(champClub, champion.club_id || '');
  try {
    passRes = grantSeasonPass(
      {
        telegramId: /^\d+$/.test(champTg) ? champTg : null,
        username: champUser,
        seasonKey: CURRENT_PASS_SEASON,
        source: 'champion_free',
        amount: 0
      },
      { dbRef: database, skipSync: true }
    );
  } catch (err) {
    console.warn('[PlayoffFinal] grantSeasonPass warning:', err.message);
  }

  // 2.5 Queue Champion Celebration Ceremony (deduplicated per telegram_id + tournament_type + season)
  let celebrationRow = null;
  if (/^\d+$/.test(champTg) && (type === 'UCL' || type === 'CHALLENGE')) {
    try {
      celebrationRow = db.enqueuePendingCelebration(
        {
          telegram_id: champTg,
          tournament_type: type,
          season: seasonLabel || '1-Mavsum (2026)',
          club_name: champClub || 'Champion',
          club_code: champClubCode,
          username: champUser || ''
        },
        database
      );
    } catch (err) {
      console.warn('[PlayoffFinal] enqueuePendingCelebration warning:', err.message);
    }
  }

  // 3. Congratulatory DM to champion (ZERO VIP prices!)
  const telegram = options.telegramRef !== undefined ? options.telegramRef : null;
  if (/^\d+$/.test(champTg) && (!skipSideEffects || telegram)) {
    const isCh = type === 'CHALLENGE';
    const cupName = isCh ? 'Chellenj Liga' : 'Chempionlar Ligasi';
    const icon = isCh ? '🥈' : '🏆';
    const vipText = isCh
      ? "Yarim mavsum bepul VIP + keyingi mavsum ChL ga to'g'ridan-to'g'ri yo'llanma"
      : '1 mavsum bepul VIP';
    const msg =
      `${icon} <b>TABRIKLAYMIZ, CHEMPION!</b>\n\n` +
      `Siz <b>${escapeHtml(cupName)}</b> g'olibiga aylandingiz (${escapeHtml(champion.club_name || pRow?.club_name || '')})!\n\n` +
      `🏅 <b>Mukofotlaringiz avtomatik faollashtirildi:</b>\n` +
      `• Chempionlar zaliga (Hall of Champions) kiritildingiz\n` +
      `• ${escapeHtml(vipText)}\n` +
      `• 🎟️ <b>2-Mavsumga BEPUL kirish chiptasi</b> berildi!`;
    const markup = {
      inline_keyboard: [[createAppButton('🏆 Chempionlar zali', `${config.miniAppUrl}?view=standings`)]]
    };
    if (telegram && typeof telegram.sendMessage === 'function') {
      telegram.sendMessage(champTg, msg, { parse_mode: 'HTML', reply_markup: markup }).catch(() => {});
    } else if (!skipSideEffects) {
      sendTelegramNotification(champTg, msg, markup).catch(() => {});
    }
  }

  // 4. Sync Neon + Push live WebSocket celebration event if winner is online
  if (!skipSideEffects) {
    scheduleNeonSync('playoff_completed');
    try { broadcast({ type: 'standings_updated' }); } catch (e) {}
    if (celebrationRow && !celebrationRow.seen_at && /^\d+$/.test(champTg)) {
      try {
        sendToUser(champTg, {
          type: 'celebration',
          payload: {
            id: celebrationRow.id,
            tournament_type: celebrationRow.tournament_type,
            season: celebrationRow.season,
            club_name: celebrationRow.club_name,
            club_code: celebrationRow.club_code,
            username: celebrationRow.username,
            created_at: celebrationRow.created_at
          }
        });
      } catch (e) {}
    }
  }

  return {
    awarded: true,
    titleKey,
    titleAwarded: titleRes,
    seasonPass: passRes?.pass || null,
    pendingCelebration: celebrationRow
  };
}

function advancePlayoffMatch(rawType, { match_id, winner_side, winner_participant_id, home_score, away_score, penalty_winner, screenshot_url }, options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const type = normalizePlayoffType(rawType);
  if (!type) {
    throw Object.assign(new Error("Noto'g'ri pley-off turi."), { statusCode: 400 });
  }

  const row = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  if (!row) {
    throw Object.assign(new Error('Avval pley-off setkasini yarating.'), { statusCode: 404 });
  }

  const parsed = JSON.parse(row.bracket_json || '{}');
  const matches = parsed.matches;
  const match = matches?.[match_id];
  if (!match) {
    throw Object.assign(new Error('Juftlik topilmadi.'), { statusCode: 404 });
  }

  if (isTbdSlot(match.home) || isTbdSlot(match.away)) {
    throw Object.assign(new Error("Ushbu juftlikdagi ikkala jamoa hali aniqlanmagan (liga tugashini kuting)."), { statusCode: 400 });
  }

  let resolvedSide = winner_side === 'home' || winner_side === 'away' ? winner_side : null;
  if (!resolvedSide && (penalty_winner === 'home' || penalty_winner === 'away')) {
    resolvedSide = penalty_winner;
  }
  if (!resolvedSide && winner_participant_id) {
    if (match.home && String(match.home.participant_id) === String(winner_participant_id)) resolvedSide = 'home';
    else if (match.away && String(match.away.participant_id) === String(winner_participant_id)) resolvedSide = 'away';
  }

  let hScore = (home_score !== undefined && home_score !== null && home_score !== '') ? parseInt(home_score, 10) : null;
  let aScore = (away_score !== undefined && away_score !== null && away_score !== '') ? parseInt(away_score, 10) : null;
  // If admin entered one side's score and left the other blank (e.g. placeholder "0"), default blank side to 0
  if (Number.isFinite(hScore) && !Number.isFinite(aScore)) aScore = 0;
  if (!Number.isFinite(hScore) && Number.isFinite(aScore)) hScore = 0;

  if (!resolvedSide && Number.isFinite(hScore) && Number.isFinite(aScore) && hScore !== aScore) {
    resolvedSide = hScore > aScore ? 'home' : 'away';
  }

  if (!resolvedSide) {
    throw Object.assign(new Error("G'olib jamoani tanlang (hisob durang bo'lsa penaltilar g'olibini belgilang)."), { statusCode: 400 });
  }

  const winnerTeam = match[resolvedSide];
  if (!isRealTeam(winnerTeam)) {
    throw Object.assign(new Error("Tanlangan tomonda jamoa hali aniqlanmagan."), { statusCode: 400 });
  }

  const prevChampion = row.champion_json ? JSON.parse(row.champion_json) : null;
  const wasAlreadyFinalChampion = Boolean(
    match_id === 'FINAL_1' &&
    row.status === 'completed' &&
    prevChampion &&
    prevChampion.participant_id === winnerTeam.participant_id
  );

  match.home_score = Number.isFinite(hScore) && hScore >= 0 ? hScore : null;
  match.away_score = Number.isFinite(aScore) && aScore >= 0 ? aScore : null;
  match.penalty_winner = (Number.isFinite(hScore) && Number.isFinite(aScore) && hScore === aScore)
    ? (penalty_winner || resolvedSide)
    : null;
  match.submitted_home_score = match.home_score;
  match.submitted_away_score = match.away_score;
  match.submitted_penalty_winner = match.penalty_winner;
  if (screenshot_url) {
    match.screenshot_url = screenshot_url;
  }
  match.submission_status = 'confirmed';
  match.dispute_reason = null;
  match.winner_side = resolvedSide;
  match.winner = winnerTeam;
  match.status = 'finished';

  let champion = prevChampion;
  let status = 'active';
  let finalCompleted = false;

  const next = NEXT_SLOT_MAP[match_id];
  if (next && next.nextId === 'CHAMPION') {
    champion = winnerTeam;
    status = 'completed';
    finalCompleted = true;
  } else if (next) {
    clearDownstreamIfChanged(matches, match_id, next.side, winnerTeam);
    if (!matches.FINAL_1.winner) {
      champion = null;
      status = countTbdSlotsInR16(matches) > 0 ? 'waiting_qualifiers' : 'active';
    }
  }

  database.prepare(`
    UPDATE playoff_brackets
    SET status = ?, bracket_json = ?, champion_json = ?, updated_at = CURRENT_TIMESTAMP
    WHERE type = ?
  `).run(status, JSON.stringify({ ...parsed, matches }), champion ? JSON.stringify(champion) : null, type);

  // Auto-mark this stage 'completed' in playoff_rounds when every match in the stage is finished
  try {
    const stageKey = match.stage;
    const rk = toRoundKey(stageKey);
    const stageMatches = Object.values(matches).filter((m) => m && m.stage === stageKey);
    const expectedCount = ROUND_EXPECTED_COUNTS[rk] || stageMatches.length;
    if (stageMatches.length >= expectedCount && stageMatches.every((m) => m.status === 'finished')) {
      database.prepare(`
        UPDATE playoff_rounds
        SET status = 'completed', completed_at = CURRENT_TIMESTAMP
        WHERE tournament_type = ? AND season = ? AND round_key = ?
      `).run(type, row.season || '1-Mavsum (2026)', rk);
    }
  } catch (e) {}

  let finalAwardResult = null;
  if (finalCompleted && champion && !wasAlreadyFinalChampion) {
    finalAwardResult = handlePlayoffFinalCompleted(type, champion, row.season || '1-Mavsum (2026)', options);
  } else if (!skipSideEffects) {
    scheduleNeonSync('playoff_brackets_advance');
    if (!finalCompleted) {
      // Auto-notify newly formed QF / SF / FINAL pairings (deduplicated)
      notifyResolvedPlayoffMatches(type).catch(() => {});
    }
  }

  const updatedRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return {
    bracket: formatBracketResponse(updatedRow, type),
    winner: winnerTeam,
    nextStage: next?.nextId || null,
    finalCompleted,
    finalAwardResult
  };
}

function resolveParticipantSideInMatch(match, callerTelegramId, database = db) {
  const tg = String(callerTelegramId || '').trim();
  if (!tg || !match) return null;
  const checkPid = (pid) => {
    if (!pid) return false;
    const p = database.prepare('SELECT telegram_id FROM participants WHERE id = ? LIMIT 1').get(pid);
    return Boolean(p && String(p.telegram_id || '').trim() === tg);
  };
  if (match.home?.participant_id && checkPid(match.home.participant_id)) return 'home';
  if (match.away?.participant_id && checkPid(match.away.participant_id)) return 'away';
  return null;
}

function submitPlayoffMatchResult(
  rawType,
  { match_id, home_score, away_score, penalty_winner = null, screenshot_url = null, callerTelegramId = null, isAdmin = false },
  options = {}
) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const type = normalizePlayoffType(rawType);
  if (!type) throw Object.assign(new Error("Noto'g'ri pley-off turi."), { statusCode: 400 });

  const row = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  if (!row) throw Object.assign(new Error('Pley-off setkasi topilmadi.'), { statusCode: 404 });

  const parsed = JSON.parse(row.bracket_json || '{}');
  const matches = parsed.matches || {};
  const match = matches[match_id];
  if (!match) throw Object.assign(new Error('Pley-off uchrashuvi topilmadi.'), { statusCode: 404 });

  if (!isRealTeam(match.home) || !isRealTeam(match.away)) {
    throw Object.assign(new Error("Ushbu juftlikdagi ikkala jamoa hali aniqlanmagan."), { statusCode: 400 });
  }
  if (match.status === 'finished' && !isAdmin) {
    throw Object.assign(new Error('Ushbu pley-off uchrashuvi allaqachon yakunlangan.'), { statusCode: 400 });
  }

  const h = parseInt(home_score, 10);
  const a = parseInt(away_score, 10);
  if (!Number.isFinite(h) || !Number.isFinite(a) || h < 0 || a < 0 || h > 99 || a > 99) {
    throw Object.assign(new Error("Hisob 0 dan 99 gacha butun son bo'lishi kerak."), { statusCode: 400 });
  }

  const penWinner = (penalty_winner === 'home' || penalty_winner === 'away') ? penalty_winner : null;
  if (h === a && !penWinner) {
    throw Object.assign(new Error("Pley-offda durang bo'lsa, penaltilar seriyasi g'olibini tanlash shart!"), { statusCode: 400 });
  }

  const side = resolveParticipantSideInMatch(match, callerTelegramId, database);
  if (!isAdmin && !side) {
    throw Object.assign(new Error("Faqat ushbu pley-off o'yinida qatnashuvchi ikki o'yinchi natija yuklay oladi."), { statusCode: 403 });
  }
  if (!isAdmin && isPlayoffRoundLocked(type, row.season || '1-Mavsum (2026)', match.stage, database)) {
    throw Object.assign(new Error('Bu bosqich hali admin tomonidan ochilmagan'), { statusCode: 403, code: 'ROUND_LOCKED' });
  }

  // Admin submission (or admin editing an already-finished match) confirms immediately & updates bracket
  if (isAdmin && (!side || match.status === 'finished')) {
    const winnerSide = h > a ? 'home' : (a > h ? 'away' : penWinner);
    const adv = advancePlayoffMatch(type, {
      match_id,
      winner_side: winnerSide,
      home_score: h,
      away_score: a,
      penalty_winner: h === a ? penWinner : null,
      screenshot_url
    }, options);
    return { immediate: true, ...adv };
  }

  const submitterTeam = match[side];
  const oppSide = side === 'home' ? 'away' : 'home';
  const oppTeam = match[oppSide];

  match.submitted_by = {
    side,
    participant_id: submitterTeam.participant_id,
    player_name: submitterTeam.player_name,
    club_name: submitterTeam.club_name
  };
  match.submitted_home_score = h;
  match.submitted_away_score = a;
  match.submitted_penalty_winner = h === a ? penWinner : null;
  match.screenshot_url = screenshot_url || match.screenshot_url || null;
  match.submission_status = 'awaiting_confirmation';
  match.dispute_reason = null;
  match.submitted_at = new Date().toISOString();

  database.prepare(`
    UPDATE playoff_brackets SET bracket_json = ?, updated_at = CURRENT_TIMESTAMP WHERE type = ?
  `).run(JSON.stringify({ ...parsed, matches }), type);

  if (!skipSideEffects) {
    scheduleNeonSync('playoff_submit_result');
    try { broadcast({ type: 'playoffs_updated', playoffType: type }); } catch (e) {}
  }

  const oppRow = oppTeam?.participant_id
    ? database.prepare('SELECT telegram_id, username, club_name FROM participants WHERE id = ?').get(oppTeam.participant_id)
    : null;

  const updatedRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return {
    immediate: false,
    bracket: formatBracketResponse(updatedRow, type),
    match: normalizeMatchSubmissionFields(match),
    submitterSide: side,
    opponentTelegramId: oppRow?.telegram_id ? String(oppRow.telegram_id).trim() : null
  };
}

function confirmPlayoffMatchResult(rawType, { match_id, callerTelegramId = null, isAdmin = false }, options = {}) {
  const database = options.dbRef || db;
  const type = normalizePlayoffType(rawType);
  if (!type) throw Object.assign(new Error("Noto'g'ri pley-off turi."), { statusCode: 400 });

  const row = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  if (!row) throw Object.assign(new Error('Pley-off setkasi topilmadi.'), { statusCode: 404 });

  const parsed = JSON.parse(row.bracket_json || '{}');
  const match = parsed.matches?.[match_id];
  if (!match) throw Object.assign(new Error('Pley-off uchrashuvi topilmadi.'), { statusCode: 404 });

  if (!['awaiting_confirmation', 'disputed'].includes(match.submission_status)) {
    throw Object.assign(new Error('Tasdiqlash uchun kutilayotgan natija topilmadi.'), { statusCode: 400 });
  }
  if (match.submission_status === 'disputed' && !isAdmin) {
    throw Object.assign(new Error('Bahsli natijani faqat admin tasdiqlay oladi.'), { statusCode: 403 });
  }

  const side = resolveParticipantSideInMatch(match, callerTelegramId, database);
  if (!isAdmin) {
    if (!side) {
      throw Object.assign(new Error("Siz ushbu uchrashuv ishtirokchisi emassiz."), { statusCode: 403 });
    }
    if (isPlayoffRoundLocked(type, row.season || '1-Mavsum (2026)', match.stage, database)) {
      throw Object.assign(new Error('Bu bosqich hali admin tomonidan ochilmagan'), { statusCode: 403, code: 'ROUND_LOCKED' });
    }
    if (match.submitted_by && match.submitted_by.side === side) {
      throw Object.assign(new Error("O'zingiz yuklagan natijani o'zingiz tasdiqlay olmaysiz — raqibingiz tasdiqlashi kerak."), { statusCode: 403 });
    }
  }

  const h = Number(match.submitted_home_score);
  const a = Number(match.submitted_away_score);
  const penWinner = match.submitted_penalty_winner || null;
  const winnerSide = h > a ? 'home' : (a > h ? 'away' : penWinner);
  if (!winnerSide) {
    throw Object.assign(new Error("G'olib tomon aniqlanmadi."), { statusCode: 400 });
  }

  return advancePlayoffMatch(type, {
    match_id,
    winner_side: winnerSide,
    home_score: h,
    away_score: a,
    penalty_winner: h === a ? penWinner : null,
    screenshot_url: match.screenshot_url || null
  }, options);
}

function disputePlayoffMatchResult(rawType, { match_id, reason = '', callerTelegramId = null, isAdmin = false }, options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const type = normalizePlayoffType(rawType);
  if (!type) throw Object.assign(new Error("Noto'g'ri pley-off turi."), { statusCode: 400 });

  const row = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  if (!row) throw Object.assign(new Error('Pley-off setkasi topilmadi.'), { statusCode: 404 });

  const parsed = JSON.parse(row.bracket_json || '{}');
  const matches = parsed.matches || {};
  const match = matches[match_id];
  if (!match) throw Object.assign(new Error('Pley-off uchrashuvi topilmadi.'), { statusCode: 404 });

  const side = resolveParticipantSideInMatch(match, callerTelegramId, database);
  if (!isAdmin && !side) {
    throw Object.assign(new Error("Faqat uchrashuv ishtirokchilari e'tiroz bildira oladi."), { statusCode: 403 });
  }

  const cleanReason = String(reason || '').trim().slice(0, 300) || "Hisob bo'yicha e'tiroz";
  match.submission_status = 'disputed';
  match.dispute_reason = cleanReason;

  database.prepare('UPDATE playoff_brackets SET bracket_json = ?, updated_at = CURRENT_TIMESTAMP WHERE type = ?')
    .run(JSON.stringify({ ...parsed, matches }), type);

  if (!skipSideEffects) {
    scheduleNeonSync('playoff_dispute_result');
    try { broadcast({ type: 'playoffs_updated', playoffType: type }); } catch (e) {}
  }

  const updatedRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return {
    bracket: formatBracketResponse(updatedRow, type),
    match: normalizeMatchSubmissionFields(match),
    reason: cleanReason,
    disputerSide: side || 'admin'
  };
}

const ROUND_KEYS = ['R16', 'QF', 'SF', 'F'];
const ROUND_KEY_TO_STAGE = { R16: 'R16', QF: 'QF', SF: 'SF', F: 'FINAL' };
const ROUND_KEY_LABELS = { R16: '1/8 Final', QF: '1/4 Final', SF: '1/2 Final', F: 'Final' };
const ROUND_KEY_SHORT = { R16: '1/8', QF: '1/4', SF: '1/2', F: 'Final' };
const ROUND_EXPECTED_COUNTS = { R16: 8, QF: 4, SF: 2, F: 1 };

function toRoundKey(rawKey) {
  const s = String(rawKey || '').trim().toUpperCase();
  if (s === 'FINAL' || s === 'F') return 'F';
  if (s === 'R16' || s === '1/8') return 'R16';
  if (s === 'QF' || s === '1/4') return 'QF';
  if (s === 'SF' || s === '1/2') return 'SF';
  return null;
}

function toBracketStage(rawKey) {
  const rk = toRoundKey(rawKey);
  return rk ? ROUND_KEY_TO_STAGE[rk] : null;
}

/**
 * Normalize datetime-local (Asia/Tashkent UTC+5) or ISO string into clean UTC+5 ISO string.
 */
function normalizeTashkentDeadlineInput(raw) {
  if (!raw) return null;
  const str = String(raw).trim();
  if (!str) return null;
  // Already includes timezone offset or Z
  if (/[Zz]$|[+-]\d{2}:\d{2}$/.test(str)) {
    const dt = new Date(str);
    return Number.isFinite(dt.getTime()) ? str : null;
  }
  // HTML datetime-local format: "YYYY-MM-DDTHH:MM" (or with ":SS") -> treat strictly as Asia/Tashkent (+05:00)
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/.test(str)) {
    const isoPart = str.replace(' ', 'T');
    const withSec = isoPart.length === 16 ? `${isoPart}:00+05:00` : `${isoPart}+05:00`;
    const dt = new Date(withSec);
    return Number.isFinite(dt.getTime()) ? withSec : null;
  }
  const dt = new Date(str);
  return Number.isFinite(dt.getTime()) ? dt.toISOString() : null;
}

/**
 * Format deadline as "DD.MM HH:MM" strictly in Asia/Tashkent (UTC+5).
 */
function formatTashkentDeadline(isoStr) {
  if (!isoStr) return '';
  const dt = new Date(isoStr);
  if (!Number.isFinite(dt.getTime())) return '';
  // Convert to UTC+5 explicitly (no DST in Uzbekistan)
  const uzMs = dt.getTime() + 5 * 3600 * 1000;
  const u = new Date(uzMs);
  const dd = String(u.getUTCDate()).padStart(2, '0');
  const mm = String(u.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(u.getUTCHours()).padStart(2, '0');
  const mi = String(u.getUTCMinutes()).padStart(2, '0');
  return `${dd}.${mm} ${hh}:${mi}`;
}

function isPlayoffRoundLocked(rawType, season, stageOrRoundKey, database = db) {
  const type = normalizePlayoffType(rawType);
  const rk = toRoundKey(stageOrRoundKey);
  if (!type || !rk) return false;
  try {
    const row = database.prepare(`
      SELECT status FROM playoff_rounds
      WHERE tournament_type = ? AND season = ? AND round_key = ?
      LIMIT 1
    `).get(type, season || '1-Mavsum (2026)', rk);
    return Boolean(row && row.status === 'locked');
  } catch (e) {
    // Table absent in isolated legacy test DB -> default open
    return false;
  }
}

function getPlayoffRoundsForBracket(rawType, seasonOverride = null, database = db) {
  const type = normalizePlayoffType(rawType);
  if (!type) return [];

  const bracketRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  const season = String(seasonOverride || bracketRow?.season || '1-Mavsum (2026)').trim();
  let matches = {};
  let hasPairings = false;
  if (bracketRow?.bracket_json) {
    try {
      const parsed = JSON.parse(bracketRow.bracket_json || '{}');
      matches = parsed.matches || {};
      hasPairings = Object.values(matches).some((m) => m && (isRealTeam(m.home) || isRealTeam(m.away)));
    } catch (e) {}
  }

  let existingRows = [];
  try {
    existingRows = database.prepare(`
      SELECT id, tournament_type, season, round_key, status, deadline_at, started_at, completed_at
      FROM playoff_rounds
      WHERE tournament_type = ? AND season = ?
    `).all(type, season);

    // Non-locking safety: if an active bracket exists with pairings and has NO playoff_rounds rows yet, seed as 'open'
    if (existingRows.length === 0 && hasPairings) {
      const ins = database.prepare(`
        INSERT OR IGNORE INTO playoff_rounds
          (tournament_type, season, round_key, status, deadline_at, started_at, completed_at)
        VALUES (?, ?, ?, 'open', NULL, CURRENT_TIMESTAMP, NULL)
      `);
      for (const rk of ROUND_KEYS) {
        ins.run(type, season, rk);
      }
      existingRows = database.prepare(`
        SELECT id, tournament_type, season, round_key, status, deadline_at, started_at, completed_at
        FROM playoff_rounds
        WHERE tournament_type = ? AND season = ?
      `).all(type, season);
    }
  } catch (e) {
    existingRows = [];
  }

  const byKey = new Map(existingRows.map((r) => [String(r.round_key).toUpperCase(), r]));
  const allMatches = Object.values(matches);

  const stageStats = {};
  for (const rk of ROUND_KEYS) {
    const stageName = ROUND_KEY_TO_STAGE[rk];
    const stageList = allMatches.filter((m) => m && m.stage === stageName);
    const totalMatches = ROUND_EXPECTED_COUNTS[rk];
    const finishedCount = stageList.filter((m) => m.status === 'finished').length;
    const readyCount = stageList.filter((m) => isRealTeam(m.home) && isRealTeam(m.away)).length;
    const unfinishedCount = Math.max(0, totalMatches - finishedCount);
    stageStats[rk] = { totalMatches, finishedCount, readyCount, unfinishedCount };
  }

  return ROUND_KEYS.map((rk, idx) => {
    const row = byKey.get(rk);
    const st = stageStats[rk];
    const prevKey = idx > 0 ? ROUND_KEYS[idx - 1] : null;
    const prevStats = prevKey ? stageStats[prevKey] : null;
    // Default status: if bracket has pairings & no row -> 'open'; if no bracket -> 'locked'
    let status = row ? row.status : (hasPairings ? 'open' : 'locked');
    if (st.finishedCount >= st.totalMatches && st.totalMatches > 0 && status === 'open') {
      status = 'completed';
    }
    return {
      round_key: rk,
      stage: ROUND_KEY_TO_STAGE[rk],
      label: ROUND_KEY_LABELS[rk],
      short_label: ROUND_KEY_SHORT[rk],
      season,
      tournament_type: type,
      status,
      deadline_at: row?.deadline_at || null,
      deadline_formatted: row?.deadline_at ? formatTashkentDeadline(row.deadline_at) : null,
      started_at: row?.started_at || null,
      completed_at: row?.completed_at || null,
      totalMatches: st.totalMatches,
      finishedCount: st.finishedCount,
      readyCount: st.readyCount,
      unfinishedCount: st.unfinishedCount,
      previousRoundKey: prevKey,
      previousLabel: prevKey ? ROUND_KEY_LABELS[prevKey] : null,
      previousUnfinishedCount: prevStats ? prevStats.unfinishedCount : 0
    };
  });
}

function getUserPlayoffParticipation(telegramId, database = db) {
  const tg = String(telegramId || '').trim();
  if (!tg) return { ucl: false, challenge: false, participantIds: [] };
  let pIds = [];
  try {
    const rows = database.prepare("SELECT id FROM participants WHERE telegram_id = ? AND status != 'removed'").all(tg);
    pIds = rows.map((r) => Number(r.id)).filter(Number.isFinite);
  } catch (e) {
    return { ucl: false, challenge: false, participantIds: [] };
  }
  if (pIds.length === 0) return { ucl: false, challenge: false, participantIds: [] };

  const idSet = new Set(pIds);
  const checkBracket = (type) => {
    try {
      const row = database.prepare('SELECT bracket_json FROM playoff_brackets WHERE type = ? LIMIT 1').get(type);
      if (!row || !row.bracket_json) return false;
      const parsed = JSON.parse(row.bracket_json || '{}');
      const matches = Object.values(parsed.matches || {});
      return matches.some((m) => (
        m && (
          (isRealTeam(m.home) && idSet.has(Number(m.home.participant_id))) ||
          (isRealTeam(m.away) && idSet.has(Number(m.away.participant_id)))
        )
      ));
    } catch (e) {
      return false;
    }
  };

  return {
    ucl: checkBracket('UCL'),
    challenge: checkBracket('CHALLENGE'),
    participantIds: pIds
  };
}

/**
 * Send deduplicated Telegram SMS to resolved unfinished players in ONE specific playoff stage.
 */
async function sendPlayoffRoundSms(rawType, rawRoundKey, { deadline_at = null, mode = 'start' } = {}, options = {}) {
  const database = options.dbRef || db;
  const telegram = options.telegramRef !== undefined
    ? options.telegramRef
    : (getBotInstance()?.telegram || null);
  const delayMs = options.delayMs !== undefined ? options.delayMs : 45;

  const type = normalizePlayoffType(rawType);
  const rk = toRoundKey(rawRoundKey);
  if (!type || !rk) return { sent: 0, skipped: 0, pairsNotified: 0 };

  const row = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  if (!row || !row.bracket_json) return { sent: 0, skipped: 0, pairsNotified: 0 };

  const season = String(row.season || '1-Mavsum (2026)').trim();
  const stageName = ROUND_KEY_TO_STAGE[rk];
  let parsed = {};
  try { parsed = JSON.parse(row.bracket_json || '{}'); } catch (e) { return { sent: 0, skipped: 0, pairsNotified: 0 }; }
  const stageMatches = Object.values(parsed.matches || {}).filter((m) => m && m.stage === stageName);

  const pLookup = database.prepare('SELECT id, telegram_id, username, first_name, player_name, club_name FROM participants WHERE id = ?');
  const checkSentStmt = database.prepare(`
    SELECT id FROM playoff_sent_messages
    WHERE UPPER(playoff_type) = ? AND COALESCE(match_key, '') = ? AND chat_id = ?
    LIMIT 1
  `);
  const insertSentStmt = database.prepare(`
    INSERT INTO playoff_sent_messages (playoff_type, match_key, chat_id, message_id, created_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
  `);

  const cupName = type === 'CHALLENGE' ? 'Chellenj Liga' : 'ChL';
  const shortStage = ROUND_KEY_SHORT[rk] || rk;
  const deadlineStr = deadline_at ? formatTashkentDeadline(deadline_at) : 'Belgilangan muddatgacha';

  let sent = 0;
  let skipped = 0;
  let pairsNotified = 0;

  for (const m of stageMatches) {
    if (!m || m.status === 'finished' || m.status === 'bye' || m.status === 'empty') continue;
    if (!isRealTeam(m.home) || !isRealTeam(m.away)) continue;

    const pairKey = `${m.home.participant_id}_${m.away.participant_id}`;
    const matchKey = mode === 'deadline'
      ? `round_deadline:${season}:${rk}:${m.id}:${pairKey}:${deadlineStr}`
      : `round_start:${season}:${rk}:${m.id}:${pairKey}`;

    const hRow = pLookup.get(m.home.participant_id);
    const aRow = pLookup.get(m.away.participant_id);
    const hTg = String(hRow?.telegram_id || '').trim();
    const aTg = String(aRow?.telegram_id || '').trim();

    const recipients = [
      { tg: hTg, opp: m.away, oppRow: aRow },
      { tg: aTg, opp: m.home, oppRow: hRow }
    ];

    let sentForMatch = 0;
    for (const rec of recipients) {
      if (!/^\d+$/.test(rec.tg)) continue;
      try {
        if (checkSentStmt.get(type, matchKey, rec.tg)) {
          skipped += 1;
          continue;
        }
      } catch (e) {}

      const oppClub = rec.opp.club_name || rec.oppRow?.club_name || 'Raqib';
      const oppUserRaw = rec.opp.username || rec.oppRow?.username || '';
      const oppCleanU = String(oppUserRaw).trim().replace(/^@+/, '');
      const oppUserTag = oppCleanU ? `@${oppCleanU}` : (rec.opp.player_name || rec.oppRow?.player_name || '-');

      const headerLine = mode === 'deadline'
        ? `eFootball Superliga • ${cupName} (Deadline yangilandi)`
        : `eFootball Superliga • ${cupName}`;

      const text =
        `${headerLine}\n` +
        `Bosqich: ${shortStage}\n` +
        `Sizning raqibingiz: ${oppClub} (${oppUserTag})\n` +
        `Deadline: ${deadlineStr} (Toshkent vaqti)\n` +
        `Sozlamalar: 15 minut • Extra/Penalti: Yoqilgan\n` +
        `Natijani o‘z vaqtida Mini App’ga kiriting.`;

      const inlineKeyboard = [];
      if (oppCleanU) {
        inlineKeyboard.push([{ text: `Raqibga yozish (@${oppCleanU})`, url: `https://t.me/${oppCleanU}` }]);
      }
      inlineKeyboard.push([createAppButton("O'yinlarni ochish", `${config.miniAppUrl}?view=matches`)]);

      if (telegram && typeof telegram.sendMessage === 'function') {
        try {
          const sentMsg = await telegram.sendMessage(rec.tg, text, {
            reply_markup: { inline_keyboard: inlineKeyboard }
          });
          sent += 1;
          sentForMatch += 1;
          try {
            insertSentStmt.run(type, matchKey, rec.tg, Number(sentMsg?.message_id || 0));
          } catch (e) {}
        } catch (err) {
          console.warn(`[PlayoffRoundSMS] ${rec.tg} ga SMS xatosi:`, err?.message || err);
        }
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    if (sentForMatch > 0) pairsNotified += 1;
  }

  return { sent, skipped, pairsNotified };
}

async function startPlayoffRound(rawType, rawRoundKey, { deadline_at = null, send_sms = true, force = false } = {}, options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const type = normalizePlayoffType(rawType);
  const rk = toRoundKey(rawRoundKey);
  if (!type || !rk) {
    throw Object.assign(new Error("Noto'g'ri turnir yoki bosqich kaliti."), { statusCode: 400 });
  }

  const bracketRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  const season = String(bracketRow?.season || '1-Mavsum (2026)').trim();
  const roundsBefore = getPlayoffRoundsForBracket(type, season, database);
  const targetRound = roundsBefore.find((r) => r.round_key === rk);

  // Sequential warning check if previous stage has unfinished matches
  if (!force && targetRound && targetRound.previousRoundKey && targetRound.previousUnfinishedCount > 0) {
    const err = new Error(`${targetRound.previousLabel}da ${targetRound.previousUnfinishedCount} ta o‘yin tugamagan. Baribir boshlaysizmi?`);
    err.statusCode = 409;
    err.requiresConfirm = true;
    err.previousLabel = targetRound.previousLabel;
    err.unfinishedCount = targetRound.previousUnfinishedCount;
    throw err;
  }

  const normalizedDeadline = normalizeTashkentDeadlineInput(deadline_at) || targetRound?.deadline_at || null;

  database.prepare(`
    INSERT INTO playoff_rounds (tournament_type, season, round_key, status, deadline_at, started_at, completed_at)
    VALUES (?, ?, ?, 'open', ?, CURRENT_TIMESTAMP, NULL)
    ON CONFLICT(tournament_type, season, round_key) DO UPDATE SET
      status = 'open',
      deadline_at = COALESCE(excluded.deadline_at, playoff_rounds.deadline_at),
      started_at = COALESCE(playoff_rounds.started_at, CURRENT_TIMESTAMP),
      completed_at = NULL
  `).run(type, season, rk, normalizedDeadline);

  let smsResult = { sent: 0, skipped: 0, pairsNotified: 0 };
  if (send_sms !== false && (!skipSideEffects || options.telegramRef)) {
    smsResult = await sendPlayoffRoundSms(type, rk, { deadline_at: normalizedDeadline, mode: 'start' }, options);
  }

  if (!skipSideEffects) {
    scheduleNeonSync('playoff_round_start');
    try { broadcast({ type: 'playoffs_updated', playoffType: type }); } catch (e) {}
  }

  const rounds = getPlayoffRoundsForBracket(type, season, database);
  return {
    type,
    season,
    round_key: rk,
    round: rounds.find((r) => r.round_key === rk),
    rounds,
    sms: smsResult
  };
}

async function updatePlayoffRoundDeadline(rawType, rawRoundKey, { deadline_at = null, notify_players = false } = {}, options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const type = normalizePlayoffType(rawType);
  const rk = toRoundKey(rawRoundKey);
  if (!type || !rk) {
    throw Object.assign(new Error("Noto'g'ri turnir yoki bosqich kaliti."), { statusCode: 400 });
  }
  const normalizedDeadline = normalizeTashkentDeadlineInput(deadline_at);
  if (!normalizedDeadline) {
    throw Object.assign(new Error("Deadline vaqtini to'g'ri kiriting."), { statusCode: 400 });
  }

  const bracketRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  const season = String(bracketRow?.season || '1-Mavsum (2026)').trim();

  database.prepare(`
    INSERT INTO playoff_rounds (tournament_type, season, round_key, status, deadline_at, started_at)
    VALUES (?, ?, ?, 'open', ?, CURRENT_TIMESTAMP)
    ON CONFLICT(tournament_type, season, round_key) DO UPDATE SET
      deadline_at = excluded.deadline_at
  `).run(type, season, rk, normalizedDeadline);

  let smsResult = { sent: 0, skipped: 0, pairsNotified: 0 };
  if (notify_players && (!skipSideEffects || options.telegramRef)) {
    smsResult = await sendPlayoffRoundSms(type, rk, { deadline_at: normalizedDeadline, mode: 'deadline' }, options);
  }

  if (!skipSideEffects) {
    scheduleNeonSync('playoff_round_deadline');
    try { broadcast({ type: 'playoffs_updated', playoffType: type }); } catch (e) {}
  }

  const rounds = getPlayoffRoundsForBracket(type, season, database);
  return {
    type,
    season,
    round_key: rk,
    round: rounds.find((r) => r.round_key === rk),
    rounds,
    sms: smsResult
  };
}

function closePlayoffRound(rawType, rawRoundKey, options = {}) {
  const database = options.dbRef || db;
  const skipSideEffects = Boolean(options.skipSideEffects || options.dbRef);
  const type = normalizePlayoffType(rawType);
  const rk = toRoundKey(rawRoundKey);
  if (!type || !rk) {
    throw Object.assign(new Error("Noto'g'ri turnir yoki bosqich kaliti."), { statusCode: 400 });
  }

  const bracketRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  const season = String(bracketRow?.season || '1-Mavsum (2026)').trim();

  database.prepare(`
    INSERT INTO playoff_rounds (tournament_type, season, round_key, status)
    VALUES (?, ?, ?, 'locked')
    ON CONFLICT(tournament_type, season, round_key) DO UPDATE SET
      status = 'locked'
  `).run(type, season, rk);

  if (!skipSideEffects) {
    scheduleNeonSync('playoff_round_close');
    try { broadcast({ type: 'playoffs_updated', playoffType: type }); } catch (e) {}
  }

  const rounds = getPlayoffRoundsForBracket(type, season, database);
  return {
    type,
    season,
    round_key: rk,
    round: rounds.find((r) => r.round_key === rk),
    rounds
  };
}

module.exports = {
  R16_IDS,
  ROUND_KEYS,
  ROUND_KEY_LABELS,
  ROUND_KEY_SHORT,
  UEFA_4_LEAGUE_TEMPLATE,
  STAGE_LABELS_UZ,
  normalizePlayoffType,
  toRoundKey,
  toBracketStage,
  normalizeTashkentDeadlineInput,
  formatTashkentDeadline,
  isTbdSlot,
  isRealTeam,
  makeTbdSlot,
  getPlayoffBracket,
  getPlayoffRoundsForBracket,
  isPlayoffRoundLocked,
  getUserPlayoffParticipation,
  sendPlayoffRoundSms,
  startPlayoffRound,
  updatePlayoffRoundDeadline,
  closePlayoffRound,
  generatePlayoffBracket,
  syncCompletedLeaguesToBrackets,
  resetPlayoffBracket,
  advancePlayoffMatch,
  notifyResolvedPlayoffMatches,
  handlePlayoffFinalCompleted,
  submitPlayoffMatchResult,
  confirmPlayoffMatchResult,
  disputePlayoffMatchResult
};
