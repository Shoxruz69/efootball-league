const db = require('../db');
const { resolveClub } = require('../../data/clubs');
const { calculateStandings } = require('./fixtureGenerator');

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

function makeTeamSlot(standingRow, leagueCode) {
  const club = resolveClub(standingRow.club_id, standingRow.club_name);
  const cleanU = standingRow.username ? String(standingRow.username).trim().replace(/^@+/, '') : null;
  const displayName = standingRow.player_name || (cleanU ? `@${cleanU}` : 'O‘yinchi');
  return {
    participant_id: standingRow.participant_id || standingRow.id,
    club_id: club ? club.id : (standingRow.club_id || null),
    club_name: club ? club.name : (standingRow.club_name || displayName),
    club_short: club ? club.shortName : (displayName.slice(0, 3).toUpperCase()),
    club_logo: club ? club.logo : (standingRow.club_logo || null),
    club_badge_color: club ? club.color : (standingRow.club_badge_color || '#19c9ff'),
    player_name: displayName,
    username: cleanU,
    telegram_link: buildTelegramLink(cleanU, standingRow.telegram_id),
    league_code: (leagueCode || 'A').toUpperCase()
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
    status: 'pending' // 'pending' | 'ready' | 'finished' | 'bye' | 'empty'
  };
}

function createSkeletonMatches() {
  const matches = {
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
  return matches;
}

function autoResolveByes(matches) {
  // Pass 1: R16 BYEs & Empty slots
  for (const id of ['L_R16_1', 'L_R16_2', 'L_R16_3', 'L_R16_4', 'R_R16_1', 'R_R16_2', 'R_R16_3', 'R_R16_4']) {
    const m = matches[id];
    const next = NEXT_SLOT_MAP[id];
    if (m.home && m.away) {
      m.status = 'ready';
    } else if (m.home && !m.away) {
      m.status = 'bye';
      m.winner_side = 'home';
      m.winner = m.home;
      matches[next.nextId][next.side] = m.home;
    } else if (!m.home && m.away) {
      m.status = 'bye';
      m.winner_side = 'away';
      m.winner = m.away;
      matches[next.nextId][next.side] = m.away;
    } else {
      m.status = 'empty';
    }
  }

  // Pass 2: QF BYEs (only when one feeder is 'empty' and the other already advanced a team)
  for (const id of ['L_QF_1', 'L_QF_2', 'R_QF_1', 'R_QF_2']) {
    const m = matches[id];
    const [f1, f2] = FEEDERS_MAP[id];
    const f1Empty = matches[f1].status === 'empty';
    const f2Empty = matches[f2].status === 'empty';
    const next = NEXT_SLOT_MAP[id];

    if (m.home && m.away) {
      m.status = 'ready';
    } else if (m.home && f2Empty) {
      m.status = 'bye';
      m.winner_side = 'home';
      m.winner = m.home;
      matches[next.nextId][next.side] = m.home;
    } else if (m.away && f1Empty) {
      m.status = 'bye';
      m.winner_side = 'away';
      m.winner = m.away;
      matches[next.nextId][next.side] = m.away;
    } else if (f1Empty && f2Empty) {
      m.status = 'empty';
    }
  }

  // Pass 3: SF BYEs (e.g. if only 2 teams total)
  for (const id of ['L_SF_1', 'R_SF_1']) {
    const m = matches[id];
    const [f1, f2] = FEEDERS_MAP[id];
    const f1Empty = matches[f1].status === 'empty';
    const f2Empty = matches[f2].status === 'empty';
    const next = NEXT_SLOT_MAP[id];

    if (m.home && m.away) {
      m.status = 'ready';
    } else if (m.home && f2Empty) {
      m.status = 'bye';
      m.winner_side = 'home';
      m.winner = m.home;
      matches[next.nextId][next.side] = m.home;
    } else if (m.away && f1Empty) {
      m.status = 'bye';
      m.winner_side = 'away';
      m.winner = m.away;
      matches[next.nextId][next.side] = m.away;
    }
  }

  if (matches.FINAL_1.home && matches.FINAL_1.away) {
    matches.FINAL_1.status = 'ready';
  }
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

function getPlayoffBracket(rawType) {
  const type = normalizePlayoffType(rawType);
  if (!type) return null;
  const row = db.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return formatBracketResponse(row, type);
}

function generatePlayoffBracket(rawType) {
  const type = normalizePlayoffType(rawType);
  if (!type) {
    throw Object.assign(new Error("Pley-off turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak."), { statusCode: 400 });
  }

  const divisions = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY code ASC, id ASC").all();
  const minRank = type === 'CHALLENGE' ? 5 : 1;
  const maxRank = type === 'CHALLENGE' ? 8 : 4;

  const qualifiers = [];
  for (const div of divisions) {
    const active = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'active'").all(div.id);
    const ms = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(div.id);
    const standings = calculateStandings(active, ms);
    const slice = standings.filter(s => s.rank >= minRank && s.rank <= maxRank);
    for (const s of slice) {
      qualifiers.push(makeTeamSlot(s, div.code || 'A'));
    }
  }

  if (qualifiers.length < 2) {
    const needed = type === 'CHALLENGE' ? '5–8-o‘rinlarda kamida 2 ta jamoa' : 'Top 1–4 o‘rinlarda kamida 2 ta jamoa';
    throw Object.assign(new Error(`Setka tuzish uchun ligalarda ${needed} bo‘lishi kerak (hozir: ${qualifiers.length}).`), { statusCode: 400 });
  }

  const picked = shuffleArray(qualifiers).slice(0, 16);
  const matches = createSkeletonMatches();

  // Balanced seeding order so 2, 4, 8, or 16 teams always fill symmetrically across Left & Right paths
  const seedSlots = [
    ['L_R16_1', 'home'],
    ['R_R16_1', 'home'],
    ['L_R16_3', 'home'],
    ['R_R16_3', 'home'],
    ['L_R16_2', 'home'],
    ['R_R16_2', 'home'],
    ['L_R16_4', 'home'],
    ['R_R16_4', 'home'],
    ['L_R16_1', 'away'],
    ['R_R16_1', 'away'],
    ['L_R16_3', 'away'],
    ['R_R16_3', 'away'],
    ['L_R16_2', 'away'],
    ['R_R16_2', 'away'],
    ['L_R16_4', 'away'],
    ['R_R16_4', 'away']
  ];

  picked.forEach((team, idx) => {
    const [mId, side] = seedSlots[idx];
    matches[mId][side] = team;
  });

  autoResolveByes(matches);

  const seasonName = divisions[0]?.season || '1-Mavsum (2026)';
  const payloadJson = JSON.stringify({ matches, teamsCount: picked.length });

  db.prepare(`
    INSERT INTO playoff_brackets (type, season, status, bracket_json, champion_json, created_at, updated_at)
    VALUES (?, ?, 'active', ?, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(type) DO UPDATE SET
      season = excluded.season,
      status = 'active',
      bracket_json = excluded.bracket_json,
      champion_json = NULL,
      updated_at = CURRENT_TIMESTAMP
  `).run(type, seasonName, payloadJson);

  const row = db.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return {
    bracket: formatBracketResponse(row, type),
    teamsCount: picked.length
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
    targetMatch.status = (targetMatch.home && targetMatch.away) ? 'ready' : 'pending';
    const nextOfNext = NEXT_SLOT_MAP[targetMatch.id];
    if (nextOfNext && nextOfNext.nextId !== 'CHAMPION') {
      clearDownstreamIfChanged(matches, targetMatch.id, nextOfNext.side, null);
    }
  } else if (targetMatch.home && targetMatch.away && targetMatch.status === 'pending') {
    targetMatch.status = 'ready';
  }
}

function advancePlayoffMatch(rawType, { match_id, winner_side, winner_participant_id, home_score, away_score }) {
  const type = normalizePlayoffType(rawType);
  if (!type) {
    throw Object.assign(new Error("Noto'g'ri pley-off turi."), { statusCode: 400 });
  }

  const row = db.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  if (!row) {
    throw Object.assign(new Error('Avval pley-off setkasini yarating.'), { statusCode: 404 });
  }

  const parsed = JSON.parse(row.bracket_json || '{}');
  const matches = parsed.matches;
  const match = matches?.[match_id];
  if (!match) {
    throw Object.assign(new Error('Juftlik topilmadi.'), { statusCode: 404 });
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
  if (!winnerTeam) {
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
      status = 'active';
    }
  }

  db.prepare(`
    UPDATE playoff_brackets
    SET status = ?, bracket_json = ?, champion_json = ?, updated_at = CURRENT_TIMESTAMP
    WHERE type = ?
  `).run(status, JSON.stringify({ ...parsed, matches }), champion ? JSON.stringify(champion) : null, type);

  const updatedRow = db.prepare('SELECT * FROM playoff_brackets WHERE type = ?').get(type);
  return {
    bracket: formatBracketResponse(updatedRow, type),
    winner: winnerTeam,
    nextStage: next?.nextId || null
  };
}

module.exports = {
  normalizePlayoffType,
  getPlayoffBracket,
  generatePlayoffBracket,
  advancePlayoffMatch
};
