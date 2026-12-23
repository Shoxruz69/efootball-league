/**
 * Hall of Champions ("Chempionlar zali") API Route
 * - GET /api/hall-of-champions
 * - Combines reigning_titles + titlesService metadata (including dynamic league_* support)
 * - Enriches champions with club logo/color & live standings stats via safe LEFT JOIN/lookup
 * - Aggregates season_archives grouped by season with defensive JSON parsing
 * - Public-safe: NEVER exposes raw telegram_id or VIP monetary prices
 * - Gracefully handles empty databases (HTTP 200 with empty arrays / nulls)
 */
const express = require('express');
const router = express.Router();
const db = require('../db');
const { TITLE_META } = require('../services/titlesService');
const { calculateStandings } = require('../services/fixtureGenerator');
const { resolveClub } = require('../../data/clubs');

const DEFAULT_LEAGUE_CODES = ['A', 'B', 'C', 'D'];

function getDynamicTitleMeta(titleKey) {
  const key = String(titleKey || '').trim();
  if (TITLE_META[key]) {
    return TITLE_META[key];
  }
  if (key.startsWith('league_')) {
    const code = key.slice('league_'.length).trim().toUpperCase() || 'X';
    const orderOffset = Math.max(0, code.charCodeAt(0) - 65);
    return {
      key,
      kind: 'league',
      leagueCode: code,
      order: 3 + orderOffset,
      emoji: '🥇',
      label: `${code} Liga Chempioni`,
      shortLabel: `${code} Liga`,
      vipTier: 'tournament',
      vipDurationDays: 45,
      vipRewardText: 'Yarim mavsum bepul VIP',
      grantsUclTicket: false
    };
  }
  return {
    key,
    kind: 'league',
    leagueCode: null,
    order: 99,
    emoji: '🥇',
    label: key || 'Chempion',
    shortLabel: key || 'Chempion',
    vipTier: 'tournament',
    vipDurationDays: 45,
    vipRewardText: 'Yarim mavsum bepul VIP',
    grantsUclTicket: false
  };
}

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed !== null && parsed !== undefined ? parsed : fallback;
  } catch (e) {
    return fallback;
  }
}

function cleanUsername(raw) {
  const val = String(raw || '').trim().replace(/^@+/, '');
  return val || null;
}

function normalizeSeasonPill(raw) {
  const s = String(raw || '').trim();
  if (!s) return '1-mavsum';
  return s;
}

/**
 * Build Hall of Champions payload from any SQLite db instance (prod db or test in-memory db).
 * Never throws on empty tables or malformed archive JSON.
 */
function buildHallOfChampionsData(dbRef = null) {
  const database = dbRef || db;

  // 1. Load leagues safely to discover active season & all division codes (supports 4, 6+ leagues dynamically)
  let leaguesRows = [];
  try {
    leaguesRows = database.prepare('SELECT id, code, name, season, status, current_round, total_rounds FROM leagues ORDER BY id ASC').all();
  } catch (e) {
    leaguesRows = [];
  }

  const leagueByCode = new Map();
  for (const lg of leaguesRows) {
    const code = String(lg.code || 'A').trim().toUpperCase();
    // Prefer non-completed or latest league per code
    const prev = leagueByCode.get(code);
    if (!prev || (prev.status === 'completed' && lg.status !== 'completed') || lg.id > prev.id) {
      leagueByCode.set(code, lg);
    }
  }

  // Determine current season label
  const activeLeague = leaguesRows.find(l => l.status !== 'completed') || leaguesRows[0] || null;
  let currentSeason = normalizeSeasonPill(activeLeague?.season || '1-Mavsum');

  // 2. Load reigning_titles joined safely with participants & leagues (never exposing telegram_id)
  let titleRows = [];
  try {
    titleRows = database.prepare(`
      SELECT
        rt.title_key,
        rt.telegram_id as rt_telegram_id,
        rt.participant_id as rt_participant_id,
        rt.club_name as rt_club_name,
        rt.player_name as rt_player_name,
        rt.season_label,
        rt.awarded_at,
        p.id as p_id,
        p.league_id as p_league_id,
        p.username as p_username,
        p.first_name as p_first_name,
        p.player_name as p_player_name,
        p.club_id as p_club_id,
        p.club_name as p_club_name,
        p.club_badge_color as p_club_badge_color,
        p.vip_type as p_vip_type,
        p.vip_expires_at as p_vip_expires_at,
        p.ucl_direct_qualified as p_ucl_direct_qualified,
        p.status as p_status,
        l.code as p_league_code,
        l.name as p_league_name
      FROM reigning_titles rt
      LEFT JOIN participants p ON p.id = rt.participant_id
      LEFT JOIN leagues l ON l.id = p.league_id
    `).all();
  } catch (e) {
    // Fallback if schema lacks optional columns in minimal DB
    try {
      titleRows = database.prepare('SELECT * FROM reigning_titles').all().map((r) => ({
        title_key: r.title_key,
        rt_telegram_id: r.telegram_id,
        rt_participant_id: r.participant_id,
        rt_club_name: r.club_name,
        rt_player_name: r.player_name,
        season_label: r.season_label,
        awarded_at: r.awarded_at
      }));
    } catch (err2) {
      titleRows = [];
    }
  }

  // Fallback participant lookup by telegram_id if participant_id didn't join
  const findParticipantByTg = (tgId) => {
    const clean = String(tgId || '').trim();
    if (!clean || clean.startsWith('vacant_') || clean.startsWith('seed_') || clean.startsWith('p_')) return null;
    try {
      return database.prepare(`
        SELECT p.id, p.league_id, p.username, p.first_name, p.player_name,
               p.club_id, p.club_name, p.club_badge_color, p.vip_type, p.vip_expires_at,
               p.ucl_direct_qualified, p.status,
               l.code as league_code, l.name as league_name
        FROM participants p
        LEFT JOIN leagues l ON l.id = p.league_id
        WHERE p.telegram_id = ? AND p.status != 'removed'
        ORDER BY CASE WHEN p.status = 'active' THEN 0 ELSE 1 END, p.id DESC
        LIMIT 1
      `).get(clean) || null;
    } catch (e) {
      return null;
    }
  };

  // Cache league standings computation per league_id
  const standingsCache = new Map();
  const getStandingsForLeague = (leagueId) => {
    const lid = Number(leagueId);
    if (!Number.isFinite(lid) || lid <= 0) return [];
    if (standingsCache.has(lid)) return standingsCache.get(lid);
    try {
      const parts = database.prepare(
        "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant', 'archived')"
      ).all(lid);
      const ms = database.prepare("SELECT * FROM matches WHERE league_id = ? AND status = 'finished'").all(lid);
      const st = calculateStandings(parts, ms);
      standingsCache.set(lid, st);
      return st;
    } catch (e) {
      standingsCache.set(lid, []);
      return [];
    }
  };

  const isVipActive = (vipType, vipExpiresAt) => {
    if (!vipType || vipType === 'none') return false;
    if (!vipExpiresAt) return true;
    const exp = new Date(vipExpiresAt).getTime();
    return Number.isFinite(exp) && exp > Date.now();
  };

  const enrichChampionRow = (row) => {
    if (!row) return null;
    const meta = getDynamicTitleMeta(row.title_key);
    let participant = row.p_id ? {
      id: row.p_id,
      league_id: row.p_league_id,
      username: row.p_username,
      first_name: row.p_first_name,
      player_name: row.p_player_name,
      club_id: row.p_club_id,
      club_name: row.p_club_name,
      club_badge_color: row.p_club_badge_color,
      vip_type: row.p_vip_type,
      vip_expires_at: row.p_vip_expires_at,
      ucl_direct_qualified: row.p_ucl_direct_qualified,
      status: row.p_status,
      league_code: row.p_league_code,
      league_name: row.p_league_name
    } : null;

    if (!participant && row.rt_telegram_id) {
      participant = findParticipantByTg(row.rt_telegram_id);
    }

    const clubName = String(row.rt_club_name || participant?.club_name || '').trim() || 'Klub';
    const clubMeta = resolveClub(participant?.club_id, clubName);
    const username = cleanUsername(participant?.username) ||
      (String(row.rt_player_name || '').startsWith('@') ? cleanUsername(row.rt_player_name) : null);
    const playerName = String(row.rt_player_name || participant?.player_name || participant?.first_name || (username ? `@${username}` : '')).trim();
    const participantId = participant?.id || (Number.isFinite(Number(row.rt_participant_id)) ? Number(row.rt_participant_id) : null);

    // Resolve live standings stats if participant belongs to a league
    let stats = null;
    if (participant && participant.league_id) {
      const leagueStandings = getStandingsForLeague(participant.league_id);
      const stRow = leagueStandings.find((s) => Number(s.participant_id || s.id) === Number(participant.id));
      if (stRow) {
        stats = {
          rank: Number(stRow.rank) || null,
          played: Number(stRow.played) || 0,
          won: Number(stRow.won) || 0,
          drawn: Number(stRow.drawn) || 0,
          lost: Number(stRow.lost) || 0,
          goals_for: Number(stRow.goals_for) || 0,
          goals_against: Number(stRow.goals_against) || 0,
          goal_diff: Number(stRow.goal_diff ?? ((Number(stRow.goals_for) || 0) - (Number(stRow.goals_against) || 0))),
          points: Number(stRow.points) || 0
        };
      }
    }

    const leagueCode = meta.leagueCode || (participant?.league_code ? String(participant.league_code).toUpperCase() : null);
    const leagueObj = leagueCode ? leagueByCode.get(leagueCode) : null;
    const seasonLabel = String(row.season_label || currentSeason || '1-Mavsum').trim();

    return {
      title_key: meta.key,
      kind: meta.kind,
      league_code: leagueCode,
      league_name: leagueObj?.name || (leagueCode ? `${leagueCode} Liga` : meta.shortLabel),
      label: meta.label,
      short_label: meta.shortLabel,
      participant_id: participantId,
      club_id: participant?.club_id || clubMeta?.id || null,
      club_name: clubName,
      club_logo: clubMeta?.logo || null,
      club_badge_color: participant?.club_badge_color || clubMeta?.color || '#19c9ff',
      club_short: clubMeta?.shortName || '',
      player_name: playerName,
      username,
      is_vip: isVipActive(participant?.vip_type, participant?.vip_expires_at),
      vip_reward_text: meta.vipRewardText || 'Yarim mavsum bepul VIP',
      grants_ucl_ticket: Boolean(meta.grantsUclTicket || Number(participant?.ucl_direct_qualified) === 1),
      season_label: seasonLabel,
      awarded_at: row.awarded_at || null,
      stats
    };
  };

  const titleByKey = new Map();
  for (const row of titleRows) {
    const key = String(row.title_key || '').trim();
    if (!key) continue;
    titleByKey.set(key, enrichChampionRow(row));
  }

  // If no active league had a season label, borrow from reigning titles
  if (!activeLeague?.season && titleByKey.size > 0) {
    const firstTitled = Array.from(titleByKey.values()).find(t => t && t.season_label);
    if (firstTitled) currentSeason = normalizeSeasonPill(firstTitled.season_label);
  }

  // Build ordered division codes: all default codes (A..D) + any DB leagues + any reigning_titles league_* keys
  const divisionCodeSet = new Set(DEFAULT_LEAGUE_CODES);
  for (const code of leagueByCode.keys()) {
    if (code) divisionCodeSet.add(code);
  }
  for (const key of titleByKey.keys()) {
    if (key.startsWith('league_')) {
      const c = key.slice('league_'.length).trim().toUpperCase();
      if (c) divisionCodeSet.add(c);
    }
  }

  const sortedDivisionCodes = Array.from(divisionCodeSet).sort((a, b) => a.localeCompare(b));
  const leaguesCurrent = sortedDivisionCodes.map((code) => {
    const tKey = `league_${code}`;
    const champ = titleByKey.get(tKey) || null;
    const lg = leagueByCode.get(code) || null;
    const leagueName = lg?.name || `${code} Liga`;
    if (champ) {
      return {
        ...champ,
        title_key: tKey,
        league_code: code,
        league_name: leagueName,
        is_pending: false
      };
    }
    return {
      title_key: tKey,
      kind: 'league',
      league_code: code,
      league_name: leagueName,
      label: `${code} Liga Chempioni`,
      short_label: `${code} Liga`,
      participant_id: null,
      club_id: null,
      club_name: null,
      club_logo: null,
      club_badge_color: '#19c9ff',
      club_short: '',
      player_name: null,
      username: null,
      is_vip: false,
      vip_reward_text: 'Yarim mavsum bepul VIP',
      grants_ucl_ticket: false,
      season_label: currentSeason,
      awarded_at: null,
      stats: null,
      is_pending: true
    };
  });

  // 3. Load season_archives grouped by season (safe JSON parsing, zero telegram_id exposure)
  let archiveRows = [];
  try {
    archiveRows = database.prepare(`
      SELECT id, league_id, league_name, season, total_rounds, winner_name, winner_club,
             standings_json, awards_json, completed_at
      FROM season_archives
      ORDER BY completed_at DESC, id DESC
    `).all();
  } catch (e) {
    archiveRows = [];
  }

  const seasonGroupsMap = new Map();
  for (const arch of archiveRows) {
    const seasonKey = String(arch.season || '1-Mavsum').trim();
    if (!seasonGroupsMap.has(seasonKey)) {
      seasonGroupsMap.set(seasonKey, {
        season: seasonKey,
        completed_at: arch.completed_at || null,
        winners: []
      });
    }
    const group = seasonGroupsMap.get(seasonKey);
    if (arch.completed_at && (!group.completed_at || String(arch.completed_at) > String(group.completed_at))) {
      group.completed_at = arch.completed_at;
    }

    const standings = safeJsonParse(arch.standings_json, []);
    const awards = safeJsonParse(arch.awards_json, null);

    const topStanding = Array.isArray(standings) && standings.length > 0 ? standings[0] : null;
    const winnerClub = String(arch.winner_club || topStanding?.club_name || '').trim() || 'Chempion';
    const winnerName = String(arch.winner_name || topStanding?.player_name || '').trim();
    const clubMeta = resolveClub(topStanding?.club_id, winnerClub);
    const username = cleanUsername(topStanding?.username) || (winnerName.startsWith('@') ? cleanUsername(winnerName) : null);

    // Infer division code from league_name (e.g. "A Liga" -> "A")
    const codeMatch = String(arch.league_name || '').trim().match(/^([A-Z])\s+Liga/i);
    const inferredCode = codeMatch ? codeMatch[1].toUpperCase() : null;

    const leagueWinnerStats = topStanding ? {
      rank: Number(topStanding.rank) || 1,
      played: Number(topStanding.played) || 0,
      won: Number(topStanding.won) || 0,
      drawn: Number(topStanding.drawn) || 0,
      lost: Number(topStanding.lost) || 0,
      goals_for: Number(topStanding.goals_for) || 0,
      goals_against: Number(topStanding.goals_against) || 0,
      goal_diff: Number(topStanding.goal_diff ?? ((Number(topStanding.goals_for) || 0) - (Number(topStanding.goals_against) || 0))),
      points: Number(topStanding.points) || 0
    } : null;

    group.winners.push({
      archive_id: arch.id,
      kind: 'league',
      title_key: inferredCode ? `league_${inferredCode}` : `archive_${arch.id}`,
      league_code: inferredCode,
      league_name: String(arch.league_name || 'Liga').trim(),
      label: `${String(arch.league_name || 'Liga').trim()} Chempioni`,
      club_id: topStanding?.club_id || clubMeta?.id || null,
      club_name: winnerClub,
      club_logo: clubMeta?.logo || null,
      club_badge_color: topStanding?.club_badge_color || clubMeta?.color || '#19c9ff',
      club_short: clubMeta?.shortName || '',
      player_name: winnerName,
      username,
      participant_id: Number.isFinite(Number(topStanding?.participant_id || topStanding?.id))
        ? Number(topStanding?.participant_id || topStanding?.id)
        : null,
      total_rounds: Number(arch.total_rounds) || 0,
      stats: leagueWinnerStats,
      completed_at: arch.completed_at || null
    });

    // Optional cup winners stored inside awards_json (if present in future seasons)
    if (awards && typeof awards === 'object') {
      const addCupWinner = (cupObj, kind, key, label) => {
        if (!cupObj || typeof cupObj !== 'object') return;
        const cClub = String(cupObj.club_name || cupObj.club || '').trim();
        const cPlayer = String(cupObj.player_name || cupObj.player || '').trim();
        if (!cClub && !cPlayer) return;
        // Avoid duplicates within the same season group
        if (group.winners.some(w => w.kind === kind)) return;
        const cMeta = resolveClub(cupObj.club_id, cClub);
        group.winners.push({
          archive_id: arch.id,
          kind,
          title_key: key,
          league_code: null,
          league_name: label,
          label,
          club_id: cupObj.club_id || cMeta?.id || null,
          club_name: cClub || cPlayer,
          club_logo: cMeta?.logo || null,
          club_badge_color: cupObj.club_badge_color || cMeta?.color || (kind === 'ucl' ? '#ffb703' : '#19c9ff'),
          club_short: cMeta?.shortName || '',
          player_name: cPlayer,
          username: cleanUsername(cupObj.username) || (cPlayer.startsWith('@') ? cleanUsername(cPlayer) : null),
          participant_id: Number.isFinite(Number(cupObj.participant_id)) ? Number(cupObj.participant_id) : null,
          total_rounds: Number(arch.total_rounds) || 0,
          stats: null,
          completed_at: arch.completed_at || null
        });
      };
      addCupWinner(awards.uclChampion || awards.ucl_champion, 'ucl', 'ucl', 'Chempionlar Ligasi');
      addCupWinner(awards.challengeChampion || awards.challenge_champion, 'challenge', 'challenge', 'Chellenj Liga');
    }
  }

  // Sort winners inside each archived season: ucl -> challenge -> league A..Z
  const kindOrder = { ucl: 0, challenge: 1, league: 2 };
  const history = Array.from(seasonGroupsMap.values()).map((grp) => {
    grp.winners.sort((a, b) => {
      const ka = kindOrder[a.kind] ?? 3;
      const kb = kindOrder[b.kind] ?? 3;
      if (ka !== kb) return ka - kb;
      return String(a.league_code || a.league_name || '').localeCompare(String(b.league_code || b.league_name || ''));
    });
    return grp;
  });

  return {
    success: true,
    current_season: currentSeason,
    current: {
      ucl: titleByKey.get('ucl') || null,
      challenge: titleByKey.get('challenge') || null,
      leagues: leaguesCurrent
    },
    history
  };
}

router.get('/', (req, res) => {
  try {
    const payload = buildHallOfChampionsData(db);
    return res.json(payload);
  } catch (err) {
    console.error('Hall of Champions endpoint error:', err);
    return res.json({
      success: true,
      current_season: '1-Mavsum',
      current: {
        ucl: null,
        challenge: null,
        leagues: DEFAULT_LEAGUE_CODES.map((code) => ({
          title_key: `league_${code}`,
          kind: 'league',
          league_code: code,
          league_name: `${code} Liga`,
          label: `${code} Liga Chempioni`,
          short_label: `${code} Liga`,
          participant_id: null,
          club_id: null,
          club_name: null,
          club_logo: null,
          club_badge_color: '#19c9ff',
          club_short: '',
          player_name: null,
          username: null,
          is_vip: false,
          vip_reward_text: 'Yarim mavsum bepul VIP',
          grants_ucl_ticket: false,
          season_label: '1-Mavsum',
          awarded_at: null,
          stats: null,
          is_pending: true
        }))
      },
      history: []
    });
  }
});

router.buildHallOfChampionsData = buildHallOfChampionsData;
module.exports = router;
