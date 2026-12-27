const express = require('express');
const router = express.Router();
const db = require('../db');
const { CLUB_CATEGORIES, CLUB_LEAGUES, resolveClub } = require('../../data/clubs');
const { calculateStandings } = require('../services/fixtureGenerator');
const { attachTitlesToStandings } = require('../services/titlesService');
const { parseRoundLocks, isRoundLockedForLeague } = require('../services/roundManager');
const {
  resolveLeague,
  listActiveDivisions,
  getClubsAvailability,
  findUserParticipant,
  getUserVipStatus
} = require('../services/leagueHelper');

function formatMatchRow(m, league, isAdmin) {
  let stats = null;
  let liveState = null;
  try { if (m.stats_json) stats = JSON.parse(m.stats_json); } catch (e) {}
  try { if (m.live_state_json) liveState = JSON.parse(m.live_state_json); } catch (e) {}

  const homeClub = resolveClub(m.home_club_id, m.home_club_name);
  const awayClub = resolveClub(m.away_club_id, m.away_club_name);

  const cleanHomeU = m.home_username ? String(m.home_username).trim().replace(/^@+/, '') : '';
  const cleanAwayU = m.away_username ? String(m.away_username).trim().replace(/^@+/, '') : '';
  const cleanHomeId = m.home_telegram_id !== undefined && m.home_telegram_id !== null ? String(m.home_telegram_id).trim() : '';
  const cleanAwayId = m.away_telegram_id !== undefined && m.away_telegram_id !== null ? String(m.away_telegram_id).trim() : '';

  const homeTelegramLink = cleanHomeU
    ? `https://t.me/${cleanHomeU}`
    : (/^\d+$/.test(cleanHomeId) ? `tg://user?id=${cleanHomeId}` : null);
  const awayTelegramLink = cleanAwayU
    ? `https://t.me/${cleanAwayU}`
    : (/^\d+$/.test(cleanAwayId) ? `tg://user?id=${cleanAwayId}` : null);

  const { home_telegram_id, away_telegram_id, ...safeMatch } = m;
  return {
    ...safeMatch,
    ...(isAdmin ? { home_telegram_id, away_telegram_id } : {}),
    home_username: cleanHomeU || null,
    home_telegram_link: homeTelegramLink,
    home_can_ping: /^\d+$/.test(cleanHomeId),
    home_club_id: homeClub ? homeClub.id : (m.home_club_id || null),
    home_club_name: homeClub ? homeClub.name : (m.home_club_name || ''),
    home_club_short: homeClub ? homeClub.shortName : '',
    home_club_logo: homeClub ? homeClub.logo : null,
    home_badge_color: homeClub ? homeClub.color : (m.home_badge_color || '#19c9ff'),
    away_username: cleanAwayU || null,
    away_telegram_link: awayTelegramLink,
    away_can_ping: /^\d+$/.test(cleanAwayId),
    away_club_id: awayClub ? awayClub.id : (m.away_club_id || null),
    away_club_name: awayClub ? awayClub.name : (m.away_club_name || ''),
    away_club_short: awayClub ? awayClub.shortName : '',
    away_club_logo: awayClub ? awayClub.logo : null,
    away_badge_color: awayClub ? awayClub.color : (m.away_badge_color || '#19c9ff'),
    home_postpone_req: Number(m.home_postpone_req) ? 1 : 0,
    away_postpone_req: Number(m.away_postpone_req) ? 1 : 0,
    isLocked: isRoundLockedForLeague(league, m.round),
    stats,
    live_state: liveState
  };
}

/**
 * GET /api/leagues
 * Lists all 4 leagues (A, B, C, D) + current authenticated user's league code if registered.
 */
router.get('/', (req, res) => {
  try {
    const leagues = listActiveDivisions();
    let userLeagueCode = null;
    if (req.isAuthenticated && req.telegramUser?.id && !req.isAdminSession) {
      const me = findUserParticipant(req.telegramUser.id);
      if (me && me.league_code) {
        userLeagueCode = String(me.league_code).toUpperCase();
      }
    }
    res.json({
      success: true,
      snowEnabled: db.getSnowEnabled(),
      leagues,
      userLeagueCode
    });
  } catch (err) {
    console.error('Ligalarni olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Ligalarni yuklashda xatolik' });
  }
});

/**
 * GET /api/leagues/:code/clubs
 * Returns all 32 clubs with is_taken & taken_by_name for this league (NEVER exposes telegram_id).
 */
router.get('/:code/clubs', (req, res) => {
  try {
    const league = resolveLeague(req.params.code);
    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }
    const clubs = getClubsAvailability(league.id);
    const takenCount = clubs.filter(c => c.is_taken).length;

    res.json({
      success: true,
      league: {
        id: league.id,
        code: (league.code || 'A').toUpperCase(),
        name: league.name,
        season: league.season,
        participant_limit: league.participant_limit,
        registration_open: league.registration_open !== 0,
        paid_entry_enabled: league.paid_entry_enabled === 1
      },
      categoriesList: CLUB_CATEGORIES,
      leaguesList: CLUB_LEAGUES,
      total: clubs.length,
      takenCount,
      freeCount: clubs.length - takenCount,
      clubs
    });
  } catch (err) {
    console.error('Klublarni olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Klublarni yuklashda xatolik' });
  }
});

/**
 * GET /api/leagues/:code/standings
 * Returns standings with club logos, VIP badges, ChL (1-4) & Challenge (5-8) zones (NEVER exposes telegram_id).
 */
router.get('/:code/standings', (req, res) => {
  try {
    const league = resolveLeague(req.params.code);
    if (!league) {
      return res.json({ success: true, standings: [], league: null });
    }

    const participants = db.prepare(
      "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')"
    ).all(league.id);
    const matches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(league.id);

    const standings = attachTitlesToStandings(calculateStandings(participants, matches))
      .map(({ telegram_id, ...safeRow }) => ({
        ...safeRow,
        zone: safeRow.rank <= 4 ? 'ucl' : (safeRow.rank <= 8 ? 'challenge' : 'normal')
      }));

    res.json({
      success: true,
      league: {
        id: league.id,
        code: (league.code || 'A').toUpperCase(),
        name: league.name,
        season: league.season,
        status: league.status,
        participant_limit: league.participant_limit,
        current_round: league.current_round || 1,
        total_rounds: league.total_rounds || 1,
        registration_open: league.registration_open !== 0,
        paid_entry_enabled: league.paid_entry_enabled === 1,
        match_duration: league.match_duration || 10,
        round_deadline_at: league.round_deadline_at || null
      },
      standings
    });
  } catch (err) {
    console.error('Liga jadvalini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Jadvalni yuklashda xatolik' });
  }
});

/**
 * GET /api/leagues/:code/scorers (To'purarlar / Eng sermahsul klublar)
 * Public endpoint sorted by goals_for DESC (NEVER exposes telegram_id).
 */
router.get('/:code/scorers', (req, res) => {
  try {
    const league = resolveLeague(req.params.code);
    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }

    const participants = db.prepare(
      "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')"
    ).all(league.id);
    const matches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(league.id);
    const standings = calculateStandings(participants, matches);

    const scorers = [...standings]
      .sort((a, b) => (b.goals_for - a.goals_for) || (b.goal_diff - a.goal_diff) || (b.points - a.points))
      .map((s, idx) => ({
        rank: idx + 1,
        participant_id: s.participant_id,
        player_name: s.player_name,
        username: s.username || null,
        club_id: s.club_id,
        club_name: s.club_name,
        club_logo: s.club_logo,
        club_badge_color: s.club_badge_color,
        is_vip: Boolean(s.is_vip),
        played: s.played || 0,
        goals_for: s.goals_for || 0,
        goals_against: s.goals_against || 0,
        goal_diff: s.goal_diff || 0,
        avg_goals: s.played > 0 ? Number((s.goals_for / s.played).toFixed(2)) : 0
      }));

    res.json({
      success: true,
      league: {
        id: league.id,
        code: (league.code || 'A').toUpperCase(),
        name: league.name,
        season: league.season
      },
      scorers
    });
  } catch (err) {
    console.error("To'purarlarni olishda xatolik:", err);
    res.status(500).json({ success: false, message: "To'purarlar jadvalini yuklashda xatolik" });
  }
});

/**
 * GET /api/leagues/:code/contacts (Lichkalar)
 * Lists all active clubs & Telegram @username links in this league (NEVER exposes telegram_id).
 */
router.get('/:code/contacts', (req, res) => {
  try {
    const league = resolveLeague(req.params.code);
    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }

    const participants = db.prepare(
      "SELECT * FROM participants WHERE league_id = ? AND status = 'active'"
    ).all(league.id);
    const matches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(league.id);
    const standings = calculateStandings(participants, matches);

    const contacts = standings.map(s => {
      const cleanU = s.username ? String(s.username).trim().replace(/^@+/, '') : '';
      const cleanId = s.telegram_id !== undefined && s.telegram_id !== null ? String(s.telegram_id).trim() : '';
      const hasNumericTgId = /^\d+$/.test(cleanId);
      const tgLink = cleanU
        ? `https://t.me/${cleanU}`
        : (hasNumericTgId ? `tg://user?id=${cleanId}` : null);
      return {
        participant_id: s.participant_id,
        rank: s.rank,
        points: s.points,
        player_name: s.player_name,
        username: cleanU || null,
        telegram_link: tgLink,
        has_telegram_id: hasNumericTgId,
        can_ping: hasNumericTgId,
        club_id: s.club_id,
        club_name: s.club_name,
        club_logo: s.club_logo,
        club_badge_color: s.club_badge_color,
        is_vip: Boolean(s.is_vip),
        vip_type: s.vip_type || 'none'
      };
    });

    res.json({
      success: true,
      league: {
        id: league.id,
        code: (league.code || 'A').toUpperCase(),
        name: league.name,
        season: league.season
      },
      contacts
    });
  } catch (err) {
    console.error('Lichkalarni olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Lichkalarni yuklashda xatolik' });
  }
});

/**
 * GET /api/leagues/:code/matches
 * STRICT VISIBILITY ENFORCEMENT:
 * - Admin: sees all matches across all rounds of this league.
 * - Regular player: backend filters strictly to ONLY their own single match in current_round!
 *   Other matches and future rounds are NEVER returned in the API response to non-admins.
 */
router.get('/:code/matches', (req, res) => {
  try {
    const league = resolveLeague(req.params.code);
    if (!league) {
      return res.json({ success: true, matches: [], rounds: [], currentRound: 1, totalRounds: 1 });
    }

    const curRound = league.current_round || 1;
    const roundLocks = parseRoundLocks(league);

    const baseSelect = `
      SELECT
        m.*,
        h.player_name as home_player_name,
        h.club_id as home_club_id,
        h.club_name as home_club_name,
        h.club_badge_color as home_badge_color,
        h.avatar_url as home_avatar_url,
        h.username as home_username,
        h.status as home_status,
        h.telegram_id as home_telegram_id,
        a.player_name as away_player_name,
        a.club_id as away_club_id,
        a.club_name as away_club_name,
        a.club_badge_color as away_badge_color,
        a.avatar_url as away_avatar_url,
        a.username as away_username,
        a.status as away_status,
        a.telegram_id as away_telegram_id
      FROM matches m
      LEFT JOIN participants h ON m.home_participant_id = h.id
      LEFT JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ?
    `;

    // ADMIN: Full access to all rounds and matches
    if (req.isAdmin) {
      const { round, status } = req.query;
      let query = baseSelect;
      const params = [league.id];
      if (round) {
        query += ' AND m.round = ?';
        params.push(parseInt(round, 10));
      }
      if (status) {
        query += ' AND m.status = ?';
        params.push(status);
      }
      query += ' ORDER BY m.round ASC, m.id ASC';

      const rows = db.prepare(query).all(...params);
      const rounds = db.prepare('SELECT DISTINCT round FROM matches WHERE league_id = ? ORDER BY round ASC').all(league.id).map(r => r.round);
      const roundsInfo = rounds.map(r => ({
        round: r,
        isCurrent: r === curRound,
        isCompleted: r < curRound,
        isLocked: isRoundLockedForLeague(league, r)
      }));

      const postponedRows = rows.filter(m => m.status === 'postponed');
      return res.json({
        success: true,
        leagueId: league.id,
        leagueCode: (league.code || 'A').toUpperCase(),
        restrictedView: false,
        currentRound: curRound,
        totalRounds: league.total_rounds || 1,
        roundDeadlineAt: league.round_deadline_at || null,
        roundLocks,
        rounds,
        roundsInfo,
        matches: rows.map(m => formatMatchRow(m, league, true)),
        postponedMatches: postponedRows.map(m => formatMatchRow(m, league, true))
      });
    }

    // NON-ADMIN: Strictly current_round AND own match only!
    const telegramId = req.isAuthenticated ? String(req.telegramUser?.id || '') : '';
    const vipInfo = getUserVipStatus(telegramId);

    if (!telegramId) {
      return res.json({
        success: true,
        leagueId: league.id,
        leagueCode: (league.code || 'A').toUpperCase(),
        restrictedView: true,
        isVip: false,
        currentRound: curRound,
        totalRounds: league.total_rounds || 1,
        roundDeadlineAt: league.round_deadline_at || null,
        rounds: [curRound],
        roundsInfo: [{ round: curRound, isCurrent: true, isCompleted: false, isLocked: isRoundLockedForLeague(league, curRound) }],
        matches: [],
        notice: "Joriy turdagi o‘yiningizni ko‘rish uchun Telegram orqali kirib ro‘yxatdan o‘ting."
      });
    }

    const myParticipant = db.prepare(
      "SELECT * FROM participants WHERE league_id = ? AND telegram_id = ? AND status = 'active' LIMIT 1"
    ).get(league.id, telegramId);

    if (!myParticipant) {
      return res.json({
        success: true,
        leagueId: league.id,
        leagueCode: (league.code || 'A').toUpperCase(),
        restrictedView: true,
        isVip: vipInfo.isVip,
        currentRound: curRound,
        totalRounds: league.total_rounds || 1,
        roundDeadlineAt: league.round_deadline_at || null,
        rounds: [curRound],
        roundsInfo: [{ round: curRound, isCurrent: true, isCompleted: false, isLocked: isRoundLockedForLeague(league, curRound) }],
        matches: [],
        notice: "Siz ushbu liga ishtirokchisi emassiz. Boshqa o‘yinlar natijalarini rasmiy kanalda ko‘rishingiz mumkin."
      });
    }

    const ownCurrentMatches = db.prepare(`
      ${baseSelect}
      AND m.round = ?
      AND (m.home_participant_id = ? OR m.away_participant_id = ?)
      ORDER BY m.id ASC
      LIMIT 1
    `).all(league.id, curRound, myParticipant.id, myParticipant.id);

    const ownPostponedMatches = db.prepare(`
      ${baseSelect}
      AND m.status = 'postponed'
      AND (m.home_participant_id = ? OR m.away_participant_id = ?)
      ORDER BY m.round DESC, m.id ASC
    `).all(league.id, myParticipant.id, myParticipant.id);

    const hasSchedule = db.prepare('SELECT COUNT(*) as c FROM matches WHERE league_id = ?').get(league.id).c > 0;
    const isByeRound = hasSchedule && ownCurrentMatches.length === 0;

    return res.json({
      success: true,
      leagueId: league.id,
      leagueCode: (league.code || 'A').toUpperCase(),
      restrictedView: true,
      isVip: vipInfo.isVip,
      vipType: vipInfo.vipType,
      currentRound: curRound,
      totalRounds: league.total_rounds || 1,
      roundDeadlineAt: league.round_deadline_at || null,
      hasSchedule,
      isByeRound,
      rounds: hasSchedule ? [curRound] : [],
      roundsInfo: hasSchedule ? [{ round: curRound, isCurrent: true, isCompleted: false, isLocked: isRoundLockedForLeague(league, curRound) }] : [],
      matches: ownCurrentMatches.map(m => formatMatchRow(m, league, false)),
      postponedMatches: ownPostponedMatches.map(m => formatMatchRow(m, league, false)),
      notice: isByeRound
        ? `${curRound}-turda siz dam olasiz (BYE). Keyingi tur ochilishini kuting.`
        : "Faqat joriy turdagi o‘z uchrashuvingiz ko‘rsatilmoqda. Boshqa natijalar rasmiy kanalda e‘lon qilinadi."
    });
  } catch (err) {
    console.error('Liga o‘yinlarini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'O‘yinlarni yuklashda xatolik' });
  }
});

module.exports = router;
module.exports.formatMatchRow = formatMatchRow;
