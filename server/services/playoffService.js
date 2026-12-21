const db = require('../db');
const { resolveClub } = require('../../data/clubs');
const { calculateStandings } = require('./fixtureGenerator');
const { scheduleNeonSync } = require('./neonSync');
const { broadcast } = require('./websocket');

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
    winner_side: null, // 'home' | 'away'
    winner: null,
    status: 'pending' // 'pending' | 'waiting_qualifier' | 'ready' | 'finished' | 'bye' | 'empty'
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

  const m = parsed.matches || createSkeletonMatches();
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
    targetMatch.winner_side = null;
    targetMatch.winner = null;
    targetMatch.status = (isRealTeam(targetMatch.home) && isRealTeam(targetMatch.away)) ? 'ready' : 'pending';
    const nextOfNext = NEXT_SLOT_MAP[targetMatch.id];
    if (nextOfNext && nextOfNext.nextId !== 'CHAMPION') {
      clearDownstreamIfChanged(matches, targetMatch.id, nextOfNext.side, null);
    }
  } else if (isRealTeam(targetMatch.home) && isRealTeam(targetMatch.away) && targetMatch.status === 'pending') {
    targetMatch.status = 'ready';
  }
}

function advancePlayoffMatch(rawType, { match_id, winner_side, winner_participant_id, home_score, away_score }, options = {}) {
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
  if (!resolvedSide && winner_participant_id) {
    if (match.home && String(match.home.participant_id) === String(winner_participant_id)) resolvedSide = 'home';
    else if (match.away && String(match.away.participant_id) === String(winner_participant_id)) resolvedSide = 'away';
  }

  const hScore = (home_score !== undefined && home_score !== null && home_score !== '') ? parseInt(home_score, 10) : null;
  const aScore = (away_score !== undefined && away_score !== null && away_score !== '') ? parseInt(away_score, 10) : null;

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

  match.home_score = Number.isFinite(hScore) && hScore >= 0 ? hScore : null;
  match.away_score = Number.isFinite(aScore) && aScore >= 0 ? aScore : null;
  match.winner_side = resolvedSide;
  match.winner = winnerTeam;
  match.status = 'finished';

  let champion = row.champion_json ? JSON.parse(row.champion_json) : null;
  let status = 'active';

  const next = NEXT_SLOT_MAP[match_id];
  if (next && next.nextId === 'CHAMPION') {
    champion = winnerTeam;
    status = 'completed';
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

  if (!skipSideEffects) {
    scheduleNeonSync('playoff_brackets_advance');
  }

  const updatedRow = database.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return {
    bracket: formatBracketResponse(updatedRow, type),
    winner: winnerTeam,
    nextStage: next?.nextId || null
  };
}

module.exports = {
  R16_IDS,
  UEFA_4_LEAGUE_TEMPLATE,
  normalizePlayoffType,
  isTbdSlot,
  isRealTeam,
  makeTbdSlot,
  getPlayoffBracket,
  generatePlayoffBracket,
  syncCompletedLeaguesToBrackets,
  resetPlayoffBracket,
  advancePlayoffMatch
};
