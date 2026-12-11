const express = require('express');
const router = express.Router();
const db = require('../db');
const { resolveClub } = require('../../data/clubs');

function enrichCupMatch(m) {
  const hc = resolveClub(m.home_club_id, m.home_club_name);
  const ac = resolveClub(m.away_club_id, m.away_club_name);
  return {
    id: m.id,
    cup_id: m.cup_id,
    stage: m.stage,
    group_name: m.group_name,
    match_order: m.match_order,
    home_participant_id: m.home_participant_id,
    away_participant_id: m.away_participant_id,
    home_player_name: m.home_player_name || 'TBD',
    away_player_name: m.away_player_name || 'TBD',
    home_club_id: hc ? hc.id : m.home_club_id,
    home_club_name: hc ? hc.name : (m.home_club_name || ''),
    home_club_logo: hc ? hc.logo : null,
    home_badge_color: hc ? hc.color : (m.home_badge_color || '#19c9ff'),
    away_club_id: ac ? ac.id : m.away_club_id,
    away_club_name: ac ? ac.name : (m.away_club_name || ''),
    away_club_logo: ac ? ac.logo : null,
    away_badge_color: ac ? ac.color : (m.away_badge_color || '#19c9ff'),
    home_score: m.home_score,
    away_score: m.away_score,
    status: m.status,
    updated_at: m.updated_at
  };
}

function buildGroupTables(groupMatches) {
  const groups = new Map();
  const ensureTeam = (gName, pId, name, clubName, clubLogo, color) => {
    if (!groups.has(gName)) groups.set(gName, new Map());
    const gMap = groups.get(gName);
    if (!gMap.has(pId)) {
      gMap.set(pId, {
        participant_id: pId,
        player_name: name,
        club_name: clubName,
        club_logo: clubLogo,
        club_badge_color: color,
        played: 0,
        won: 0,
        drawn: 0,
        lost: 0,
        goals_for: 0,
        goals_against: 0,
        goal_diff: 0,
        points: 0
      });
    }
    return gMap.get(pId);
  };

  for (const m of groupMatches) {
    const gName = m.group_name || 'A';
    const h = ensureTeam(gName, m.home_participant_id, m.home_player_name, m.home_club_name, m.home_club_logo, m.home_badge_color);
    const a = ensureTeam(gName, m.away_participant_id, m.away_player_name, m.away_club_name, m.away_club_logo, m.away_badge_color);
    if (m.status === 'finished' && m.home_score !== null && m.away_score !== null) {
      h.played += 1; a.played += 1;
      h.goals_for += m.home_score; h.goals_against += m.away_score;
      a.goals_for += m.away_score; a.goals_against += m.home_score;
      if (m.home_score > m.away_score) { h.won += 1; h.points += 3; a.lost += 1; }
      else if (m.home_score < m.away_score) { a.won += 1; a.points += 3; h.lost += 1; }
      else { h.drawn += 1; h.points += 1; a.drawn += 1; a.points += 1; }
    }
  }

  const result = {};
  for (const [gName, map] of groups.entries()) {
    const rows = Array.from(map.values()).map(r => ({ ...r, goal_diff: r.goals_for - r.goals_against }));
    rows.sort((x, y) => (y.points - x.points) || (y.goal_diff - x.goal_diff) || (y.goals_for - x.goals_for));
    result[gName] = rows.map((r, i) => ({ rank: i + 1, ...r }));
  }
  return result;
}

/**
 * GET /api/cups
 * Public endpoint returning active/latest Champions League ('ucl') and Challenge League ('challenge') data.
 * Never exposes telegram_id.
 */
router.get('/', (req, res) => {
  try {
    const ucl = db.prepare("SELECT * FROM cup_tournaments WHERE type = 'ucl' ORDER BY id DESC LIMIT 1").get();
    const challenge = db.prepare("SELECT * FROM cup_tournaments WHERE type = 'challenge' ORDER BY id DESC LIMIT 1").get();

    const loadCupPayload = (cup) => {
      if (!cup) return null;
      const rawMatches = db.prepare(`
        SELECT
          cm.*,
          h.player_name as home_player_name, h.club_id as home_club_id, h.club_name as home_club_name, h.club_badge_color as home_badge_color,
          a.player_name as away_player_name, a.club_id as away_club_id, a.club_name as away_club_name, a.club_badge_color as away_badge_color
        FROM cup_matches cm
        LEFT JOIN participants h ON cm.home_participant_id = h.id
        LEFT JOIN participants a ON cm.away_participant_id = a.id
        WHERE cm.cup_id = ?
        ORDER BY CASE cm.stage WHEN 'group' THEN 1 WHEN 'quarter' THEN 2 WHEN 'semi' THEN 3 WHEN 'final' THEN 4 ELSE 5 END, cm.group_name ASC, cm.match_order ASC, cm.id ASC
      `).all(cup.id);

      const matches = rawMatches.map(enrichCupMatch);
      const groupMatches = matches.filter(m => m.stage === 'group');
      const playoffMatches = matches.filter(m => m.stage !== 'group');

      return {
        ...cup,
        groups: buildGroupTables(groupMatches),
        groupMatches,
        playoffMatches,
        matches
      };
    };

    res.json({
      success: true,
      ucl: loadCupPayload(ucl),
      challenge: loadCupPayload(challenge)
    });
  } catch (err) {
    console.error('Kuboklarni olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Kubok ma‘lumotlarini yuklashda xatolik' });
  }
});

module.exports = router;
module.exports.buildGroupTables = buildGroupTables;
module.exports.enrichCupMatch = enrichCupMatch;
