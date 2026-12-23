const db = require('../db');
const { CLUBS, resolveClub, getClubById } = require('../../data/clubs');

const VALID_CODES = ['A', 'B', 'C', 'D'];

function normalizeLeagueCode(raw) {
  if (!raw) return null;
  const up = String(raw).trim().toUpperCase().replace(/\s*LIGA$/i, '');
  return VALID_CODES.includes(up) ? up : null;
}

/**
 * Resolve an active (or latest) league by code ('A'|'B'|'C'|'D') or numeric id.
 * Falls back to 'A' Liga if unspecified.
 */
function resolveLeague(codeOrId = null) {
  if (codeOrId !== null && codeOrId !== undefined && codeOrId !== '') {
    const code = normalizeLeagueCode(codeOrId);
    if (code) {
      let l = db.prepare(
        "SELECT * FROM leagues WHERE UPPER(COALESCE(code, 'A')) = ? AND status != 'completed' ORDER BY id DESC LIMIT 1"
      ).get(code);
      if (!l) {
        l = db.prepare(
          "SELECT * FROM leagues WHERE UPPER(COALESCE(code, 'A')) = ? ORDER BY id DESC LIMIT 1"
        ).get(code);
      }
      if (l) return l;
    }

    const numId = parseInt(codeOrId, 10);
    if (Number.isFinite(numId)) {
      const byId = db.prepare('SELECT * FROM leagues WHERE id = ?').get(numId);
      if (byId) return byId;
    }
  }

  let leagueA = db.prepare(
    "SELECT * FROM leagues WHERE UPPER(COALESCE(code, 'A')) = 'A' AND status != 'completed' ORDER BY id DESC LIMIT 1"
  ).get();
  if (!leagueA) {
    leagueA = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id ASC LIMIT 1").get();
  }
  if (!leagueA) {
    leagueA = db.prepare('SELECT * FROM leagues ORDER BY id DESC LIMIT 1').get();
  }
  return leagueA || null;
}

/**
 * List all 4 current divisions (A, B, C, D) in order with participant & match counts.
 */
function listActiveDivisions() {
  return VALID_CODES.map((code) => {
    const league = resolveLeague(code);
    if (!league) return null;
    const activeCount = db.prepare(
      "SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')"
    ).get(league.id).count;
    const vacantCount = db.prepare(
      "SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'vacant'"
    ).get(league.id).count;
    const waitlistCount = db.prepare(
      "SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'waitlist'"
    ).get(league.id).count;
    const totalMatches = db.prepare(
      'SELECT COUNT(*) as count FROM matches WHERE league_id = ?'
    ).get(league.id).count;
    const finishedMatches = db.prepare(
      "SELECT COUNT(*) as count FROM matches WHERE league_id = ? AND status = 'finished'"
    ).get(league.id).count;

    return {
      id: league.id,
      code: (league.code || code).toUpperCase(),
      label: `${(league.code || code).toUpperCase()} Liga`,
      name: league.name,
      season: league.season,
      status: league.status,
      is_completed: league.status === 'completed',
      participant_limit: league.participant_limit,
      current_round: league.current_round || 1,
      total_rounds: league.total_rounds || 1,
      registration_open: league.status !== 'completed' && league.registration_open !== 0,
      paid_entry_enabled: league.paid_entry_enabled === 1,
      match_duration: league.match_duration || 10,
      round_deadline_at: league.round_deadline_at || null,
      active_count: activeCount,
      free_slots: league.status === 'completed' ? 0 : Math.max(0, (league.participant_limit || 10) - activeCount),
      vacant_count: league.status === 'completed' ? 0 : vacantCount,
      waitlist_count: waitlistCount,
      total_matches: totalMatches,
      finished_matches: finishedMatches
    };
  }).filter(Boolean);
}

/**
 * Check whether a participant currently has active VIP privileges.
 */
function isParticipantVip(participant) {
  if (!participant) return false;
  if (participant.vip_type === 'permanent') {
    if (!participant.vip_expires_at) return true;
    return new Date(participant.vip_expires_at).getTime() > Date.now();
  }
  if (participant.vip_type === 'tournament') {
    if (!participant.vip_expires_at) return true;
    return new Date(participant.vip_expires_at).getTime() > Date.now();
  }
  return false;
}

/**
 * Check if a Telegram user has active VIP in ANY active league (or permanent VIP).
 */
function getUserVipStatus(telegramId) {
  if (!telegramId) return { isVip: false, vipType: 'none', vipExpiresAt: null };
  const rows = db.prepare(`
    SELECT vip_type, vip_expires_at FROM participants
    WHERE telegram_id = ? AND status != 'removed' AND vip_type != 'none'
    ORDER BY CASE vip_type WHEN 'permanent' THEN 0 ELSE 1 END, id DESC
  `).all(String(telegramId));

  for (const r of rows) {
    if (isParticipantVip(r)) {
      return {
        isVip: true,
        vipType: r.vip_type,
        vipExpiresAt: r.vip_expires_at || null
      };
    }
  }
  return { isVip: false, vipType: 'none', vipExpiresAt: null };
}

/**
 * Enrich a participant or standing row with club logo, shortName, color, and VIP status.
 */
function enrichClubFields(obj) {
  if (!obj) return obj;
  const club = resolveClub(obj.club_id, obj.club_name);
  const isVip = isParticipantVip(obj);
  return {
    ...obj,
    club_id: club ? club.id : (obj.club_id || null),
    club_name: club ? club.name : (obj.club_name || ''),
    club_short: club ? club.shortName : (obj.club_name ? String(obj.club_name).slice(0, 3).toUpperCase() : ''),
    club_league: club ? club.league : '',
    club_logo: club ? club.logo : null,
    club_badge_color: club ? club.color : (obj.club_badge_color || '#19c9ff'),
    is_vip: isVip,
    vip_type: isVip ? (obj.vip_type || 'none') : 'none'
  };
}

/**
 * Find whether a club is currently held by an ACTIVE participant in ANY active division (A, B, C, D).
 * Participants with status = 'withdrawn' or 'removed' do NOT lock clubs globally.
 */
function findGlobalClubHolder(clubId, excludeParticipantId = null) {
  if (!clubId) return null;
  const cleanClubId = String(clubId).trim().toLowerCase();
  const row = excludeParticipantId
    ? db.prepare(`
        SELECT p.id as participant_id, p.league_id, p.player_name, p.username,
               UPPER(COALESCE(l.code, 'A')) as league_code
        FROM participants p
        JOIN leagues l ON p.league_id = l.id
        WHERE p.status IN ('active', 'vacant')
          AND l.status != 'completed'
          AND LOWER(TRIM(COALESCE(p.club_id, ''))) = ?
          AND p.id != ?
        LIMIT 1
      `).get(cleanClubId, excludeParticipantId)
    : db.prepare(`
        SELECT p.id as participant_id, p.league_id, p.player_name, p.username,
               UPPER(COALESCE(l.code, 'A')) as league_code
        FROM participants p
        JOIN leagues l ON p.league_id = l.id
        WHERE p.status IN ('active', 'vacant')
          AND l.status != 'completed'
          AND LOWER(TRIM(COALESCE(p.club_id, ''))) = ?
        LIMIT 1
      `).get(cleanClubId);

  return row || null;
}

/**
 * Return all 52 clubs with GLOBAL taken status across all active leagues A, B, C, D (NEVER exposes telegram_id).
 * Withdrawn and removed participants do NOT lock clubs.
 */
function getClubsAvailability(_leagueId) {
  const activePlayers = db.prepare(`
    SELECT p.id, p.player_name, p.username, p.club_id, p.club_name, p.status,
           UPPER(COALESCE(l.code, 'A')) as league_code
    FROM participants p
    JOIN leagues l ON p.league_id = l.id
    WHERE p.status IN ('active', 'vacant') AND l.status != 'completed'
  `).all();

  const takenMap = new Map();
  for (const p of activePlayers) {
    const club = resolveClub(p.club_id, p.club_name);
    if (club && !takenMap.has(club.id)) {
      takenMap.set(club.id, {
        participant_id: p.id,
        player_name: p.player_name,
        username: p.username || null,
        league_code: p.league_code || 'A'
      });
    }
  }

  return CLUBS.map(c => {
    const holder = takenMap.get(c.id) || null;
    return {
      id: c.id,
      name: c.name,
      city: c.city || null,
      shortName: c.shortName,
      category: c.category || 'Boshqa',
      league: c.league,
      country: c.country,
      color: c.color,
      logo: c.logo,
      is_taken: Boolean(holder),
      taken_by_name: holder ? holder.player_name : null,
      taken_in_league: holder ? holder.league_code : null,
      taken_badge_text: holder ? `BAND (${holder.league_code} Liga)` : null,
      taken_by_participant_id: holder ? holder.participant_id : null
    };
  });
}

/**
 * Find the active participant record for a Telegram user (preferring requested leagueCode, else any active league).
 */
function findUserParticipant(telegramId, preferredCode = null) {
  if (!telegramId) return null;
  const tg = String(telegramId);

  if (preferredCode) {
    const prefLeague = resolveLeague(preferredCode);
    if (prefLeague) {
      const inPref = db.prepare(`
        SELECT p.*, l.code as league_code, l.name as league_name
        FROM participants p
        JOIN leagues l ON p.league_id = l.id
        WHERE p.league_id = ? AND p.telegram_id = ? AND p.status NOT IN ('removed', 'vacant')
        LIMIT 1
      `).get(prefLeague.id, tg);
      if (inPref) return enrichClubFields(inPref);
    }
  }

  const anyActive = db.prepare(`
    SELECT p.*, l.code as league_code, l.name as league_name, l.status as league_status
    FROM participants p
    JOIN leagues l ON p.league_id = l.id
    WHERE p.telegram_id = ? AND p.status NOT IN ('removed', 'vacant', 'archived') AND l.status != 'completed'
    ORDER BY CASE p.status WHEN 'active' THEN 0 ELSE 1 END, p.id DESC
    LIMIT 1
  `).get(tg);

  if (anyActive) return enrichClubFields(anyActive);

  // Also recognize current-season players whose division finished (e.g. completed B Liga)
  // so they stay logged in as current-season participants and do NOT see "Turnirga qo'shilish".
  const inCompletedCurrent = db.prepare(`
    SELECT p.*, l.code as league_code, l.name as league_name, l.status as league_status
    FROM participants p
    JOIN leagues l ON p.league_id = l.id
    WHERE p.telegram_id = ?
      AND p.status IN ('active', 'withdrawn')
      AND l.status = 'completed'
      AND l.id IN (
        SELECT MAX(id) FROM leagues GROUP BY UPPER(COALESCE(code, 'A'))
      )
    ORDER BY CASE p.status WHEN 'active' THEN 0 ELSE 1 END, p.id DESC
    LIMIT 1
  `).get(tg);

  return inCompletedCurrent ? enrichClubFields(inCompletedCurrent) : null;
}

module.exports = {
  VALID_CODES,
  normalizeLeagueCode,
  resolveLeague,
  listActiveDivisions,
  isParticipantVip,
  getUserVipStatus,
  enrichClubFields,
  findGlobalClubHolder,
  getClubsAvailability,
  findUserParticipant,
  getClubById
};
