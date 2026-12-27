const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const { broadcast, broadcastMatchEvent } = require('../services/websocket');
const { createAdminSession, destroyAdminSession } = require('../middleware/auth');
const { generateRoundRobinFixtures, generateSingleRoundFixtures, calculateStandings } = require('../services/fixtureGenerator');
const { parseRoundLocks, isRoundLockedForLeague, settleWithdrawnMatchesInRound, checkAndAdvanceRound } = require('../services/roundManager');
const { sendTelegramNotification, notifyTitleAwarded, getBotInstance, escapeHtml, createAppButton } = require('../services/botNotifier');
const { getSubscriptionSettings, setSubscriptionSettings, diagnoseSubscriptionAccess } = require('../services/subscriptionService');
const { t, getUserLang } = require('../services/i18n');
const { getPaymentConfig, approvePaymentRequest, rejectPaymentRequest } = require('../services/paymentService');
const { resolveLeague, listActiveDivisions, enrichClubFields, findGlobalClubHolder, getClubsAvailability } = require('../services/leagueHelper');
const {
  computeDefaultDeadline,
  notifyNewRoundOpened,
  notifyLeagueDrawGenerated,
  notifyCupDraw,
  notifyPlayoffBracketDraw,
  deletePlayoffDrawMessages,
  notifyPlayoffDrawCancelled,
  notifySeasonCompleted,
  notifyTechnicalLoss,
  notifyAdminPostponedMatch
} = require('../services/notificationsService');
const { getClubById, resolveClub, CLUBS, CLUB_CATEGORIES } = require('../../data/clubs');
const { buildGroupTables, enrichCupMatch } = require('./cups');
const {
  normalizePlayoffType,
  getPlayoffBracket,
  getPlayoffRoundsForBracket,
  startPlayoffRound,
  updatePlayoffRoundDeadline,
  closePlayoffRound,
  generatePlayoffBracket,
  advancePlayoffMatch,
  resetPlayoffBracket,
  syncCompletedLeaguesToBrackets,
  notifyResolvedPlayoffMatches
} = require('../services/playoffService');
const {
  CURRENT_PASS_SEASON,
  listSeasonPasses,
  grantSeasonPass,
  deleteSeasonPass
} = require('../services/seasonPassService');
const { listReigningTitles, awardReigningTitle } = require('../services/titlesService');
const { runAiHealthCheck, collectHealthSnapshot } = require('../services/healthMonitorService');
const {
  runDailyAiLearning,
  getLearningOverview,
  addKnowledgeFact,
  deactivateKnowledgeFact
} = require('../services/aiLearningService');
const {
  getLeagueSlotDiagnostics,
  replaceLeagueSlot,
  replaceLeagueSlotByUsername,
  autoInheritOrphanedSlot,
  vacateLeagueSlot
} = require('../services/slotService');
const { scheduleNeonSync } = require('../services/neonSync');
const { getPremiereConfig, savePremiereConfig } = require('../services/premiereService');

// 1. Web Admin Login Endpoint (Password Authentication)
router.post('/login', (req, res) => {
  try {
    const { password } = req.body;
    if (!password || typeof password !== 'string') {
      return res.status(400).json({ success: false, message: 'Admin paroli kiritilmadi.' });
    }

    const submittedBuf = Buffer.from(password);
    const expectedBuf = Buffer.from(config.adminPassword);

    let match = false;
    if (submittedBuf.length === expectedBuf.length) {
      match = crypto.timingSafeEqual(submittedBuf, expectedBuf);
    }

    if (!match) {
      return res.status(401).json({ success: false, message: 'Noto‘g‘ri admin paroli.' });
    }

    // Create secure server-side session token
    const token = createAdminSession();

    // Set secure HttpOnly cookie (add Secure flag on HTTPS)
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader(
      'Set-Cookie',
      `admin_session=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=86400${isHttps ? '; Secure' : ''}`
    );

    res.json({
      success: true,
      token,
      message: 'Muvaffaqiyatli avtorizatsiyadan o‘tildi.'
    });
  } catch (err) {
    console.error('Admin login error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Check Admin Authentication Status
router.get('/auth/check', (req, res) => {
  res.json({
    success: true,
    isAdmin: Boolean(req.isAdmin),
    isSession: Boolean(req.isAdminSession)
  });
});

// 3. Web Admin Logout Endpoint
router.post('/logout', (req, res) => {
  if (req.adminToken) {
    destroyAdminSession(req.adminToken);
  }
  res.setHeader('Set-Cookie', 'admin_session=; HttpOnly; Path=/; Max-Age=0');
  res.json({ success: true, message: 'Tizimdan chiqildi.' });
});

// -----------------------------------------------------------------------------
// STRICT SERVER-SIDE PROTECTION: ALL BELOW ROUTES REQUIRE req.isAdmin === true
// -----------------------------------------------------------------------------
router.use((req, res, next) => {
  if (!req.isAdmin) {
    return res.status(403).json({
      success: false,
      message: 'Ruxsat berilmagan. Ushbu amal faqat tasdiqlangan liga adminlari uchun.'
    });
  }
  next();
});

// 4. Consolidated Admin Overview (supports ?league=A|B|C|D)
router.get('/overview', (req, res) => {
  try {
    const requestedCode = req.query.league || req.query.code || 'A';
    const divisions = listActiveDivisions();
    const league = resolveLeague(requestedCode);
    if (!league) {
      return res.json({
        success: true,
        divisions,
        league: null,
        active: [],
        waitlist: [],
        standings: [],
        matches: [],
        roundsInfo: [],
        disputes: [],
        payments: [],
        pendingPaymentsCount: 0,
        postpones: [],
        puskasPending: [],
        cups: { ucl: null, challenge: null },
        clubs: [],
        slotDiagnostics: { orphanedSlots: [], unassignedPlayers: [], activePlayers: [] }
      });
    }

    const active = db.prepare(`
      SELECT id, telegram_id, username, first_name, player_name,
             club_id, club_name, club_badge_color, avatar_url,
             vip_type, vip_expires_at, tech_losses, penalty_points, club_locked, vacated_at, ucl_direct_qualified, status,
             base_played, base_won, base_drawn, base_lost, base_gf, base_ga, base_points,
             registered_at
      FROM participants
      WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')
      ORDER BY CASE status WHEN 'vacant' THEN 1 WHEN 'withdrawn' THEN 2 ELSE 0 END, registered_at ASC
    `).all(league.id).map(enrichClubFields);

    const waitlist = db.prepare(`
      SELECT id, telegram_id, username, first_name, player_name,
             club_id, club_name, club_badge_color, vip_type, vip_expires_at,
             waitlist_order, registered_at
      FROM participants
      WHERE league_id = ? AND status = 'waitlist'
      ORDER BY waitlist_order ASC
    `).all(league.id).map(enrichClubFields);

    const matches = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_player_name, h.username as home_username, h.club_id as home_club_id, h.club_name as home_club_name, h.club_badge_color as home_badge_color, h.status as home_status,
        a.player_name as away_player_name, a.username as away_username, a.club_id as away_club_id, a.club_name as away_club_name, a.club_badge_color as away_badge_color, a.status as away_status
      FROM matches m
      LEFT JOIN participants h ON m.home_participant_id = h.id
      LEFT JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ?
      ORDER BY m.round ASC, m.id ASC
    `).all(league.id).map(m => {
      const hc = resolveClub(m.home_club_id, m.home_club_name);
      const ac = resolveClub(m.away_club_id, m.away_club_name);
      return {
        ...m,
        home_club_logo: m.home_status === 'withdrawn' ? null : (hc ? hc.logo : null),
        home_badge_color: hc ? hc.color : (m.home_badge_color || '#19c9ff'),
        away_club_logo: m.away_status === 'withdrawn' ? null : (ac ? ac.logo : null),
        away_badge_color: ac ? ac.color : (m.away_badge_color || '#19c9ff')
      };
    });

    const standings = calculateStandings(active, matches);
    const roundLocks = parseRoundLocks(league);
    const roundSet = new Set(matches.map(m => m.round));
    const maxRound = Math.max(league.total_rounds || 0, ...Array.from(roundSet), 0);
    const roundsInfo = [];
    for (let r = 1; r <= maxRound; r++) {
      const rMatches = matches.filter(m => m.round === r);
      const finishedCount = rMatches.filter(m => m.status === 'finished' || m.status === 'cancelled' || m.status === 'postponed').length;
      const postponedCount = rMatches.filter(m => m.status === 'postponed').length;
      const disputedCount = rMatches.filter(m => m.status === 'disputed').length;
      const withdrawnPending = rMatches.filter(
        m => m.status === 'scheduled' && (m.home_status === 'withdrawn' || m.away_status === 'withdrawn')
      ).length;
      roundsInfo.push({
        round: r,
        isCurrent: r === (league.current_round || 1),
        isLocked: isRoundLockedForLeague(league, r),
        totalMatches: rMatches.length,
        finishedMatches: finishedCount,
        postponedMatches: postponedCount,
        disputedMatches: disputedCount,
        withdrawnPending
      });
    }

    const disputes = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_name, h.club_name as home_club, h.vip_type as home_vip_type, h.vip_expires_at as home_vip_expires_at,
        a.player_name as away_name, a.club_name as away_club, a.vip_type as away_vip_type, a.vip_expires_at as away_vip_expires_at
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ? AND m.status = 'disputed'
      ORDER BY CASE WHEN h.vip_type != 'none' OR a.vip_type != 'none' THEN 0 ELSE 1 END, m.updated_at DESC
    `).all(league.id).map(d => {
      const homeVip = d.home_vip_type === 'permanent' || (d.home_vip_type === 'tournament' && (!d.home_vip_expires_at || new Date(d.home_vip_expires_at).getTime() > Date.now()));
      const awayVip = d.away_vip_type === 'permanent' || (d.away_vip_type === 'tournament' && (!d.away_vip_expires_at || new Date(d.away_vip_expires_at).getTime() > Date.now()));
      return {
        ...d,
        home_is_vip: homeVip,
        away_is_vip: awayVip,
        has_vip: homeVip || awayVip
      };
    }).sort((a, b) => Number(b.has_vip) - Number(a.has_vip));

    const payments = db.prepare(`
      SELECT pr.*, l.code as league_code, l.name as league_name
      FROM payment_requests pr
      LEFT JOIN leagues l ON pr.league_id = l.id
      ORDER BY CASE pr.status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, pr.id DESC
      LIMIT 100
    `).all();
    const pendingPaymentsCount = payments.filter(p => p.status === 'pending').length;

    const postpones = db.prepare(`
      SELECT pr.*, m.round, l.code as league_code,
             h.player_name as home_name, h.club_name as home_club,
             a.player_name as away_name, a.club_name as away_club,
             reqp.player_name as requester_name,
             reqp.vip_type as requester_vip_type,
             reqp.vip_expires_at as requester_vip_expires_at
      FROM postpone_requests pr
      JOIN matches m ON pr.match_id = m.id
      JOIN leagues l ON pr.league_id = l.id
      LEFT JOIN participants h ON m.home_participant_id = h.id
      LEFT JOIN participants a ON m.away_participant_id = a.id
      LEFT JOIN participants reqp ON pr.participant_id = reqp.id
      ORDER BY
        CASE pr.status WHEN 'pending' THEN 0 ELSE 1 END,
        CASE WHEN reqp.vip_type IS NOT NULL AND reqp.vip_type != 'none' THEN 0 ELSE 1 END,
        pr.id DESC
      LIMIT 50
    `).all().map(pr => {
      const isVipReq = pr.requester_vip_type === 'permanent' || (pr.requester_vip_type === 'tournament' && (!pr.requester_vip_expires_at || new Date(pr.requester_vip_expires_at).getTime() > Date.now()));
      return {
        ...pr,
        requester_is_vip: isVipReq
      };
    });

    const allActiveParticipants = db.prepare(`
      SELECT p.id, p.league_id, UPPER(COALESCE(l.code, 'A')) as league_code, l.name as league_name,
             p.telegram_id, p.username, p.player_name, p.club_id, p.club_name,
             p.vip_type, p.vip_expires_at, p.ucl_direct_qualified
      FROM participants p
      JOIN leagues l ON p.league_id = l.id
      WHERE p.status = 'active' AND l.status != 'completed'
      ORDER BY UPPER(COALESCE(l.code, 'A')) ASC, p.club_name ASC, p.player_name ASC
    `).all();
    const reigningTitles = listReigningTitles({ includeTelegramId: true });

    const puskasPending = db.prepare(`
      SELECT * FROM puskas_goals
      ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC
      LIMIT 40
    `).all();

    const loadCup = (type) => {
      const cup = db.prepare('SELECT * FROM cup_tournaments WHERE type = ? ORDER BY id DESC LIMIT 1').get(type);
      if (!cup) return null;
      const raw = db.prepare(`
        SELECT cm.*,
               h.player_name as home_player_name, h.club_id as home_club_id, h.club_name as home_club_name, h.club_badge_color as home_badge_color,
               a.player_name as away_player_name, a.club_id as away_club_id, a.club_name as away_club_name, a.club_badge_color as away_badge_color
        FROM cup_matches cm
        LEFT JOIN participants h ON cm.home_participant_id = h.id
        LEFT JOIN participants a ON cm.away_participant_id = a.id
        WHERE cm.cup_id = ?
        ORDER BY CASE cm.stage WHEN 'group' THEN 1 WHEN 'quarter' THEN 2 WHEN 'semi' THEN 3 WHEN 'final' THEN 4 ELSE 5 END, cm.group_name ASC, cm.match_order ASC
      `).all(cup.id).map(enrichCupMatch);
      return { ...cup, matches: raw, groups: buildGroupTables(raw.filter(x => x.stage === 'group')) };
    };

    const paymentCfg = getPaymentConfig(league);
    const rulesText = db.getRulesText();
    const waitingRoomLimit = db.getWaitingRoomLimit();
    const waitingRoomRows = db.prepare(`
      SELECT id, telegram_id, username, first_name, favorite_club, status, created_at
      FROM waiting_room
      WHERE status = 'waiting'
      ORDER BY id ASC
    `).all().map((row, idx) => ({ ...row, position: idx + 1 }));

    res.json({
      success: true,
      rules_text: rulesText,
      divisions,
      league: {
        ...league,
        rules: rulesText,
        code: (league.code || 'A').toUpperCase(),
        paid_entry_enabled: league.paid_entry_enabled === 1,
        match_duration: league.match_duration || 10,
        entry_fee_uzs: paymentCfg.entry_fee_uzs,
        entry_fee_kgs: paymentCfg.entry_fee_kgs,
        uzs_card_number: paymentCfg.uzs_card_number,
        uzs_card_owner: paymentCfg.uzs_card_owner,
        kgs_card_number: paymentCfg.kgs_card_number,
        kgs_card_owner: paymentCfg.kgs_card_owner,
        registration_open: league.registration_open !== 0,
        round_completed: Number(league.round_completed) === 1,
        roundLocks
      },
      notificationSettings: db.getNotificationSettings(),
      snowEnabled: db.getSnowEnabled(),
      subscriptionSettings: getSubscriptionSettings(),
      premiere: getPremiereConfig(),
      waitingRoom: {
        limit: waitingRoomLimit,
        count: waitingRoomRows.length,
        entries: waitingRoomRows
      },
      active,
      waitlist,
      standings,
      matches,
      roundsInfo,
      disputes,
      postponedMatches: matches.filter(m => m.status === 'postponed' || (m.status === 'scheduled' && (Number(m.home_postpone_req) === 1 || Number(m.away_postpone_req) === 1))),
      payments,
      pendingPaymentsCount,
      postpones,
      pendingPostponesCount: postpones.filter(p => p.status === 'pending').length,
      puskasPending,
      pendingPuskasCount: puskasPending.filter(g => g.status === 'pending').length,
      cups: {
        ucl: loadCup('ucl'),
        challenge: loadCup('challenge')
      },
      clubs: getClubsAvailability(league.id),
      clubCategories: CLUB_CATEGORIES,
      slotDiagnostics: getLeagueSlotDiagnostics(league.id),
      reigningTitles,
      allActiveParticipants,
      seasonPasses: listSeasonPasses(CURRENT_PASS_SEASON)
    });
  } catch (err) {
    console.error('Admin overview xatoligi:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4a-2. League Slot Diagnostics (orphaned match slots & active players with 0 unplayed matches)
router.get('/slots', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const requestedCode = req.query.league || req.query.code || 'A';
    const league = resolveLeague(requestedCode);
    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }
    const diag = getLeagueSlotDiagnostics(league.id);
    res.json({
      success: true,
      leagueId: league.id,
      leagueCode: (league.code || 'A').toUpperCase(),
      ...diag
    });
  } catch (err) {
    console.error('Slot diagnostikasi xatoligi:', err);
    res.status(500).json({ success: false, message: 'Slot ma‘lumotlarini yuklashda xatolik: ' + err.message });
  }
});

// 4a-3. Manual 1-Click Replace Orphaned/Leaving Match Slot (Admin only, supports @username + optional clubName OR legacy newPlayerId)
router.post('/replace-slot', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Ruxsat berilmagan. Ushbu amal faqat adminlar uchun.'
      });
    }

    const body = req.body || {};
    const leagueInput = body.league || body.league_code || body.league_id || req.query.league || 'A';
    const oldPlayerId = body.oldPlayerId ?? body.old_player_id;
    const newPlayerId = body.newPlayerId ?? body.new_player_id;
    const newUsername = String(body.newUsername ?? body.new_username ?? '').trim();
    const newClubName = String(body.newClubName ?? body.new_club_name ?? '').trim();
    const includeCompleted = Boolean(body.includeCompleted ?? body.include_completed ?? false);

    const league = resolveLeague(leagueInput);
    if (!league) {
      return res.status(404).json({ success: false, message: 'Tanlangan liga topilmadi.' });
    }

    const result = newUsername
      ? replaceLeagueSlotByUsername(league.id, oldPlayerId, newUsername, { newClubName, includeCompleted })
      : replaceLeagueSlot(league.id, oldPlayerId, newPlayerId, { includeCompleted });
    const leagueCode = (league.code || 'A').toUpperCase();

    broadcast({ type: 'participants_updated', leagueId: league.id, leagueCode });
    broadcast({ type: 'standings_updated', leagueId: league.id, leagueCode });
    broadcast({ type: 'match_event', leagueId: league.id, leagueCode, reason: 'slot_replaced' });
    if (result.createdNewParticipant) {
      broadcast({ type: 'waitlist_updated' });
    }

    const oldLabel = result.oldSlot?.club_name || result.oldSlot?.player_name || `#${result.oldPlayerId}`;
    const newLabel = result.newPlayer?.club_name
      ? `${result.newPlayer.club_name} (${result.newPlayer.player_name})`
      : result.newPlayer?.player_name || `#${result.newPlayerId}`;

    res.json({
      ...result,
      leagueCode,
      message: result.replacedMatchesCount > 0
        ? `${leagueCode} Liga: ${oldLabel} → ${newLabel} (${result.replacedMatchesCount} ta ${includeCompleted ? '' : "o'ynalmagan "}o'yin o'tkazildi)!`
        : `${oldLabel} → ${newLabel}: o'tkazish uchun o'ynalmagan o'yin topilmadi.`
    });
  } catch (err) {
    console.error('Slot almashtirishda xatolik:', err);
    const statusCode = err.statusCode || 500;
    res.status(statusCode).json({ success: false, message: err.message || 'Slot almashtirishda xatolik.' });
  }
});

// 4a-4. Vacate an active participant's slot in-place (Admin only, preserves id, club, stats & matches)
router.post('/vacate-slot', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Ruxsat berilmagan. Ushbu amal faqat adminlar uchun.'
      });
    }

    const body = req.body || {};
    const participantId = body.participantId ?? body.participant_id;
    const leagueCode = body.leagueCode ?? body.league_code ?? body.league ?? null;

    const result = vacateLeagueSlot(participantId, leagueCode);
    scheduleNeonSync('vacate_slot');

    broadcast({ type: 'participants_updated', leagueId: result.league.id, leagueCode: result.league.code });
    broadcast({ type: 'standings_updated', leagueId: result.league.id, leagueCode: result.league.code });
    broadcast({ type: 'match_event', leagueId: result.league.id, leagueCode: result.league.code, reason: 'slot_vacated' });

    const clubLabel = result.slot?.club_name || `#${result.slot?.id}`;
    res.json({
      ...result,
      message: `${result.league.code} Liga: ${clubLabel} (${result.previousPlayerName}) sloti bo'shatildi! Endi yangi o'yinchi o'zi egallashi mumkin.`
    });
  } catch (err) {
    console.error('Slotni bo‘shatishda xatolik:', err);
    res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || "Slotni bo'shatishda xatolik."
    });
  }
});

// 4b. Get all participants with Telegram IDs (Admin-only)
router.get('/participants', (req, res) => {
  try {
    const league = db.prepare("SELECT id FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    if (!league) {
      return res.json({ success: true, active: [], waitlist: [], slots: { total: 0, waitlist: 0 } });
    }

    const active = db.prepare(`
      SELECT id, telegram_id, username, first_name, player_name, club_name, club_badge_color, avatar_url, club_locked, vacated_at, status, registered_at
      FROM participants
      WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')
      ORDER BY registered_at ASC
    `).all(league.id);

    const waitlist = db.prepare(`
      SELECT id, telegram_id, username, first_name, player_name, club_name, club_badge_color, waitlist_order, registered_at
      FROM participants
      WHERE league_id = ? AND status = 'waitlist'
      ORDER BY waitlist_order ASC
    `).all(league.id);

    res.json({
      success: true,
      active,
      waitlist,
      slots: {
        total: active.length,
        waitlist: waitlist.length
      }
    });
  } catch (err) {
    console.error('Admin ishtirokchilarni olishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Get all disputed matches
router.get('/disputes', (req, res) => {
  try {
    const disputes = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_name, h.club_name as home_club,
        a.player_name as away_name, a.club_name as away_club
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.status = 'disputed'
      ORDER BY m.updated_at DESC
    `).all();

    res.json({ success: true, disputes });
  } catch (err) {
    console.error('Nizoli o‘yinlarni olishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Resolve a disputed match
router.post('/resolve-dispute/:id', (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    const { action, home_score, away_score } = req.body; // action: 'finish' or 'reset'

    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    if (action === 'finish') {
      const h = parseInt(home_score, 10);
      const a = parseInt(away_score, 10);

      if (isNaN(h) || isNaN(a) || h < 0 || a < 0) {
        return res.status(400).json({ success: false, message: 'Hisob to‘g‘ri kiritilishi shart.' });
      }

      db.prepare(`
        UPDATE matches
        SET home_score = ?,
            away_score = ?,
            status = 'finished',
            home_confirmed = 1,
            away_confirmed = 1,
            dispute_reason = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(h, a, matchId);

      // If admin upheld the originally uploaded score, penalize the disputer's Trust Score (-10)
      try {
        if (
          match.uploader_participant_id &&
          match.home_score !== null &&
          match.away_score !== null &&
          Number(match.home_score) === h &&
          Number(match.away_score) === a
        ) {
          const disputerId = Number(match.uploader_participant_id) === Number(match.home_participant_id)
            ? match.away_participant_id
            : match.home_participant_id;
          const { updateTrustScore } = require('../services/aiAnalyticsService');
          updateTrustScore(disputerId, -10, 'unjustified_dispute');
        }
      } catch (e) {}

      broadcast({ type: 'standings_updated', leagueId: match.league_id });
      checkAndAdvanceRound(match.league_id);
      res.json({ success: true, message: `Nizo hal qilindi: ${h} - ${a} hisobi rasman tasdiqlandi.` });

    } else if (action === 'reset') {
      db.prepare(`
        UPDATE matches
        SET home_score = NULL,
            away_score = NULL,
            status = 'scheduled',
            screenshot_url = NULL,
            stats_json = NULL,
            ai_summary = NULL,
            home_confirmed = 0,
            away_confirmed = 0,
            dispute_reason = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(matchId);

      broadcast({ type: 'match_reset', matchId });
      res.json({ success: true, message: 'Uchrashuv qayta o‘ynash uchun tiklandi.' });
    } else {
      res.status(400).json({ success: false, message: 'Noma‘lum amal.' });
    }
  } catch (err) {
    console.error('Nizoni hal qilishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Trigger draw / generate Berger schedule with arbitrary rounds_count (1..30)
router.post('/draw', (req, res) => {
  try {
    const league = resolveLeague(req.body?.league_code || req.body?.league_id || req.query.league || 'A');
    if (!league || league.status === 'completed') {
      return res.status(400).json({ success: false, message: 'Faol liga mavjud emas.' });
    }

    const {
      rounds_count,
      shuffle = true,
      balance_home_away = true,
      force = false
    } = req.body || {};

    let roundsCount = null;
    if (rounds_count !== undefined && rounds_count !== null && rounds_count !== '') {
      const parsed = parseInt(rounds_count, 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 30) {
        return res.status(400).json({
          success: false,
          message: 'Turlar soni 1 dan 30 gacha butun son bo‘lishi shart.'
        });
      }
      roundsCount = parsed;
    }

    const existingCount = db.prepare("SELECT COUNT(*) as count FROM matches WHERE league_id = ?").get(league.id).count;
    if (existingCount > 0 && !force) {
      return res.status(400).json({
        success: false,
        needsForce: true,
        message: 'Taqvim allaqachon tuzilgan. Qaytadan qur‘a tashlash uchun tasdiqlang.'
      });
    }

    const participants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'active' ORDER BY registered_at ASC").all(league.id);
    if (participants.length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Taqvim tuzish uchun kamida 2 nafar faol ishtirokchi kerak.'
      });
    }

    const fixtures = generateRoundRobinFixtures(participants, {
      roundsCount,
      shuffle: Boolean(shuffle),
      balanceHomeAway: Boolean(balance_home_away),
      startRound: 1
    });
    const maxRound = Math.max(...fixtures.map(f => f.round), 1);

    const insertStmt = db.prepare(`
      INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, status)
      VALUES (?, ?, ?, ?, 'scheduled')
    `);

    const applyDrawTx = db.transaction((fixtureList) => {
      if (existingCount > 0 && force) {
        db.prepare('DELETE FROM matches WHERE league_id = ?').run(league.id);
        db.prepare('DELETE FROM predictions WHERE match_id NOT IN (SELECT id FROM matches)').run();
      }
      for (const f of fixtureList) {
        insertStmt.run(league.id, f.round, f.homeId, f.awayId);
      }
      const firstDl = computeDefaultDeadline(req.body?.deadline || null);
      db.prepare(`
        UPDATE leagues 
        SET status = 'active', current_round = 1, total_rounds = ?, round_completed = 0, round_locks_json = '{}', round_deadline_at = ?, updated_at = CURRENT_TIMESTAMP 
        WHERE id = ?
      `).run(maxRound, firstDl.iso, league.id);
    });

    applyDrawTx(fixtures);

    const drawDl = computeDefaultDeadline(req.body?.deadline || null);
    if (req.body?.notifyPlayers !== false) {
      notifyLeagueDrawGenerated(league.id, drawDl.label).catch(() => { });
    }

    broadcast({ type: 'schedule_generated', leagueId: league.id, leagueCode: (league.code || 'A').toUpperCase(), totalMatches: fixtures.length, totalRounds: maxRound });
    broadcast({ type: 'standings_updated', leagueId: league.id });

    res.json({
      success: true,
      totalMatches: fixtures.length,
      totalRounds: maxRound,
      matchesPerRound: Math.floor(participants.length / 2),
      message: `Taqvim tuzildi! ${participants.length} ta o‘yinchi uchun ${maxRound} tur va ${fixtures.length} ta uchrashuv yaratildi.`
    });
  } catch (err) {
    console.error('Taqvim tuzishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6b. Append +1 new round to existing schedule
router.post('/rounds/append', (req, res) => {
  try {
    const league = resolveLeague(req.body?.league_code || req.body?.league_id || req.query.league || 'A');
    if (!league || league.status === 'completed') {
      return res.status(400).json({ success: false, message: 'Faol liga mavjud emas.' });
    }

    const participants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'active' ORDER BY registered_at ASC").all(league.id);
    if (participants.length < 2) {
      return res.status(400).json({ success: false, message: 'Tur qo‘shish uchun kamida 2 nafar faol o‘yinchi kerak.' });
    }

    const maxMatchRow = db.prepare("SELECT MAX(round) as maxRound FROM matches WHERE league_id = ?").get(league.id);
    const currentMaxRound = Math.max(maxMatchRow?.maxRound || 0, league.total_rounds || 0);
    const nextRound = (maxMatchRow?.maxRound || 0) === 0 ? 1 : currentMaxRound + 1;

    if (nextRound > 50) {
      return res.status(400).json({ success: false, message: 'Turlar soni maksimal chegaraga (50) yetdi.' });
    }

    const existingMatches = db.prepare("SELECT home_participant_id, away_participant_id, round FROM matches WHERE league_id = ?").all(league.id);
    const newFixtures = generateSingleRoundFixtures(participants, nextRound, existingMatches, {
      shuffle: Boolean(req.body?.shuffle),
      balanceHomeAway: req.body?.balance_home_away !== false
    });

    const insertStmt = db.prepare(`
      INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, status)
      VALUES (?, ?, ?, ?, 'scheduled')
    `);

    const appendTx = db.transaction((list) => {
      for (const f of list) {
        insertStmt.run(league.id, f.round, f.homeId, f.awayId);
      }
      db.prepare(`
        UPDATE leagues
        SET status = 'active', total_rounds = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(nextRound, league.id);
    });

    appendTx(newFixtures);

    broadcast({ type: 'schedule_generated', leagueId: league.id, appendedRound: nextRound });

    res.json({
      success: true,
      round: nextRound,
      addedMatches: newFixtures.length,
      totalRounds: nextRound,
      message: `${nextRound}-tur qo‘shildi (${newFixtures.length} ta uchrashuv).`
    });
  } catch (err) {
    console.error('Tur qo‘shishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6c-2. Manual Admin Next Round Endpoint: POST /api/admin/leagues/:leagueId/next-round
// Advances current_round by +1 ONLY when triggered explicitly by an Admin.
router.post('/leagues/:leagueId/next-round', async (req, res) => {
  try {
    const league = resolveLeague(req.params.leagueId);
    if (!league || league.status === 'completed') {
      return res.status(404).json({ success: false, message: 'Faol liga topilmadi.' });
    }

    const curRound = Number(league.current_round) || 1;
    const maxMatchRow = db.prepare('SELECT MAX(round) as maxRound FROM matches WHERE league_id = ?').get(league.id);
    const maxRound = Math.max(Number(maxMatchRow?.maxRound) || 0, Number(league.total_rounds) || 0);

    if (maxRound === 0) {
      return res.status(400).json({ success: false, message: "Bu ligada hali taqvim tuzilmagan." });
    }
    if (curRound >= maxRound) {
      return res.status(400).json({
        success: false,
        code: 'LAST_ROUND_REACHED',
        message: `${curRound}-tur oxirgi tur hisoblanadi. Keyingi tur mavjud emas (jami ${maxRound} tur).`
      });
    }

    const { deadline = null, notifyPlayers = true, force = false } = req.body || {};

    const unfinishedRows = db.prepare(`
      SELECT
        m.id, m.status,
        h.club_name as home_club, h.player_name as home_name,
        a.club_name as away_club, a.player_name as away_name
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ?
        AND m.round = ?
        AND m.status NOT IN ('finished', 'cancelled', 'postponed')
      ORDER BY m.id ASC
    `).all(league.id, curRound);

    if (unfinishedRows.length > 0 && force !== true) {
      return res.status(400).json({
        success: false,
        code: 'UNFINISHED_MATCHES',
        unfinishedCount: unfinishedRows.length,
        unfinishedMatches: unfinishedRows.map(m => ({
          id: m.id,
          status: m.status,
          title: `${m.home_club || m.home_name} vs ${m.away_club || m.away_name}`
        })),
        message: `${curRound}-turda hali ${unfinishedRows.length} ta tugamagan o'yin bor. Baribir ochish uchun tasdiqlang.`
      });
    }

    const nextRound = curRound + 1;
    const dl = computeDefaultDeadline(deadline);
    const locks = parseRoundLocks(league);
    locks[String(nextRound)] = false;

    db.prepare(`
      UPDATE leagues
      SET current_round = ?,
          round_completed = 0,
          round_deadline_at = ?,
          round_locks_json = ?,
          status = 'active',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(nextRound, dl.iso, JSON.stringify(locks), league.id);

    // Auto-settle any match against a withdrawn team in the newly opened round
    settleWithdrawnMatchesInRound(league.id, nextRound);

    let notifiedCount = 0;
    if (notifyPlayers !== false) {
      const notifRes = await notifyNewRoundOpened(league.id, nextRound, dl.label);
      notifiedCount = notifRes?.sent || 0;
    }

    // Non-blocking AI Match of the Week draft sent to live admins for approval (never auto-posted to channel!)
    try {
      const { generateMatchOfTheWeekPost } = require('../services/aiMediaService');
      generateMatchOfTheWeekPost(league.id, nextRound, { sendToAdmins: true }).catch(() => {});
    } catch (motwErr) {}

    broadcast({
      type: 'round_advanced',
      leagueId: league.id,
      previousRound: curRound,
      newRound: nextRound,
      deadline: dl.iso,
      message: `${(league.code || 'A').toUpperCase()} Liga: ${nextRound}-tur rasman ochildi!`
    });
    broadcast({ type: 'standings_updated', leagueId: league.id });

    return res.json({
      success: true,
      leagueId: league.id,
      leagueCode: (league.code || 'A').toUpperCase(),
      previousRound: curRound,
      currentRound: nextRound,
      totalRounds: maxRound,
      deadline: dl.iso,
      deadlineLabel: dl.label,
      notifyPlayers: notifyPlayers !== false,
      notifiedCount,
      message: `${nextRound}-tur ochildi (muddat: ${dl.label})${notifyPlayers !== false ? ' va o‘yinchilarga xabar yuborildi!' : '!'}`
    });
  } catch (err) {
    console.error('Keyingi turni ochishda xatolik:', err);
    return res.status(500).json({ success: false, message: 'Keyingi turni ochishda xatolik: ' + err.message });
  }
});

// 6c-3. Auto-Notification & Group Moderation Toggles Endpoint (Admin Panel -> Sozlamalar)
router.put('/notifications/settings', (req, res) => {
  try {
    const { reminders_enabled, events_enabled, group_moderation_enabled } = req.body || {};
    const saved = db.setNotificationSettings({
      reminders_enabled: reminders_enabled !== undefined ? Boolean(reminders_enabled) : undefined,
      events_enabled: events_enabled !== undefined ? Boolean(events_enabled) : undefined,
      group_moderation_enabled: group_moderation_enabled !== undefined ? Boolean(group_moderation_enabled) : undefined
    });
    return res.json({
      success: true,
      notificationSettings: saved,
      message: 'Bot va moderatsiya sozlamalari saqlandi'
    });
  } catch (err) {
    console.error('Bildirishnoma sozlamalarini saqlashda xatolik:', err);
    return res.status(500).json({ success: false, message: 'Sozlamalarni saqlashda xatolik' });
  }
});

// 6c-4. Mandatory Subscription Settings (Channel + Group toggle & links) + Live Bot Permission Diagnostics
router.get('/subscription/diagnose', async (req, res) => {
  try {
    const diag = await diagnoseSubscriptionAccess();
    res.json({ success: true, ...diag });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/subscription/settings', (req, res) => {
  try {
    const { enabled, channel_id, channel_url, group_id, group_url } = req.body || {};
    const saved = setSubscriptionSettings({
      enabled: enabled !== undefined ? Boolean(enabled) : undefined,
      channel_id,
      channel_url,
      group_id,
      group_url
    });
    return res.json({
      success: true,
      subscriptionSettings: saved,
      message: 'Majburiy obuna sozlamalari saqlandi'
    });
  } catch (err) {
    console.error('Obuna sozlamalarini saqlashda xatolik:', err);
    return res.status(500).json({ success: false, message: 'Obuna sozlamalarini saqlashda xatolik' });
  }
});

// 6c-5. Admin Waiting Room (50-seat Kutuv zali) Management
router.get('/waiting-room', (req, res) => {
  try {
    const limit = db.getWaitingRoomLimit();
    const entries = db.prepare(`
      SELECT id, telegram_id, username, first_name, favorite_club, status, created_at
      FROM waiting_room
      WHERE status = 'waiting'
      ORDER BY id ASC
    `).all().map((row, idx) => ({ ...row, position: idx + 1 }));
    res.json({
      success: true,
      limit,
      count: entries.length,
      entries,
      divisions: listActiveDivisions()
    });
  } catch (err) {
    console.error('Admin kutuv zalini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

router.put('/waiting-room/limit', (req, res) => {
  try {
    const rawLimit = parseInt(req.body?.limit, 10);
    if (!Number.isFinite(rawLimit) || rawLimit < 1 || rawLimit > 1000) {
      return res.status(400).json({ success: false, message: "Limit 1 dan 1000 gacha bo'lishi kerak." });
    }
    const savedLimit = db.setWaitingRoomLimit(rawLimit);
    broadcast({ type: 'waitlist_updated', limit: savedLimit });
    res.json({ success: true, limit: savedLimit, message: `Kutuv zali limiti ${savedLimit} o'ringa yangilandi.` });
  } catch (err) {
    console.error('Kutuv zali limitini saqlashda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

router.post('/waiting-room/:id/assign', async (req, res) => {
  try {
    const entryId = parseInt(req.params.id, 10);
    const { league_code = 'A', club_id } = req.body || {};
    if (!Number.isFinite(entryId)) {
      return res.status(400).json({ success: false, message: "Noto'g'ri kutuv zali ID." });
    }

    const entry = db.prepare("SELECT * FROM waiting_room WHERE id = ? AND status = 'waiting'").get(entryId);
    if (!entry) {
      return res.status(404).json({ success: false, message: 'Kutuv zali yozuvi topilmadi.' });
    }

    const league = resolveLeague(league_code);
    if (!league || league.status === 'completed') {
      return res.status(404).json({ success: false, message: 'Tanlangan faol liga topilmadi.' });
    }

    const club = getClubById(club_id);
    if (!club) {
      return res.status(400).json({ success: false, message: "Bo'sh klubni tanlash majburiy." });
    }

    const globalHolder = findGlobalClubHolder(club.id);
    if (globalHolder) {
      return res.status(409).json({
        success: false,
        code: 'CLUB_TAKEN',
        message: `Bu klub (${club.name}) allaqachon ${globalHolder.league_code} Ligada band!`
      });
    }

    const telegramId = String(entry.telegram_id).trim();
    const cleanU = entry.username ? String(entry.username).trim().replace(/^@+/, '') : null;
    const playerName = cleanU ? `@${cleanU}` : (entry.first_name || `ID_${telegramId}`);
    const userLang = db.getUserLanguage(telegramId);

    let assignedParticipantId = null;
    const assignTx = db.transaction(() => {
      const existing = db.prepare('SELECT id FROM participants WHERE league_id = ? AND telegram_id = ? LIMIT 1').get(league.id, telegramId);
      if (existing) {
        db.prepare(`
          UPDATE participants
          SET username = COALESCE(?, username),
              first_name = COALESCE(?, first_name),
              player_name = ?,
              club_id = ?,
              club_name = ?,
              club_badge_color = ?,
              language = ?,
              status = 'active',
              waitlist_order = 0,
              registered_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(cleanU, entry.first_name || null, playerName, club.id, club.name, club.color, userLang, existing.id);
        assignedParticipantId = existing.id;
      } else {
        const ins = db.prepare(`
          INSERT INTO participants (
            league_id, telegram_id, username, first_name, player_name,
            club_id, club_name, club_badge_color, language, status, waitlist_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0)
        `).run(league.id, telegramId, cleanU, entry.first_name || null, playerName, club.id, club.name, club.color, userLang);
        assignedParticipantId = ins.lastInsertRowid;
      }

      db.prepare(`
        UPDATE waiting_room
        SET status = 'assigned', assigned_league_code = ?, assigned_club_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run((league.code || 'A').toUpperCase(), club.id, entry.id);
    });
    assignTx();

    // Auto-inherit any orphaned unplayed match slot in the assigned league
    let inherited = { inherited: false, count: 0 };
    if (assignedParticipantId) {
      try {
        inherited = autoInheritOrphanedSlot(league.id, assignedParticipantId);
      } catch (slotErr) {
        console.warn('Auto-inherit slot warning (waiting-room assign):', slotErr.message);
      }
    }

    broadcast({ type: 'standings_updated', leagueId: league.id });
    broadcast({ type: 'participants_updated', leagueId: league.id });
    broadcast({ type: 'waitlist_updated' });
    if (inherited.count > 0) {
      broadcast({ type: 'match_event', leagueId: league.id, reason: 'slot_inherited' });
    }

    if (/^\d+$/.test(telegramId)) {
      const divLabel = `${(league.code || 'A').toUpperCase()} Liga`;
      const baseMsg = t(userLang, 'bot.waitlistAssigned', {
        league: escapeHtml(divLabel),
        club: escapeHtml(club.name)
      });
      const msg = inherited.count > 0
        ? (userLang === 'pt'
          ? `${baseMsg}\n\n📅 <b>${inherited.count}</b> rodadas não jogadas foram vinculadas automaticamente a você!`
          : (userLang === 'en'
            ? `${baseMsg}\n\n📅 <b>${inherited.count}</b> unplayed round(s) have been linked to you automatically!`
            : `${baseMsg}\n\n📅 Sizga <b>${inherited.count} ta</b> o‘ynalmagan tur avtomatik biriktirildi!`))
        : baseMsg;
      await sendTelegramNotification(telegramId, msg, {
        inline_keyboard: [[createAppButton(t(userLang, 'bot.openAppBtn'), config.miniAppUrl)]]
      }).catch(() => { });
    }

    res.json({
      success: true,
      inheritedMatchesCount: inherited.count,
      message: `${playerName} → ${(league.code || 'A').toUpperCase()} Ligaga (${club.name}) qo'shildi${inherited.count > 0 ? ` (${inherited.count} ta o'ynalmagan tur avtomatik biriktirildi)` : ''} va botdan xabar yuborildi!`
    });
  } catch (err) {
    console.error('Kutuv zalidan ligaga qo‘shishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi: ' + err.message });
  }
});

router.delete('/waiting-room/:id', (req, res) => {
  try {
    const entryId = parseInt(req.params.id, 10);
    if (!Number.isFinite(entryId)) {
      return res.status(400).json({ success: false, message: "Noto'g'ri ID." });
    }
    db.prepare('DELETE FROM waiting_room WHERE id = ?').run(entryId);
    broadcast({ type: 'waitlist_updated' });
    res.json({ success: true, message: "Kutuv zalidan o'chirildi." });
  } catch (err) {
    console.error('Kutuv zalidan o‘chirishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

// 6c-6. Admin Point Penalty (-3 ochko jarima) Endpoint
router.post('/participants/:id/penalty', async (req, res) => {
  try {
    const participantId = parseInt(req.params.id, 10);
    if (!Number.isFinite(participantId)) {
      return res.status(400).json({ success: false, message: "Noto'g'ri o'yinchi ID." });
    }

    const p = db.prepare(`
      SELECT p.*, l.code as league_code, l.name as league_name
      FROM participants p
      JOIN leagues l ON p.league_id = l.id
      WHERE p.id = ?
    `).get(participantId);
    if (!p) {
      return res.status(404).json({ success: false, message: "O'yinchi topilmadi." });
    }

    const rawPts = parseInt(req.body?.points, 10);
    const points = Number.isFinite(rawPts) ? Math.min(Math.max(rawPts, 1), 30) : 3;
    const reason = String(req.body?.reason || "Yutqazgan o'yinni 2 marta qasddan tasdiqlamaganlik uchun").trim().slice(0, 240);

    const nextPenalty = Math.max(0, (Number(p.penalty_points) || 0) + points);
    db.prepare('UPDATE participants SET penalty_points = ? WHERE id = ?').run(nextPenalty, p.id);

    broadcast({ type: 'standings_updated', leagueId: p.league_id });
    broadcast({ type: 'participants_updated', leagueId: p.league_id });

    const tgStr = String(p.telegram_id || '').trim();
    if (/^\d+$/.test(tgStr)) {
      const lang = getUserLang(db, tgStr);
      const leagueLabel = `${(p.league_code || 'A').toUpperCase()} Liga`;
      const clubLabel = p.club_name || p.player_name || 'Klub';
      const msg = t(lang, 'bot.penaltyDeducted', {
        points,
        league: escapeHtml(leagueLabel),
        club: escapeHtml(clubLabel),
        reason: escapeHtml(reason),
        totalPenalty: nextPenalty
      });
      await sendTelegramNotification(tgStr, msg, {
        inline_keyboard: [[createAppButton(t(lang, 'bot.openAppBtn'), `${config.miniAppUrl}?view=standings`)]]
      }).catch(() => { });
    }

    res.json({
      success: true,
      participantId: p.id,
      deducted: points,
      totalPenalty: nextPenalty,
      message: `${p.club_name || p.player_name} dan -${points} ochko jarima ayirildi (Jami: -${nextPenalty})`
    });
  } catch (err) {
    console.error('Jarima ayirishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Jarima ayirishda xatolik: ' + err.message });
  }
});

// 6c. Lock/unlock a round or set it as current active round
router.patch('/rounds/:roundNumber', (req, res) => {
  try {
    const roundNumber = parseInt(req.params.roundNumber, 10);
    if (!Number.isFinite(roundNumber) || roundNumber < 1) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri tur raqami.' });
    }

    const league = resolveLeague(req.body?.league_code || req.body?.league_id || req.query.league || 'A');
    if (!league || league.status === 'completed') {
      return res.status(404).json({ success: false, message: 'Faol liga topilmadi.' });
    }

    const maxMatchRow = db.prepare("SELECT MAX(round) as maxRound FROM matches WHERE league_id = ?").get(league.id);
    const maxRound = Math.max(maxMatchRow?.maxRound || 0, league.total_rounds || 1);
    if (roundNumber > maxRound) {
      return res.status(404).json({ success: false, message: `${roundNumber}-tur topilmadi.` });
    }

    const { locked, set_current } = req.body || {};
    const locks = parseRoundLocks(league);
    let newCurrentRound = league.current_round || 1;
    const actions = [];

    if (set_current === true) {
      newCurrentRound = roundNumber;
      if (typeof locked !== 'boolean') {
        locks[String(roundNumber)] = false;
      }
      actions.push(`${roundNumber}-tur faol qilindi`);
    }

    if (typeof locked === 'boolean') {
      locks[String(roundNumber)] = locked;
      actions.push(locked ? `${roundNumber}-tur yopildi (qulflandi)` : `${roundNumber}-tur ochildi`);
    }

    const dl = set_current === true ? computeDefaultDeadline(req.body?.deadline || null) : null;
    const nextDeadline = dl ? dl.iso : league.round_deadline_at;

    db.prepare(`
      UPDATE leagues
      SET current_round = ?, round_locks_json = ?, round_deadline_at = ?, round_completed = CASE WHEN ? = 1 THEN 0 ELSE round_completed END, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newCurrentRound, JSON.stringify(locks), nextDeadline, set_current === true ? 1 : 0, league.id);

    if (set_current === true) {
      settleWithdrawnMatchesInRound(league.id, roundNumber);
      if (req.body?.notifyPlayers !== false) {
        notifyNewRoundOpened(league.id, roundNumber, dl.label).catch(() => { });
      }
    }

    broadcast({
      type: 'round_updated',
      leagueId: league.id,
      round: roundNumber,
      currentRound: newCurrentRound,
      roundLocks: locks
    });

    res.json({
      success: true,
      round: roundNumber,
      currentRound: newCurrentRound,
      roundLocks: locks,
      message: actions.length ? actions.join(', ') + '.' : `${roundNumber}-tur yangilandi.`
    });
  } catch (err) {
    console.error('Turni yangilashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6c-2. One-click settle 3:0 technical win for scheduled matches against withdrawn participants in a round
router.post('/rounds/:roundNumber/settle-withdrawn', (req, res) => {
  try {
    const roundNumber = parseInt(req.params.roundNumber, 10);
    if (!Number.isFinite(roundNumber) || roundNumber < 1) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri tur raqami.' });
    }

    const league = resolveLeague(req.body?.league_code || req.body?.league || req.query.league || 'A');
    if (!league || league.status === 'completed') {
      return res.status(404).json({ success: false, message: 'Faol liga topilmadi.' });
    }

    const result = settleWithdrawnMatchesInRound(league.id, roundNumber);
    if (result.settledCount === 0) {
      return res.json({
        success: true,
        settledCount: 0,
        message: `${roundNumber}-turda chiqib ketgan jamoaga qarshi ochiq o‘yin topilmadi.`
      });
    }

    const advanceResult = checkAndAdvanceRound(league.id);
    res.json({
      success: true,
      settledCount: result.settledCount,
      matches: result.matches,
      roundAdvanced: Boolean(advanceResult?.advanced),
      newRound: advanceResult?.newRound || league.current_round,
      message: `${roundNumber}-turda ${result.settledCount} ta o‘yin 3:0 texnik g‘alaba bilan yakunlandi.`
    });
  } catch (err) {
    console.error('Chiqib ketgan jamoa o‘yinini 3:0 qilishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6d. Delete a round, its matches, and renumber remaining rounds
router.delete('/rounds/:roundNumber', (req, res) => {
  try {
    const roundNumber = parseInt(req.params.roundNumber, 10);
    if (!Number.isFinite(roundNumber) || roundNumber < 1) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri tur raqami.' });
    }

    const league = resolveLeague(req.query.league || req.query.code || req.body?.league_code || 'A');
    if (!league || league.status === 'completed') {
      return res.status(404).json({ success: false, message: 'Faol liga topilmadi.' });
    }

    const roundMatchesCount = db.prepare("SELECT COUNT(*) as count FROM matches WHERE league_id = ? AND round = ?").get(league.id, roundNumber).count;
    if (roundMatchesCount === 0 && roundNumber > (league.total_rounds || 0)) {
      return res.status(404).json({ success: false, message: `${roundNumber}-tur topilmadi.` });
    }

    const oldLocks = parseRoundLocks(league);
    const newLocks = {};
    for (const [k, v] of Object.entries(oldLocks)) {
      const num = parseInt(k, 10);
      if (!Number.isFinite(num) || num === roundNumber) continue;
      newLocks[String(num > roundNumber ? num - 1 : num)] = v;
    }

    let newTotalRounds = 1;
    let newCurrentRound = league.current_round || 1;

    const deleteTx = db.transaction(() => {
      db.prepare('DELETE FROM matches WHERE league_id = ? AND round = ?').run(league.id, roundNumber);
      db.prepare('DELETE FROM predictions WHERE match_id NOT IN (SELECT id FROM matches)').run();
      db.prepare('UPDATE matches SET round = round - 1 WHERE league_id = ? AND round > ?').run(league.id, roundNumber);

      const maxRow = db.prepare('SELECT MAX(round) as maxRound FROM matches WHERE league_id = ?').get(league.id);
      newTotalRounds = maxRow?.maxRound || 0;

      if (roundNumber < newCurrentRound) {
        newCurrentRound = Math.max(1, newCurrentRound - 1);
      }
      if (newTotalRounds > 0) {
        newCurrentRound = Math.min(Math.max(1, newCurrentRound), newTotalRounds);
      } else {
        newCurrentRound = 1;
      }

      db.prepare(`
        UPDATE leagues
        SET current_round = ?, total_rounds = ?, round_locks_json = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(newCurrentRound, Math.max(newTotalRounds, 1), JSON.stringify(newLocks), league.id);
    });

    deleteTx();

    broadcast({ type: 'schedule_generated', leagueId: league.id });
    broadcast({ type: 'standings_updated', leagueId: league.id });

    res.json({
      success: true,
      deletedRound: roundNumber,
      totalRounds: newTotalRounds,
      currentRound: newCurrentRound,
      message: `${roundNumber}-tur o‘chirildi va qolgan turlar qayta raqamlandi.`
    });
  } catch (err) {
    console.error('Turni o‘chirishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6e. Kick participant: mode = 'normal' (auto-replace from waitlist & reassign unplayed matches) | 'tech_loss' (0-3 tech loss on unplayed matches)
router.post('/participants/kick', (req, res) => {
  try {
    const { participant_id, mode = 'normal' } = req.body || {};
    const participantId = parseInt(participant_id, 10);
    if (!Number.isFinite(participantId)) {
      return res.status(400).json({ success: false, message: 'Ishtirokchi ID noto‘g‘ri.' });
    }
    if (!['normal', 'tech_loss'].includes(mode)) {
      return res.status(400).json({ success: false, message: 'Chiqarish rejimi noto‘g‘ri (normal yoki tech_loss).' });
    }

    const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId);
    if (!participant || participant.status === 'removed') {
      return res.status(404).json({ success: false, message: 'Ishtirokchi topilmadi.' });
    }

    const leagueId = participant.league_id;
    const wasActive = participant.status === 'active';
    let promoted = null;
    let reassignedCount = 0;
    let techLossMatches = [];

    const kickTx = db.transaction(() => {
      db.prepare("UPDATE participants SET status = 'removed', waitlist_order = 0 WHERE id = ?").run(participantId);

      if (mode === 'tech_loss') {
        const unplayed = db.prepare(`
          SELECT * FROM matches
          WHERE league_id = ?
            AND (home_participant_id = ? OR away_participant_id = ?)
            AND status != 'finished'
        `).all(leagueId, participantId, participantId);

        const updateMatchStmt = db.prepare(`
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

        for (const m of unplayed) {
          const kickedIsHome = m.home_participant_id === participantId;
          const hScore = kickedIsHome ? 0 : 3;
          const aScore = kickedIsHome ? 3 : 0;
          updateMatchStmt.run(hScore, aScore, `Texnik mag‘lubiyat (${participant.player_name} chiqarildi)`, m.id);
          techLossMatches.push({ id: m.id, home_score: hScore, away_score: aScore });
        }
      } else if (wasActive) {
        // Normal mode: promote #1 from waitlist and reassign unplayed matches
        const nextInLine = db.prepare(`
          SELECT * FROM participants
          WHERE league_id = ? AND status = 'waitlist'
          ORDER BY waitlist_order ASC
          LIMIT 1
        `).get(leagueId);

        if (nextInLine) {
          db.prepare("UPDATE participants SET status = 'active', waitlist_order = 0 WHERE id = ?").run(nextInLine.id);
          promoted = nextInLine;

          // Reorder remaining waitlist
          const remaining = db.prepare(`
            SELECT id FROM participants
            WHERE league_id = ? AND status = 'waitlist'
            ORDER BY waitlist_order ASC
          `).all(leagueId);
          const updOrder = db.prepare('UPDATE participants SET waitlist_order = ? WHERE id = ?');
          remaining.forEach((w, idx) => updOrder.run(idx + 1, w.id));

          // Reassign all unplayed matches of kicked player to promoted player (never touch finished/cancelled)
          const rHome = db.prepare(`
            UPDATE matches
            SET home_participant_id = ?,
                home_score = NULL, away_score = NULL,
                status = 'scheduled', uploader_participant_id = NULL,
                home_confirmed = 0, away_confirmed = 0,
                home_postpone_req = 0, away_postpone_req = 0,
                dispute_reason = NULL, screenshot_url = NULL,
                reminded16_at = NULL, reminded18_at = NULL, reminded21_at = NULL,
                proposed_time = NULL, proposed_by_participant_id = NULL,
                agreed_time = NULL, agreed_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE league_id = ? AND home_participant_id = ? AND away_participant_id != ?
              AND status NOT IN ('finished', 'cancelled')
          `).run(nextInLine.id, leagueId, participantId, nextInLine.id);

          const rAway = db.prepare(`
            UPDATE matches
            SET away_participant_id = ?,
                home_score = NULL, away_score = NULL,
                status = 'scheduled', uploader_participant_id = NULL,
                home_confirmed = 0, away_confirmed = 0,
                home_postpone_req = 0, away_postpone_req = 0,
                dispute_reason = NULL, screenshot_url = NULL,
                reminded16_at = NULL, reminded18_at = NULL, reminded21_at = NULL,
                proposed_time = NULL, proposed_by_participant_id = NULL,
                agreed_time = NULL, agreed_at = NULL,
                updated_at = CURRENT_TIMESTAMP
            WHERE league_id = ? AND away_participant_id = ? AND home_participant_id != ?
              AND status NOT IN ('finished', 'cancelled')
          `).run(nextInLine.id, leagueId, participantId, nextInLine.id);

          reassignedCount = (rHome.changes || 0) + (rAway.changes || 0);
        }
      }
    });

    kickTx();

    // Settle predictions and check auto-advance for tech_loss matches
    if (mode === 'tech_loss' && techLossMatches.length > 0) {
      try {
        const { settlePredictions } = require('./results');
        if (typeof settlePredictions === 'function') {
          for (const tm of techLossMatches) {
            settlePredictions(tm.id, tm.home_score, tm.away_score);
          }
        }
      } catch (e) { }
      checkAndAdvanceRound(leagueId);
      if (/^\d+$/.test(String(participant.telegram_id || ''))) {
        notifyTechnicalLoss({
          telegramId: participant.telegram_id,
          roundNumber: league?.current_round || 1,
          techLossesTotal: 3
        }).catch(() => { });
      }
    }

    // Notify promoted player via Telegram bot if real numeric telegram_id
    if (promoted && /^\d+$/.test(String(promoted.telegram_id))) {
      const pLang = getUserLang(db, promoted.telegram_id);
      const promoMsg = pLang === 'pt'
        ? `🎉 <b>Boas notícias!</b>\n\nAbriu uma vaga na liga e você foi promovido da fila de espera para o elenco principal!\n` +
          `Jogador: <b>${escapeHtml(promoted.player_name)}</b>${reassignedCount > 0 ? `\n<b>${reassignedCount}</b> partidas pendentes foram atribuídas a você.` : ''}`
        : (pLang === 'en'
          ? `🎉 <b>Good news!</b>\n\nA spot opened in the league and you have been promoted from the waiting list to the main roster!\n` +
            `Player: <b>${escapeHtml(promoted.player_name)}</b>${reassignedCount > 0 ? `\n<b>${reassignedCount}</b> unplayed match(es) have been assigned to you.` : ''}`
          : `🎉 <b>Xushxabar!</b>\n\neFootball ligasida joy bo‘shadi va siz kutish ro‘yxatidan asosiy tarkibga qabul qilindingiz!\n` +
            `O‘yinchi: <b>${escapeHtml(promoted.player_name)}</b>${reassignedCount > 0 ? `\nSizga ${reassignedCount} ta o‘ynalmagan uchrashuv biriktirildi.` : ''}`);
      sendTelegramNotification(
        promoted.telegram_id,
        promoMsg,
        { inline_keyboard: [[createAppButton(t(pLang, 'bot.openAppBtn'), config.miniAppUrl)]] }
      ).catch(() => { });
    }

    broadcast({ type: 'participants_updated', leagueId });
    broadcast({ type: 'standings_updated', leagueId });
    broadcast({ type: 'match_event', leagueId, reason: mode === 'tech_loss' ? 'tech_loss_kick' : 'participant_kicked' });

    let msg = `${participant.player_name} turnirdan chiqarildi.`;
    if (mode === 'tech_loss') {
      msg = `${participant.player_name} chiqarildi. ${techLossMatches.length} ta o‘ynalmagan o‘yinda raqiblariga 3–0 texnik g‘alaba yozildi.`;
    } else if (promoted) {
      msg = `${participant.player_name} chiqarildi. Zaxiradan ${promoted.player_name} asosiy tarkibga o‘tkazildi (${reassignedCount} ta o‘yin biriktirildi).`;
    }

    res.json({
      success: true,
      mode,
      techLossMatchesCount: techLossMatches.length,
      reassignedMatchesCount: reassignedCount,
      promotedParticipant: promoted ? { id: promoted.id, player_name: promoted.player_name } : null,
      message: msg
    });
  } catch (err) {
    console.error('Ishtirokchini chiqarishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6f. Add participant manually by Admin (supports league_code, club_id with 409 check, vip_type, and base stats)
router.post('/participants/add', (req, res) => {
  try {
    const league = resolveLeague(req.body?.league_code || req.body?.league_id || req.query.league || 'A');
    if (!league || league.status === 'completed') {
      return res.status(400).json({ success: false, message: 'Faol liga mavjud emas.' });
    }

    const cleanName = String(req.body?.player_name || '').trim();
    const cleanUsername = String(req.body?.username || '').trim().replace(/^@+/, '');
    const clubIdRaw = req.body?.club_id ? String(req.body.club_id).trim() : null;
    const chosenClub = clubIdRaw ? getClubById(clubIdRaw) : (req.body?.club_name ? resolveClub(null, req.body.club_name) : null);

    if (cleanName.length < 2 || cleanName.length > 32) {
      return res.status(400).json({ success: false, message: 'Nickname 2 dan 32 tagacha belgidan iborat bo‘lishi kerak.' });
    }

    const dup = db.prepare(`
      SELECT id FROM participants
      WHERE league_id = ? AND status != 'removed' AND LOWER(TRIM(player_name)) = LOWER(?)
    `).get(league.id, cleanName);
    if (dup) {
      return res.status(400).json({ success: false, message: 'Bu nickname allaqachon band.' });
    }

    if (chosenClub) {
      const clubHolder = findGlobalClubHolder(chosenClub.id);
      if (clubHolder) {
        return res.status(409).json({
          success: false,
          code: 'CLUB_TAKEN',
          takenBy: clubHolder.player_name,
          takenInLeague: clubHolder.league_code,
          clubName: chosenClub.name,
          message: `Bu klub band (${clubHolder.league_code} Liga)! Uni ${clubHolder.player_name} tanlagan — boshqa klub tanlang.`
        });
      }
    }

    const activeCount = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn')").get(league.id).count;
    let status = 'active';
    let waitlistOrder = 0;

    if (activeCount >= league.participant_limit) {
      const waitCount = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'waitlist'").get(league.id).count;
      status = 'waitlist';
      waitlistOrder = waitCount + 1;
    }

    const vipType = ['tournament', 'permanent'].includes(req.body?.vip_type) ? req.body.vip_type : 'none';
    const basePlayed = Math.max(0, parseInt(req.body?.base_played, 10) || 0);
    const baseWon = Math.max(0, parseInt(req.body?.base_won, 10) || 0);
    const baseDrawn = Math.max(0, parseInt(req.body?.base_drawn, 10) || 0);
    const baseLost = Math.max(0, parseInt(req.body?.base_lost, 10) || 0);
    const baseGf = Math.max(0, parseInt(req.body?.base_gf, 10) || 0);
    const baseGa = Math.max(0, parseInt(req.body?.base_ga, 10) || 0);
    const basePoints = req.body?.base_points !== undefined && req.body?.base_points !== ''
      ? Math.max(0, parseInt(req.body.base_points, 10) || 0)
      : (baseWon * 3 + baseDrawn);

    const syntheticTgId = req.body?.telegram_id
      ? String(req.body.telegram_id).trim()
      : `manual_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;

    const info = db.prepare(`
      INSERT INTO participants (
        league_id, telegram_id, username, first_name, player_name,
        club_id, club_name, club_badge_color, avatar_url, vip_type,
        base_played, base_won, base_drawn, base_lost, base_gf, base_ga, base_points,
        status, waitlist_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      league.id,
      syntheticTgId,
      cleanUsername || null,
      cleanName,
      cleanName,
      chosenClub ? chosenClub.id : null,
      chosenClub ? chosenClub.name : '',
      chosenClub ? chosenClub.color : '#19c9ff',
      vipType,
      basePlayed || (baseWon + baseDrawn + baseLost),
      baseWon,
      baseDrawn,
      baseLost,
      baseGf,
      baseGa,
      basePoints,
      status,
      waitlistOrder
    );

    const created = enrichClubFields(db.prepare('SELECT * FROM participants WHERE id = ?').get(info.lastInsertRowid));

    // Auto-inherit any orphaned unplayed match slot in this league
    let inherited = { inherited: false, count: 0 };
    if (status === 'active' && created?.id) {
      try {
        inherited = autoInheritOrphanedSlot(league.id, created.id);
      } catch (slotErr) {
        console.warn('Auto-inherit slot warning (admin add):', slotErr.message);
      }
    }

    broadcast({ type: 'participants_updated', leagueId: league.id });
    broadcast({ type: 'standings_updated', leagueId: league.id });
    if (inherited.count > 0) {
      broadcast({ type: 'match_event', leagueId: league.id, reason: 'slot_inherited' });
    }

    res.json({
      success: true,
      participant: created,
      inheritedMatchesCount: inherited.count,
      message: status === 'waitlist'
        ? `${cleanName} kutish ro‘yxatiga (#${waitlistOrder}) qo‘shildi.`
        : `${chosenClub ? `${chosenClub.name} (${cleanName})` : cleanName} asosiy tarkibga qo‘shildi${inherited.count > 0 ? ` (${inherited.count} ta o‘ynalmagan tur avtomatik biriktirildi)` : ''}!`
    });
  } catch (err) {
    console.error('Admin o‘yinchi qo‘shishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6f2. Bulk import/update mid-season league participants (e.g. A Liga 14 teams with existing points & goals)
router.post('/participants/import-bulk', (req, res) => {
  try {
    const league = resolveLeague(req.body?.league_code || req.body?.league_id || 'A');
    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }

    const items = Array.isArray(req.body?.teams) ? req.body.teams : [];
    if (items.length === 0) {
      return res.status(400).json({ success: false, message: 'Import uchun kamida 1 ta jamoa kiritilishi shart.' });
    }

    let imported = 0;
    let updated = 0;
    const errors = [];

    const tx = db.transaction(() => {
      for (let i = 0; i < items.length; i++) {
        const row = items[i] || {};
        const name = String(row.player_name || row.name || '').trim();
        if (name.length < 2) {
          errors.push(`#${i + 1}: O‘yinchi ismi kamida 2 ta belgi bo‘lishi kerak`);
          continue;
        }
        const username = String(row.username || '').trim().replace(/^@+/, '') || null;
        const club = resolveClub(row.club_id, row.club_name);
        const w = Math.max(0, parseInt(row.won ?? row.base_won, 10) || 0);
        const d = Math.max(0, parseInt(row.drawn ?? row.base_drawn, 10) || 0);
        const l = Math.max(0, parseInt(row.lost ?? row.base_lost, 10) || 0);
        const played = Math.max(w + d + l, parseInt(row.played ?? row.base_played, 10) || 0);
        const gf = Math.max(0, parseInt(row.gf ?? row.goals_for ?? row.base_gf, 10) || 0);
        const ga = Math.max(0, parseInt(row.ga ?? row.goals_against ?? row.base_ga, 10) || 0);
        const pts = (row.points !== undefined && row.points !== '' && row.points !== null)
          ? Math.max(0, parseInt(row.points, 10) || 0)
          : (w * 3 + d);

        // Update existing by player_name or club_id if found in this league
        const existing = db.prepare(`
          SELECT * FROM participants
          WHERE league_id = ? AND status != 'removed'
            AND (LOWER(TRIM(player_name)) = LOWER(?) ${club ? 'OR club_id = ?' : ''})
          LIMIT 1
        `).get(...(club ? [league.id, name, club.id] : [league.id, name]));

        if (existing) {
          db.prepare(`
            UPDATE participants
            SET player_name = ?, username = COALESCE(?, username),
                club_id = COALESCE(?, club_id),
                club_name = CASE WHEN ? != '' THEN ? ELSE club_name END,
                club_badge_color = COALESCE(?, club_badge_color),
                base_played = ?, base_won = ?, base_drawn = ?, base_lost = ?,
                base_gf = ?, base_ga = ?, base_points = ?,
                status = 'active', waitlist_order = 0
            WHERE id = ?
          `).run(
            name, username, club ? club.id : null, club ? club.name : '', club ? club.name : '',
            club ? club.color : null, played, w, d, l, gf, ga, pts, existing.id
          );
          updated++;
        } else {
          const tgId = row.telegram_id ? String(row.telegram_id).trim() : `import_${league.code || 'A'}_${Date.now()}_${i}`;
          db.prepare(`
            INSERT INTO participants (
              league_id, telegram_id, username, first_name, player_name,
              club_id, club_name, club_badge_color,
              base_played, base_won, base_drawn, base_lost, base_gf, base_ga, base_points,
              status, waitlist_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0)
          `).run(
            league.id, tgId, username, name, name,
            club ? club.id : null, club ? club.name : '', club ? club.color : '#19c9ff',
            played, w, d, l, gf, ga, pts
          );
          imported++;
        }
      }
    });

    tx();

    // Optional resume-from-round setting ("Kelgan joyidan davom ettirish")
    const resumeRound = parseInt(req.body?.current_round, 10);
    if (Number.isFinite(resumeRound) && resumeRound >= 1 && resumeRound <= 30) {
      db.prepare(`
        UPDATE leagues
        SET current_round = ?,
            total_rounds = CASE WHEN COALESCE(total_rounds, 1) < ? THEN ? ELSE total_rounds END,
            status = 'active',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(resumeRound, resumeRound, resumeRound, league.id);
    }

    broadcast({ type: 'participants_updated', leagueId: league.id });
    broadcast({ type: 'standings_updated', leagueId: league.id });
    broadcast({ type: 'league_updated', leagueId: league.id });

    const finalRound = (Number.isFinite(resumeRound) && resumeRound >= 1 && resumeRound <= 30)
      ? resumeRound
      : (league.current_round || 1);

    res.json({
      success: true,
      imported,
      updated,
      current_round: finalRound,
      errors,
      message: `Import yakunlandi: ${imported} ta yangi qo‘shildi, ${updated} ta yangilandi (${finalRound}-turdan davom etadi).`
    });
  } catch (err) {
    console.error('Bulk import xatoligi:', err);
    res.status(500).json({ success: false, message: 'Import xatoligi: ' + err.message });
  }
});

// 6g. Edit participant nickname / username / club / VIP / base stats
router.patch('/participants/:id', (req, res) => {
  try {
    const participantId = parseInt(req.params.id, 10);
    if (!Number.isFinite(participantId)) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri ishtirokchi ID.' });
    }

    const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId);
    if (!participant) {
      return res.status(404).json({ success: false, message: 'Ishtirokchi topilmadi.' });
    }

    const newName = req.body?.player_name !== undefined ? String(req.body.player_name).trim() : participant.player_name;
    const newUsername = req.body?.username !== undefined
      ? (String(req.body.username).trim().replace(/^@+/, '') || null)
      : participant.username;

    if (newUsername && !/^[a-zA-Z0-9_]{3,32}$/.test(newUsername)) {
      return res.status(400).json({
        success: false,
        message: "Telegram @username 3 dan 32 tagacha harf, raqam yoki '_' dan iborat bo‘lishi kerak."
      });
    }

    if (!newName || newName.length < 2 || newName.length > 32) {
      return res.status(400).json({ success: false, message: 'Nickname 2 dan 32 tagacha belgidan iborat bo‘lishi kerak.' });
    }

    const dup = db.prepare(`
      SELECT id FROM participants
      WHERE league_id = ? AND id != ? AND status != 'removed' AND LOWER(TRIM(player_name)) = LOWER(?)
    `).get(participant.league_id, participantId, newName);
    if (dup) {
      return res.status(400).json({ success: false, message: 'Bu nickname boshqa ishtirokchi tomonidan band qilingan.' });
    }

    let nextClubId = participant.club_id;
    let nextClubName = participant.club_name;
    let nextClubColor = participant.club_badge_color;

    if (req.body?.club_id !== undefined) {
      if (!req.body.club_id) {
        nextClubId = null;
        nextClubName = '';
      } else {
        const club = getClubById(req.body.club_id);
        if (!club) {
          return res.status(400).json({ success: false, message: 'Noto‘g‘ri klub tanlandi.' });
        }
        const holder = findGlobalClubHolder(club.id, participantId);
        if (holder) {
          return res.status(409).json({
            success: false,
            code: 'CLUB_TAKEN',
            takenBy: holder.player_name,
            takenInLeague: holder.league_code,
            message: `Bu klub band (${holder.league_code} Liga)! Uni ${holder.player_name} tanlagan — boshqa klub tanlang.`
          });
        }
        nextClubId = club.id;
        nextClubName = club.name;
        nextClubColor = club.color;
      }
    }

    const nextVipType = req.body?.vip_type !== undefined && ['none', 'tournament', 'permanent'].includes(req.body.vip_type)
      ? req.body.vip_type
      : (participant.vip_type || 'none');
    const nextBasePlayed = req.body?.base_played !== undefined ? Math.max(0, parseInt(req.body.base_played, 10) || 0) : (participant.base_played || 0);
    const nextBaseWon = req.body?.base_won !== undefined ? Math.max(0, parseInt(req.body.base_won, 10) || 0) : (participant.base_won || 0);
    const nextBaseDrawn = req.body?.base_drawn !== undefined ? Math.max(0, parseInt(req.body.base_drawn, 10) || 0) : (participant.base_drawn || 0);
    const nextBaseLost = req.body?.base_lost !== undefined ? Math.max(0, parseInt(req.body.base_lost, 10) || 0) : (participant.base_lost || 0);
    const nextBaseGf = req.body?.base_gf !== undefined ? Math.max(0, parseInt(req.body.base_gf, 10) || 0) : (participant.base_gf || 0);
    const nextBaseGa = req.body?.base_ga !== undefined ? Math.max(0, parseInt(req.body.base_ga, 10) || 0) : (participant.base_ga || 0);
    const nextBasePts = req.body?.base_points !== undefined ? Math.max(0, parseInt(req.body.base_points, 10) || 0) : (participant.base_points || 0);

    const nextFirstName = req.body?.first_name !== undefined
      ? (String(req.body.first_name).trim().slice(0, 64) || null)
      : participant.first_name;
    const nextStatus = req.body?.status !== undefined && ['active', 'waitlist', 'removed', 'withdrawn', 'vacant'].includes(req.body.status)
      ? req.body.status
      : participant.status;
    const nextTelegramId = req.body?.telegram_id !== undefined && String(req.body.telegram_id).trim() !== ''
      ? String(req.body.telegram_id).trim()
      : participant.telegram_id;

    let removedDuplicateId = null;

    const updateTx = db.transaction(() => {
      if (nextTelegramId !== participant.telegram_id) {
        const conflict = db.prepare(`
          SELECT id, status FROM participants
          WHERE league_id = ? AND telegram_id = ? AND id != ?
          LIMIT 1
        `).get(participant.league_id, nextTelegramId, participantId);

        if (conflict) {
          if (conflict.status === 'active') {
            const err = new Error(`Bu Telegram ID (${nextTelegramId}) ushbu ligada boshqa faol ishtirokchiga (#${conflict.id}) biriktirilgan.`);
            err.statusCode = 409;
            throw err;
          }
          const matchRefs = db.prepare(`
            SELECT COUNT(*) as c FROM matches
            WHERE home_participant_id = ? OR away_participant_id = ?
          `).get(conflict.id, conflict.id).c;
          const cupRefs = db.prepare(`
            SELECT COUNT(*) as c FROM cup_matches
            WHERE home_participant_id = ? OR away_participant_id = ?
          `).get(conflict.id, conflict.id).c;

          if (matchRefs === 0 && cupRefs === 0) {
            db.prepare('DELETE FROM participants WHERE id = ?').run(conflict.id);
            removedDuplicateId = conflict.id;
          } else {
            db.prepare('UPDATE participants SET telegram_id = ? WHERE id = ?')
              .run(`archived_${nextTelegramId}_${conflict.id}`, conflict.id);
          }
        }
      }

      db.prepare(`
        UPDATE participants
        SET telegram_id = ?, first_name = ?, player_name = ?, username = ?, status = ?,
            club_id = ?, club_name = ?, club_badge_color = ?,
            vip_type = ?, base_played = ?, base_won = ?, base_drawn = ?, base_lost = ?,
            base_gf = ?, base_ga = ?, base_points = ?
        WHERE id = ?
      `).run(
        nextTelegramId, nextFirstName, newName, newUsername, nextStatus,
        nextClubId, nextClubName, nextClubColor,
        nextVipType, nextBasePlayed, nextBaseWon, nextBaseDrawn, nextBaseLost,
        nextBaseGf, nextBaseGa, nextBasePts, participantId
      );
    });

    updateTx();
    const updated = enrichClubFields(db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId));

    broadcast({ type: 'participants_updated', leagueId: participant.league_id });
    broadcast({ type: 'standings_updated', leagueId: participant.league_id });

    res.json({
      success: true,
      participant: updated,
      removedDuplicateId,
      message: `${newName} ma‘lumotlari yangilandi.`
    });
  } catch (err) {
    console.error('Ishtirokchini tahrirlashda xatolik:', err);
    res.status(err.statusCode || 500).json({ success: false, message: err.message, error: err.message });
  }
});

// 6g2. Quick grant or revoke VIP status for a participant
router.patch('/participants/:id/vip', async (req, res) => {
  try {
    const participantId = parseInt(req.params.id, 10);
    const vipType = String(req.body?.vip_type || 'none').trim().toLowerCase();
    if (!['none', 'tournament', 'permanent'].includes(vipType)) {
      return res.status(400).json({ success: false, message: 'VIP turi noto‘g‘ri (none, tournament, permanent).' });
    }

    const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId);
    if (!participant) {
      return res.status(404).json({ success: false, message: 'Ishtirokchi topilmadi.' });
    }

    const expiresAt = vipType === 'tournament'
      ? new Date(Date.now() + 45 * 24 * 60 * 60 * 1000).toISOString()
      : null;

    db.prepare('UPDATE participants SET vip_type = ?, vip_expires_at = ? WHERE id = ?').run(vipType, expiresAt, participantId);

    if (vipType !== 'none' && /^\d+$/.test(String(participant.telegram_id))) {
      const pLang = getUserLang(db, participant.telegram_id);
      const label = vipType === 'permanent'
        ? t(pLang, 'bot.vipPlanSeason')
        : t(pLang, 'bot.vipPlanHalf');
      const vipDm = pLang === 'pt'
        ? `👑 <b>O Admin concedeu a você o status ${escapeHtml(label)}!</b>\n\nAgora você pode ver rodadas futuras com proteção e solicitar adiamento de partidas.`
        : (pLang === 'en'
          ? `👑 <b>An Admin granted you ${escapeHtml(label)} status!</b>\n\nYou can now preview future rounds with screenshot protection and submit match postpone requests.`
          : `👑 <b>Admin sizga ${escapeHtml(label)} maqomini berdi!</b>\n\nEndi kelajak turlarni himoyalangan tarzda ko‘rishingiz va o‘yin ko‘chirish so‘rovini yuborishingiz mumkin.`);
      sendTelegramNotification(
        participant.telegram_id,
        vipDm,
        { inline_keyboard: [[createAppButton(t(pLang, 'bot.openAppBtn'), config.miniAppUrl)]] }
      ).catch(() => { });
    }

    broadcast({ type: 'participants_updated', leagueId: participant.league_id });
    broadcast({ type: 'standings_updated', leagueId: participant.league_id });

    const labelUz = vipType === 'permanent' ? 'Doimiy VIP berildi' : (vipType === 'tournament' ? '1 turnirlik VIP berildi' : 'VIP olib tashlandi');
    res.json({ success: true, vip_type: vipType, message: `${participant.player_name}: ${labelUz}.` });
  } catch (err) {
    console.error('VIP yangilashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6h. Promote specific player from waitlist to active roster
router.post('/waitlist/:id/promote', (req, res) => {
  try {
    const participantId = parseInt(req.params.id, 10);
    const player = db.prepare("SELECT * FROM participants WHERE id = ? AND status = 'waitlist'").get(participantId);
    if (!player) {
      return res.status(404).json({ success: false, message: 'Kutish ro‘yxatidagi ishtirokchi topilmadi.' });
    }

    const promoteTx = db.transaction(() => {
      db.prepare("UPDATE participants SET status = 'active', waitlist_order = 0 WHERE id = ?").run(participantId);
      const remaining = db.prepare(`
        SELECT id FROM participants
        WHERE league_id = ? AND status = 'waitlist'
        ORDER BY waitlist_order ASC
      `).all(player.league_id);
      const upd = db.prepare('UPDATE participants SET waitlist_order = ? WHERE id = ?');
      remaining.forEach((w, idx) => upd.run(idx + 1, w.id));
    });
    promoteTx();

    // Auto-inherit any orphaned unplayed match slot in this league
    let inherited = { inherited: false, count: 0 };
    try {
      inherited = autoInheritOrphanedSlot(player.league_id, participantId);
    } catch (slotErr) {
      console.warn('Auto-inherit slot warning (waitlist promote):', slotErr.message);
    }

    if (/^\d+$/.test(String(player.telegram_id))) {
      const pLang = getUserLang(db, player.telegram_id);
      const promoteDm = pLang === 'pt'
        ? `🎉 <b>Parabéns!</b>\n\nO Admin promoveu você da fila de espera para o elenco principal: <b>${escapeHtml(player.player_name)}</b>` +
          (inherited.count > 0 ? `\n<b>${inherited.count}</b> partidas não jogadas foram vinculadas automaticamente a você!` : '')
        : (pLang === 'en'
          ? `🎉 <b>Congratulations!</b>\n\nAn Admin promoted you from the waiting list to the main roster: <b>${escapeHtml(player.player_name)}</b>` +
            (inherited.count > 0 ? `\n<b>${inherited.count}</b> unplayed match(es) have been linked to you automatically!` : '')
          : `🎉 <b>Tabriklaymiz!</b>\n\nAdmin sizni kutish ro‘yxatidan asosiy tarkibga qabul qildi: <b>${escapeHtml(player.player_name)}</b>` +
            (inherited.count > 0 ? `\nSizga <b>${inherited.count} ta</b> o‘ynalmagan uchrashuv avtomatik biriktirildi!` : ''));
      sendTelegramNotification(
        player.telegram_id,
        promoteDm,
        { inline_keyboard: [[createAppButton(t(pLang, 'bot.openAppBtn'), config.miniAppUrl)]] }
      ).catch(() => { });
    }

    broadcast({ type: 'participants_updated', leagueId: player.league_id });
    broadcast({ type: 'standings_updated', leagueId: player.league_id });
    if (inherited.count > 0) {
      broadcast({ type: 'match_event', leagueId: player.league_id, reason: 'slot_inherited' });
    }

    res.json({
      success: true,
      inheritedMatchesCount: inherited.count,
      message: inherited.count > 0
        ? `${player.player_name} asosiy tarkibga qabul qilindi (${inherited.count} ta o‘ynalmagan tur avtomatik biriktirildi)!`
        : `${player.player_name} asosiy tarkibga qabul qilindi!`
    });
  } catch (err) {
    console.error('Kutish ro‘yxatidan qabul qilishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6i. Delete player from waitlist
router.delete('/waitlist/:id', (req, res) => {
  try {
    const participantId = parseInt(req.params.id, 10);
    const player = db.prepare("SELECT * FROM participants WHERE id = ? AND status = 'waitlist'").get(participantId);
    if (!player) {
      return res.status(404).json({ success: false, message: 'Kutish ro‘yxatidagi ishtirokchi topilmadi.' });
    }

    const delTx = db.transaction(() => {
      db.prepare("UPDATE participants SET status = 'removed', waitlist_order = 0 WHERE id = ?").run(participantId);
      const remaining = db.prepare(`
        SELECT id FROM participants
        WHERE league_id = ? AND status = 'waitlist'
        ORDER BY waitlist_order ASC
      `).all(player.league_id);
      const upd = db.prepare('UPDATE participants SET waitlist_order = ? WHERE id = ?');
      remaining.forEach((w, idx) => upd.run(idx + 1, w.id));
    });
    delTx();

    broadcast({ type: 'participants_updated', leagueId: player.league_id });

    res.json({
      success: true,
      message: `${player.player_name} kutish ro‘yxatidan o‘chirildi.`
    });
  } catch (err) {
    console.error('Kutish ro‘yxatidan o‘chirishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6j-0. Dedicated Admin Settings endpoint (POST & PUT /api/admin/settings)
// Persists rules_text cleanly into system_settings + syncs active leagues.rules
function handleSaveGlobalSettings(req, res) {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Ruxsat berilmagan. Faqat adminlar sozlamalarni o‘zgartira oladi.'
      });
    }

    const rawRules = req.body?.rules_text !== undefined ? req.body.rules_text : req.body?.rules;
    if (rawRules === undefined || rawRules === null) {
      return res.status(400).json({ success: false, message: 'Qoidalar matni (rules_text) kiritilmadi.' });
    }

    const trimmed = String(rawRules).trim();
    if (!trimmed) {
      return res.status(400).json({ success: false, message: 'Qoidalar matni bo‘sh bo‘lishi mumkin emas.' });
    }
    if (trimmed.length > 15000) {
      return res.status(400).json({ success: false, message: 'Qoidalar matni 15 000 belgidan oshmasligi kerak.' });
    }

    const savedText = db.setRulesText(trimmed);
    broadcast({ type: 'league_updated', rulesUpdated: true });

    res.json({
      success: true,
      rules_text: savedText,
      message: 'Qoidalar saqlandi'
    });
  } catch (err) {
    console.error('Global sozlamalarni saqlashda xatolik:', err);
    res.status(500).json({ success: false, message: 'Qoidalarni saqlashda xatolik: ' + err.message });
  }
}

router.post('/settings', handleSaveGlobalSettings);
router.put('/settings', handleSaveGlobalSettings);

// 6j-0b. Global Winter Snow toggle (POST /api/admin/snow — Admin-only)
router.post('/snow', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Ruxsat berilmagan. Faqat adminlar qishki qor rejimini o‘zgartira oladi.'
      });
    }
    const enabled = req.body?.enabled === true || req.body?.enabled === 1 || req.body?.enabled === '1' || req.body?.enabled === 'true';
    db.setSnowEnabled(enabled);
    scheduleNeonSync('snow_settings');
    broadcast({ type: 'snow_updated', enabled });
    res.json({
      success: true,
      enabled,
      snowEnabled: enabled,
      message: enabled
        ? 'Qishki qor rejimi barcha foydalanuvchilar uchun yoqildi.'
        : "Qishki qor rejimi barcha foydalanuvchilar uchun o'chirildi."
    });
  } catch (err) {
    console.error('Snow toggle xatoligi:', err);
    res.status(500).json({ success: false, message: 'Qishki qor sozlamasini saqlashda xatolik.' });
  }
});

// 6j. Update league settings (name, season, limit, registration_open, paid_entry_enabled, match_duration, rules, payment cards)
router.put('/league/settings', (req, res) => {
  try {
    const league = req.body?.id
      ? db.prepare('SELECT * FROM leagues WHERE id = ?').get(parseInt(req.body.id, 10))
      : resolveLeague(req.body?.league_code || req.query.league || 'A');

    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }

    const {
      name,
      season,
      participant_limit,
      registration_open,
      paid_entry_enabled,
      match_duration,
      rules,
      status,
      entry_fee_uzs,
      entry_fee_kgs,
      uzs_card_number,
      uzs_card_owner,
      kgs_card_number,
      kgs_card_owner
    } = req.body || {};

    const nextName = name !== undefined ? String(name).trim() : league.name;
    const nextSeason = season !== undefined ? String(season).trim() : league.season;
    if (!nextName || !nextSeason) {
      return res.status(400).json({ success: false, message: 'Liga nomi va mavsum nomi bo‘sh bo‘lishi mumkin emas.' });
    }

    let nextLimit = league.participant_limit;
    if (participant_limit !== undefined && participant_limit !== null && participant_limit !== '') {
      const parsedLimit = parseInt(participant_limit, 10);
      if (!Number.isFinite(parsedLimit) || parsedLimit < 2 || parsedLimit > 64) {
        return res.status(400).json({ success: false, message: 'Ishtirokchilar limiti 2 dan 64 gacha bo‘lishi kerak.' });
      }
      nextLimit = parsedLimit;
    }

    let nextDuration = league.match_duration || 10;
    if (match_duration !== undefined && match_duration !== null && match_duration !== '') {
      const parsedDur = parseInt(match_duration, 10);
      if (!Number.isFinite(parsedDur) || parsedDur < 5 || parsedDur > 30) {
        return res.status(400).json({ success: false, message: 'O‘yin davomiyligi 5 dan 30 daqiqagacha bo‘lishi kerak.' });
      }
      nextDuration = parsedDur;
    }

    const currentPayCfg = getPaymentConfig(league);

    let nextFeeUzs = league.entry_fee_uzs || currentPayCfg.entry_fee_uzs;
    if (entry_fee_uzs !== undefined && entry_fee_uzs !== null && entry_fee_uzs !== '') {
      const parsed = parseInt(entry_fee_uzs, 10);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000000) {
        return res.status(400).json({ success: false, message: "UZS kirish to'lovi 0 dan 10 000 000 so'mgacha bo'lishi kerak." });
      }
      nextFeeUzs = parsed;
    }

    let nextFeeKgs = league.entry_fee_kgs || currentPayCfg.entry_fee_kgs;
    if (entry_fee_kgs !== undefined && entry_fee_kgs !== null && entry_fee_kgs !== '') {
      const parsed = parseInt(entry_fee_kgs, 10);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000000) {
        return res.status(400).json({ success: false, message: "KGS kirish to'lovi 0 dan 1 000 000 somgacha bo'lishi kerak." });
      }
      nextFeeKgs = parsed;
    }

    const nextUzsCard = uzs_card_number !== undefined ? String(uzs_card_number).trim().slice(0, 64) : (league.uzs_card_number || '');
    const nextUzsOwner = uzs_card_owner !== undefined ? String(uzs_card_owner).trim().slice(0, 80) : (league.uzs_card_owner || '');
    const nextKgsCard = kgs_card_number !== undefined ? String(kgs_card_number).trim().slice(0, 64) : (league.kgs_card_number || '');
    const nextKgsOwner = kgs_card_owner !== undefined ? String(kgs_card_owner).trim().slice(0, 80) : (league.kgs_card_owner || '');

    const nextRegOpen = registration_open !== undefined
      ? (registration_open ? 1 : 0)
      : (league.registration_open !== undefined ? league.registration_open : 1);

    const nextPaidEntry = paid_entry_enabled !== undefined
      ? (paid_entry_enabled ? 1 : 0)
      : (league.paid_entry_enabled === 1 ? 1 : 0);

    const incomingRules = req.body?.rules_text !== undefined ? req.body.rules_text : rules;
    const nextRules = incomingRules !== undefined ? (String(incomingRules).trim() || db.getRulesText()) : db.getRulesText();
    const allowedStatuses = ['registration', 'active', 'completed'];
    const nextStatus = (status && allowedStatuses.includes(status)) ? status : league.status;

    db.prepare(`
      UPDATE leagues
      SET name = ?,
          season = ?,
          participant_limit = ?,
          registration_open = ?,
          paid_entry_enabled = ?,
          match_duration = ?,
          rules = ?,
          status = ?,
          entry_fee_uzs = ?,
          entry_fee_kgs = ?,
          uzs_card_number = ?,
          uzs_card_owner = ?,
          kgs_card_number = ?,
          kgs_card_owner = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      nextName, nextSeason, nextLimit, nextRegOpen, nextPaidEntry, nextDuration, nextRules, nextStatus,
      nextFeeUzs, nextFeeKgs, nextUzsCard, nextUzsOwner, nextKgsCard, nextKgsOwner,
      league.id
    );

    if (incomingRules !== undefined) {
      db.setRulesText(nextRules);
    }

    // Sync paid_entry_enabled & card details across all active divisions so global payment gate is consistent
    if (paid_entry_enabled !== undefined || uzs_card_number !== undefined || kgs_card_number !== undefined) {
      db.prepare(`
        UPDATE leagues
        SET paid_entry_enabled = ?,
            entry_fee_uzs = ?,
            entry_fee_kgs = ?,
            uzs_card_number = ?,
            uzs_card_owner = ?,
            kgs_card_number = ?,
            kgs_card_owner = ?
        WHERE status != 'completed'
      `).run(nextPaidEntry, nextFeeUzs, nextFeeKgs, nextUzsCard, nextUzsOwner, nextKgsCard, nextKgsOwner);
    }

    const updated = db.prepare('SELECT * FROM leagues WHERE id = ?').get(league.id);
    const updatedPayCfg = getPaymentConfig(updated);
    broadcast({ type: 'league_updated', leagueId: league.id });

    res.json({
      success: true,
      league: {
        ...updated,
        code: (updated.code || 'A').toUpperCase(),
        paid_entry_enabled: updated.paid_entry_enabled === 1,
        match_duration: updated.match_duration || 10,
        entry_fee_uzs: updatedPayCfg.entry_fee_uzs,
        entry_fee_kgs: updatedPayCfg.entry_fee_kgs,
        uzs_card_number: updatedPayCfg.uzs_card_number,
        uzs_card_owner: updatedPayCfg.uzs_card_owner,
        kgs_card_number: updatedPayCfg.kgs_card_number,
        kgs_card_owner: updatedPayCfg.kgs_card_owner,
        registration_open: updated.registration_open !== 0,
        roundLocks: parseRoundLocks(updated)
      },
      message: 'Liga sozlamalari muvaffaqiyatli saqlandi!'
    });
  } catch (err) {
    console.error('Liga sozlamalarini saqlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6n. One-click Champions League (Top 1-4) & Challenge League (5-8) Generator across divisions
router.post('/cups/generate', (req, res) => {
  try {
    const type = req.body?.type === 'challenge' ? 'challenge' : 'ucl';
    const isUcl = type === 'ucl';
    const cupName = isUcl ? 'Chempionlar Ligasi (ChL)' : 'Chellenj Liga';

    const divisions = listActiveDivisions();
    const qualified = [];

    for (const div of divisions) {
      const activeP = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'active'").all(div.id);
      if (activeP.length === 0) continue;
      const matches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(div.id);
      const standings = calculateStandings(activeP, matches);
      const slice = isUcl ? standings.slice(0, 4) : standings.slice(4, 8);
      for (const s of slice) {
        qualified.push({ ...s, division: div.code });
      }
    }

    if (qualified.length < 2) {
      return res.status(400).json({
        success: false,
        message: `${cupName} yaratish uchun ligalarda kamida 2 ta mos o‘rin egasi (${isUcl ? '1–4-o‘rinlar' : '5–8-o‘rinlar'}) bo‘lishi kerak.`
      });
    }

    const seasonRef = divisions[0]?.season || '1-Mavsum (2026)';
    let cupId = null;
    let totalMatches = 0;

    const createCupTx = db.transaction(() => {
      db.prepare("UPDATE cup_tournaments SET status = 'completed' WHERE type = ? AND status = 'active'").run(type);
      const info = db.prepare(
        "INSERT INTO cup_tournaments (type, name, season, status) VALUES (?, ?, ?, 'active')"
      ).run(type, cupName, seasonRef);
      cupId = info.lastInsertRowid;

      const insMatch = db.prepare(`
        INSERT INTO cup_matches (cup_id, stage, group_name, match_order, home_participant_id, away_participant_id, status)
        VALUES (?, ?, ?, ?, ?, ?, 'scheduled')
      `);

      // If >= 6 teams -> split into 2 or 4 balanced groups (Group Stage -> Playoff)
      // If 2..5 teams -> direct knockout / group round-robin
      if (qualified.length >= 6) {
        const groupCount = qualified.length >= 12 ? 4 : 2;
        const groupLetters = ['A', 'B', 'C', 'D'].slice(0, groupCount);
        const groups = groupLetters.map(() => []);
        qualified.forEach((team, idx) => {
          groups[idx % groupCount].push(team);
        });

        let order = 1;
        groups.forEach((gTeams, gIdx) => {
          const gName = groupLetters[gIdx];
          for (let i = 0; i < gTeams.length; i++) {
            for (let j = i + 1; j < gTeams.length; j++) {
              insMatch.run(cupId, 'group', gName, order++, gTeams[i].participant_id, gTeams[j].participant_id);
              totalMatches++;
            }
          }
        });
      } else if (qualified.length === 4) {
        // Direct Semi-Finals
        insMatch.run(cupId, 'semi', null, 1, qualified[0].participant_id, qualified[3].participant_id);
        insMatch.run(cupId, 'semi', null, 2, qualified[1].participant_id, qualified[2].participant_id);
        totalMatches = 2;
      } else if (qualified.length === 2) {
        insMatch.run(cupId, 'final', null, 1, qualified[0].participant_id, qualified[1].participant_id);
        totalMatches = 1;
      } else {
        // 3 or 5 teams -> single group A
        let order = 1;
        for (let i = 0; i < qualified.length; i++) {
          for (let j = i + 1; j < qualified.length; j++) {
            insMatch.run(cupId, 'group', 'A', order++, qualified[i].participant_id, qualified[j].participant_id);
            totalMatches++;
          }
        }
      }
    });

    createCupTx();
    notifyCupDraw(cupId).catch(() => { });
    broadcast({ type: 'cups_updated', cupId, cupType: type });

    res.json({
      success: true,
      cupId,
      teamsCount: qualified.length,
      totalMatches,
      message: `${cupName} yaratildi! ${qualified.length} ta jamoa va ${totalMatches} ta uchrashuv tuzildi.`
    });
  } catch (err) {
    console.error('Kubok yaratishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Kubok yaratishda xatolik: ' + err.message });
  }
});

// 6o. Update cup match score
router.put('/cups/matches/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const match = db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(id);
    if (!match) {
      return res.status(404).json({ success: false, message: 'Kubok uchrashuvi topilmadi.' });
    }

    const h = parseInt(req.body?.home_score, 10);
    const a = parseInt(req.body?.away_score, 10);
    const st = req.body?.status === 'scheduled' ? 'scheduled' : 'finished';

    if (st === 'finished' && (isNaN(h) || isNaN(a) || h < 0 || a < 0)) {
      return res.status(400).json({ success: false, message: 'Hisob to‘g‘ri raqamlarda kiritilishi shart.' });
    }

    db.prepare(`
      UPDATE cup_matches
      SET home_score = ?, away_score = ?, status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(st === 'scheduled' ? null : h, st === 'scheduled' ? null : a, st, id);

    broadcast({ type: 'cups_updated', cupId: match.cup_id });
    res.json({ success: true, message: 'Kubok uchrashuvi natijasi saqlandi!' });
  } catch (err) {
    console.error('Kubok o‘yinini yangilashda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

// 6p. Advance Cup groups / semi-finals to next knockout stage
router.post('/cups/:id/advance-playoffs', (req, res) => {
  try {
    const cupId = parseInt(req.params.id, 10);
    const cup = db.prepare('SELECT * FROM cup_tournaments WHERE id = ?').get(cupId);
    if (!cup) {
      return res.status(404).json({ success: false, message: 'Kubok topilmadi.' });
    }

    const allMatches = db.prepare(`
      SELECT cm.*,
             h.player_name as home_player_name, h.club_id as home_club_id, h.club_name as home_club_name, h.club_badge_color as home_badge_color,
             a.player_name as away_player_name, a.club_id as away_club_id, a.club_name as away_club_name, a.club_badge_color as away_badge_color
      FROM cup_matches cm
      LEFT JOIN participants h ON cm.home_participant_id = h.id
      LEFT JOIN participants a ON cm.away_participant_id = a.id
      WHERE cm.cup_id = ?
    `).all(cupId).map(enrichCupMatch);

    const semis = allMatches.filter(m => m.stage === 'semi');
    const finals = allMatches.filter(m => m.stage === 'final');
    const ins = db.prepare(`
      INSERT INTO cup_matches (cup_id, stage, group_name, match_order, home_participant_id, away_participant_id, status)
      VALUES (?, ?, NULL, ?, ?, ?, 'scheduled')
    `);

    if (semis.length >= 2 && finals.length === 0) {
      const winners = semis.filter(s => s.status === 'finished' && s.home_score !== null && s.away_score !== null).map(s =>
        s.home_score >= s.away_score ? s.home_participant_id : s.away_participant_id
      );
      if (winners.length < 2) {
        return res.status(400).json({ success: false, message: 'Final tuzish uchun avval yarim final o‘yinlarini yakunlang.' });
      }
      ins.run(cupId, 'final', 1, winners[0], winners[1]);
      broadcast({ type: 'cups_updated', cupId });
      return res.json({ success: true, message: 'Final uchrashuvi yaratildi!' });
    }

    if (semis.length === 0) {
      const groupMatches = allMatches.filter(m => m.stage === 'group');
      const tables = buildGroupTables(groupMatches);
      const groupKeys = Object.keys(tables).sort();
      const advancers = [];
      for (const g of groupKeys) {
        advancers.push(...tables[g].slice(0, 2));
      }
      if (advancers.length < 2) {
        return res.status(400).json({ success: false, message: 'Pley-off uchun yetarli guruh jamoalari topilmadi.' });
      }
      if (advancers.length >= 4) {
        ins.run(cupId, 'semi', 1, advancers[0].participant_id, advancers[3].participant_id);
        ins.run(cupId, 'semi', 2, advancers[1].participant_id, advancers[2].participant_id);
        broadcast({ type: 'cups_updated', cupId });
        return res.json({ success: true, message: 'Yarim final juftliklari yaratildi!' });
      } else {
        ins.run(cupId, 'final', 1, advancers[0].participant_id, advancers[1].participant_id);
        broadcast({ type: 'cups_updated', cupId });
        return res.json({ success: true, message: 'Final uchrashuvi yaratildi!' });
      }
    }

    return res.status(400).json({ success: false, message: 'Final bosqichi allaqachon yaratilgan.' });
  } catch (err) {
    console.error('Pley-off yaratishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

// 6q. Resolve VIP Postpone Request (approve / reject)
router.post('/postpones/:id/resolve', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const action = req.body?.action === 'approve' ? 'approved' : 'rejected';
    const note = String(req.body?.admin_note || '').trim().slice(0, 200);

    const pr = db.prepare(`
      SELECT pr.*, m.round,
             h.player_name as home_name, h.telegram_id as home_tg,
             a.player_name as away_name, a.telegram_id as away_tg
      FROM postpone_requests pr
      JOIN matches m ON pr.match_id = m.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE pr.id = ?
    `).get(id);

    if (!pr) {
      return res.status(404).json({ success: false, message: 'Ko‘chirish so‘rovi topilmadi.' });
    }

    db.prepare(`
      UPDATE postpone_requests
      SET status = ?, admin_note = ?, reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(action, note || null, id);

    if (action === 'approved' && pr.proposed_time) {
      db.prepare('UPDATE matches SET scheduled_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(pr.proposed_time, pr.match_id);
    }

    for (const tg of [pr.home_tg, pr.away_tg]) {
      if (tg && /^\d+$/.test(String(tg))) {
        const pLang = getUserLang(db, tg);
        const statusMsg = pLang === 'pt'
          ? (action === 'approved'
            ? `✅ <b>Solicitação de adiamento aprovada!</b>\n\n⚔️ Rodada ${pr.round}: <b>${escapeHtml(pr.home_name)}</b> vs <b>${escapeHtml(pr.away_name)}</b>${pr.proposed_time ? `\n🕒 Novo horário: <b>${escapeHtml(pr.proposed_time)}</b>` : ''}${note ? `\n💬 Admin: ${escapeHtml(note)}` : ''}`
            : `❌ <b>Solicitação de adiamento recusada.</b>\n\n⚔️ Rodada ${pr.round}: <b>${escapeHtml(pr.home_name)}</b> vs <b>${escapeHtml(pr.away_name)}</b>${note ? `\n📝 Motivo: ${escapeHtml(note)}` : ''}`)
          : (pLang === 'en'
            ? (action === 'approved'
              ? `✅ <b>Match postpone request approved!</b>\n\n⚔️ Round ${pr.round}: <b>${escapeHtml(pr.home_name)}</b> vs <b>${escapeHtml(pr.away_name)}</b>${pr.proposed_time ? `\n🕒 New time: <b>${escapeHtml(pr.proposed_time)}</b>` : ''}${note ? `\n💬 Admin: ${escapeHtml(note)}` : ''}`
              : `❌ <b>Match postpone request rejected.</b>\n\n⚔️ Round ${pr.round}: <b>${escapeHtml(pr.home_name)}</b> vs <b>${escapeHtml(pr.away_name)}</b>${note ? `\n📝 Reason: ${escapeHtml(note)}` : ''}`)
            : (action === 'approved'
              ? `✅ <b>O‘yinni ko‘chirish so‘rovi tasdiqlandi!</b>\n\n⚔️ ${pr.round}-tur: <b>${escapeHtml(pr.home_name)}</b> vs <b>${escapeHtml(pr.away_name)}</b>${pr.proposed_time ? `\n🕒 Yangi vaqt: <b>${escapeHtml(pr.proposed_time)}</b>` : ''}${note ? `\n💬 Admin: ${escapeHtml(note)}` : ''}`
              : `❌ <b>O‘yinni ko‘chirish so‘rovi rad etildi.</b>\n\n⚔️ ${pr.round}-tur: <b>${escapeHtml(pr.home_name)}</b> vs <b>${escapeHtml(pr.away_name)}</b>${note ? `\n📝 Sabab: ${escapeHtml(note)}` : ''}`));
        sendTelegramNotification(tg, statusMsg).catch(() => { });
      }
    }

    broadcast({ type: 'match_event', leagueId: pr.league_id });
    res.json({ success: true, message: action === 'approved' ? 'O‘yinni ko‘chirish tasdiqlandi!' : 'So‘rov rad etildi.' });
  } catch (err) {
    console.error('Postpone hal qilishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

// 6r. Approve or Reject Puskas Goal Video
router.post('/puskas/:id/resolve', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const action = req.body?.action === 'approve' ? 'approved' : 'rejected';

    const goal = db.prepare('SELECT * FROM puskas_goals WHERE id = ?').get(id);
    if (!goal) {
      return res.status(404).json({ success: false, message: 'Puskas goli topilmadi.' });
    }

    db.prepare('UPDATE puskas_goals SET status = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?').run(action, id);

    if (/^\d+$/.test(String(goal.telegram_id))) {
      const pLang = getUserLang(db, goal.telegram_id);
      const msg = pLang === 'pt'
        ? (action === 'approved'
          ? `🎬 <b>Parabéns! Seu gol Puskás foi aprovado!</b>\n\n⚽ "${escapeHtml(goal.title)}" já está visível para todos os participantes.`
          : `❌ <b>Seu gol Puskás foi recusado:</b> "${escapeHtml(goal.title)}".`)
        : (pLang === 'en'
          ? (action === 'approved'
            ? `🎬 <b>Congratulations! Your Puskas goal was approved!</b>\n\n⚽ "${escapeHtml(goal.title)}" is now live for everyone to vote on.`
            : `❌ <b>Your Puskas goal was rejected:</b> "${escapeHtml(goal.title)}".`)
          : (action === 'approved'
            ? `🎬 <b>Tabriklaymiz! Puskas golingiz tasdiqlandi!</b>\n\n⚽ "${escapeHtml(goal.title)}" endi barcha ishtirokchilarga ko‘rinmoqda.`
            : `❌ <b>Puskas golingiz rad etildi:</b> "${escapeHtml(goal.title)}".`));
      sendTelegramNotification(goal.telegram_id, msg).catch(() => { });
    }

    broadcast({ type: 'puskas_updated', goalId: id });
    res.json({ success: true, message: action === 'approved' ? 'Puskas goli tasdiqlandi!' : 'Puskas goli rad etildi.' });
  } catch (err) {
    console.error('Puskas hal qilishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

// 6k. List pending and recent payment requests (Admin-only)
router.get('/payments', (req, res) => {
  try {
    let league = db.prepare("SELECT id FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    if (!league) {
      league = db.prepare("SELECT id FROM leagues ORDER BY id DESC LIMIT 1").get();
    }
    if (!league) {
      return res.json({ success: true, payments: [], pendingCount: 0 });
    }

    const payments = db.prepare(`
      SELECT * FROM payment_requests
      WHERE league_id = ?
      ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, id DESC
      LIMIT 100
    `).all(league.id);

    const pendingCount = payments.filter(p => p.status === 'pending').length;

    res.json({
      success: true,
      leagueId: league.id,
      payments,
      pendingCount
    });
  } catch (err) {
    console.error("To'lov so'rovlarini olishda xatolik:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6l. Approve a pending payment request (adds player to participants/waitlist, broadcasts & notifies via bot)
router.post('/payments/:id/approve', async (req, res) => {
  try {
    const result = await approvePaymentRequest(req.params.id);
    return res.status(result.statusCode || (result.success ? 200 : 400)).json(result);
  } catch (err) {
    console.error("To'lovni tasdiqlashda xatolik:", err);
    res.status(500).json({ success: false, message: "Server xatoligi: " + err.message });
  }
});

// 6m. Reject a pending payment request with reason (notifies player via bot)
router.post('/payments/:id/reject', async (req, res) => {
  try {
    const result = await rejectPaymentRequest(req.params.id, req.body?.reason || '');
    return res.status(result.statusCode || (result.success ? 200 : 400)).json(result);
  } catch (err) {
    console.error("To'lovni rad etishda xatolik:", err);
    res.status(500).json({ success: false, message: "Server xatoligi: " + err.message });
  }
});

// 7. Advance round
router.post('/advance-round', (req, res) => {
  try {
    const league = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }

    const nextRound = league.current_round + 1;
    if (nextRound > league.total_rounds) {
      return res.status(400).json({ success: false, message: 'Bu yakuniy tur edi. Mavsumni yakunlashingiz mumkin.' });
    }

    db.prepare('UPDATE leagues SET current_round = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nextRound, league.id);
    broadcast({ type: 'round_advanced', newRound: nextRound });

    res.json({ success: true, message: `${nextRound}-Tur boshlandi!`, currentRound: nextRound });
  } catch (err) {
    console.error('Turni o‘zgartirishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7.5 Save Season Launch Premiere settings (Admin only, server-time gate + VIP 24h early access)
router.post('/premiere', (req, res) => {
  try {
    const body = req.body || {};
    const updated = savePremiereConfig({
      enabled: body.enabled,
      open_at: body.open_at !== undefined ? body.open_at : body.openAt,
      title: body.title,
      openNow: Boolean(body.openNow || body.open_now),
      resetNotifications: Boolean(body.resetNotifications)
    });

    const msg = (body.openNow || body.open_now)
      ? 'Yangi mavsum hoziroq barcha uchun ochildi!'
      : (updated.enabled
        ? 'Premyera vaqti saqlandi va yoqildi!'
        : "Premyera rejimi o'chirildi.");

    res.json({
      success: true,
      premiere: updated,
      message: msg
    });
  } catch (err) {
    console.error('Premyera sozlamalarini saqlashda xatolik:', err);
    res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || 'Premyera sozlamalarini saqlashda xatolik yuz berdi.'
    });
  }
});

// 8. Complete season & archive (ignores withdrawn/vacant matches, returns blockingMatches, supports force=true)
router.post('/complete-season', (req, res) => {
  try {
    const requestedLeague = req.body?.league_code || req.body?.league_id || null;
    let league = requestedLeague
      ? resolveLeague(requestedLeague)
      : db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();

    const code = league ? (league.code || 'A').toUpperCase() : String(requestedLeague || 'A').toUpperCase();
    if (league && league.status === 'completed') {
      return res.json({
        success: true,
        alreadyCompleted: true,
        leagueId: league.id,
        leagueCode: code,
        message: `${code} Liga (${league.season}) allaqachon yakunlangan va arxivga saqlangan.`
      });
    }

    if (!league) {
      const latest = db.prepare("SELECT * FROM leagues ORDER BY id DESC LIMIT 1").get();
      return res.json({
        success: true,
        alreadyCompleted: true,
        message: latest ? `${latest.season} allaqachon yakunlangan va arxivga saqlangan.` : 'Hech qanday faol liga topilmadi.'
      });
    }

    const force = req.body?.force === true || req.body?.force === '1' || req.body?.force === 1;

    // Check ONLY matches where BOTH participants are strictly 'active' and match is not finished/confirmed/cancelled.
    // Matches against 'withdrawn', 'vacant', 'removed', or 'archived' participants NEVER block season completion.
    const rawBlocking = db.prepare(`
      SELECT
        m.id, m.round, m.status, m.home_score, m.away_score,
        h.club_name as home_club, h.player_name as home_name,
        a.club_name as away_club, a.player_name as away_name
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ?
        AND h.status = 'active'
        AND a.status = 'active'
        AND LOWER(COALESCE(m.status, 'scheduled')) NOT IN ('finished', 'confirmed', 'cancelled')
      ORDER BY m.round ASC, m.id ASC
    `).all(league.id);

    const statusMap = {
      scheduled: "o'ynalmagan",
      submitted: 'tasdiqlanmagan',
      disputed: 'bahsli',
      postponed: 'qoldirilgan'
    };

    const blockingMatches = rawBlocking.map((bm) => {
      const homeLabel = bm.home_club || bm.home_name || 'Mezbon';
      const awayLabel = bm.away_club || bm.away_name || 'Mehmon';
      const stTxt = statusMap[String(bm.status || '').toLowerCase()] || 'tasdiqlanmagan';
      return {
        id: bm.id,
        round: bm.round,
        status: bm.status,
        home_club: homeLabel,
        away_club: awayLabel,
        label: `${bm.round}-tur: ${homeLabel} vs ${awayLabel} — ${stTxt}`
      };
    });

    if (blockingMatches.length > 0 && !force) {
      return res.status(400).json({
        success: false,
        code: 'BLOCKING_MATCHES',
        canForce: true,
        leagueId: league.id,
        leagueCode: code,
        blockingCount: blockingMatches.length,
        blockingMatches,
        message: `${code} Ligada ${blockingMatches.length} ta yakunlanmagan/tasdiqlanmagan o'yin qolgan. Avval ularni yoping yoki majburiy yakunlang.`
      });
    }

    // Compute standings snapshot before archiving participants
    const standingsParticipants = db.prepare(
      "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn')"
    ).all(league.id);

    const detailedMatches = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_name, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.club_name as away_club, a.telegram_id as away_tg
      FROM matches m
      LEFT JOIN participants h ON m.home_participant_id = h.id
      LEFT JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ?
      ORDER BY m.round ASC, m.id ASC
    `).all(league.id);

    const finalStandings = calculateStandings(standingsParticipants, detailedMatches);
    const activeStandings = finalStandings.filter(s => s.status !== 'withdrawn');
    const winner = activeStandings[0] || finalStandings[0] || null;
    const topScorer = [...activeStandings].sort((a, b) => (b.goals_for || 0) - (a.goals_for || 0))[0] || null;
    const playedPlayers = activeStandings.filter(s => (s.played || 0) > 0);
    const bestDefense = [...playedPlayers].sort((a, b) => (a.goals_against || 0) - (b.goals_against || 0))[0] || null;

    // 1. Store permanently into season_archives (idempotent)
    const existingArchive = db.prepare('SELECT id FROM season_archives WHERE league_id = ?').get(league.id);
    if (!existingArchive) {
      const awards = {
        winner: winner ? { player: winner.player_name, club: winner.club_name, points: winner.points } : null,
        topScorer: topScorer && topScorer.goals_for > 0 ? { player: topScorer.player_name, club: topScorer.club_name, goals: topScorer.goals_for } : null,
        bestDefense: bestDefense ? { player: bestDefense.player_name, club: bestDefense.club_name, conceded: bestDefense.goals_against } : null
      };

      db.prepare(`
        INSERT INTO season_archives (
          league_id, league_name, season, total_rounds,
          winner_name, winner_club, standings_json, matches_json, awards_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        league.id,
        league.name,
        league.season,
        league.total_rounds,
        winner ? winner.player_name : null,
        winner ? winner.club_name : null,
        JSON.stringify(finalStandings),
        JSON.stringify(detailedMatches),
        JSON.stringify(awards)
      );

      console.log(`📦 [SEASON ARCHIVED] ${code} Liga • ${league.season} (Liga #${league.id}) natijalari muvaffaqiyatli arxivlandi.`);
    }

    // 2. Award rotating reigning title for this league (league_A/B/C/D) BEFORE archiving participants
    const winnerParticipantId = winner ? (winner.participant_id || winner.id) : null;
    let titleAwarded = null;
    if (winnerParticipantId && ['A', 'B', 'C', 'D'].includes(code)) {
      try {
        titleAwarded = awardReigningTitle({
          titleKey: `league_${code}`,
          participantId: winnerParticipantId,
          seasonLabel: league.season || ''
        });
      } catch (titleErr) {
        console.warn(`⚠️ [ReigningTitle] league_${code} taqdirlash xatoligi:`, titleErr.message);
      }
    }

    // 3. Mark league as completed — DO NOT archive participants yet!
    // Players remain `status = 'active'` so final standings (e.g. B Liga 10/10) stay visible
    // and players remain recognized until Admin explicitly triggers "Yangi mavsum boshlash".
    db.prepare("UPDATE leagues SET status = 'completed', round_completed = 1, registration_open = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(league.id);

    try {
      syncCompletedLeaguesToBrackets();
    } catch (syncErr) {
      console.warn('⚠️ [PlayoffSync] complete-season sync xatoligi:', syncErr.message);
    }

    scheduleNeonSync('complete_season');
    notifySeasonCompleted(league.id, finalStandings).catch(() => { });
    broadcast({ type: 'season_completed', leagueId: league.id, leagueCode: code });
    broadcast({ type: 'standings_updated', leagueId: league.id, leagueCode: code });

    res.json({
      success: true,
      forced: force,
      leagueId: league.id,
      leagueCode: code,
      winner: winner ? { player_name: winner.player_name, club_name: winner.club_name, points: winner.points } : null,
      titleAwarded: titleAwarded ? titleAwarded.title : null,
      message: `${code} Liga (${league.season}) rasman yakunlandi va barcha natijalar arxivga saqlandi!`
    });
  } catch (err) {
    console.error('Mavsumni yakunlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message, message: err.message });
  }
});

// 9. Start New Season — Clean full reset of ALL Leagues + ChL + Challenge while strictly preserving
//    season_archives, reigning_titles (Chempionlar zali), active VIPs, and season_passes (2-mavsum)!
router.post('/start-new-season', (req, res) => {
  try {
    const prevLeague = db.prepare("SELECT * FROM leagues ORDER BY id DESC LIMIT 1").get();

    // Auto-increment season label: e.g. "1-Mavsum (2026)" -> "2-Mavsum (2027)"
    let nextNum = 2;
    let nextYear = new Date().getFullYear();
    if (prevLeague && prevLeague.season) {
      const mNum = prevLeague.season.match(/(\d+)-Mavsum/i);
      if (mNum) nextNum = parseInt(mNum[1], 10) + 1;
      const mYr = prevLeague.season.match(/\((20\d{2})\)/);
      if (mYr) nextYear = Math.max(nextYear, parseInt(mYr[1], 10));
    }
    const nextSeason = String(req.body?.season || `${nextNum}-Mavsum (${nextYear})`).trim().slice(0, 60);

    const resetSummary = db.transaction(() => {
      // 1. Archive ALL old participants across divisions WITHOUT deleting rows or clearing vip_type / vip_expires_at!
      const archInfo = db.prepare(`
        UPDATE participants
        SET status = 'archived',
            club_locked = 0,
            waitlist_order = 0
        WHERE status IN ('active', 'withdrawn', 'vacant', 'waitlist')
      `).run();

      // 2. Wipe old matches, predictions, MOTW votes, postpone requests, reminder logs, screenshot hashes
      const delMatches = db.prepare('DELETE FROM matches').run();
      try { db.prepare('DELETE FROM predictions').run(); } catch (e) {}
      try { db.prepare('DELETE FROM motw_votes').run(); } catch (e) {}
      try { db.prepare('DELETE FROM postpone_requests').run(); } catch (e) {}
      try { db.prepare('DELETE FROM reminder_logs').run(); } catch (e) {}
      try { db.prepare('DELETE FROM screenshot_hashes').run(); } catch (e) {}

      // 3. Wipe ALL Playoff (ChL + Challenge) brackets, sent messages, and legacy cup matches/tournaments
      const delBrackets = db.prepare('DELETE FROM playoff_brackets').run();
      try { db.prepare('DELETE FROM playoff_sent_messages').run(); } catch (e) {}
      try { db.prepare('DELETE FROM cup_matches').run(); } catch (e) {}
      try { db.prepare('DELETE FROM cup_tournaments').run(); } catch (e) {}

      // 4. Reset all 4 divisions (A, B, C, D) to fresh registration state for the new season
      const divCodes = ['A', 'B', 'C', 'D'];
      const defaultLimits = { A: 14, B: 10, C: 10, D: 10 };
      const resetDivisions = [];
      for (const code of divCodes) {
        const latest = db.prepare(
          "SELECT * FROM leagues WHERE UPPER(COALESCE(code, 'A')) = ? ORDER BY id DESC LIMIT 1"
        ).get(code);
        if (latest) {
          db.prepare(`
            UPDATE leagues
            SET season = ?,
                status = 'registration',
                current_round = 1,
                total_rounds = 1,
                round_completed = 0,
                round_deadline_at = NULL,
                round_locks_json = '{}',
                registration_open = 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(nextSeason, latest.id);
          resetDivisions.push({ id: latest.id, code });
        } else {
          const prevPayCfg = getPaymentConfig(prevLeague);
          const info = db.prepare(`
            INSERT INTO leagues (
              code, name, season, participant_limit, unique_clubs, rules,
              status, current_round, total_rounds, registration_open, paid_entry_enabled,
              match_duration, entry_fee_uzs, entry_fee_kgs,
              uzs_card_number, uzs_card_owner, kgs_card_number, kgs_card_owner
            ) VALUES (?, ?, ?, ?, 1, ?, 'registration', 1, 1, 1, ?, 10, ?, ?, ?, ?, ?, ?)
          `).run(
            code,
            `eFootball ${code} Liga`,
            nextSeason,
            defaultLimits[code],
            db.getRulesText(),
            prevLeague?.paid_entry_enabled === 1 ? 1 : 0,
            prevPayCfg.entry_fee_uzs,
            prevPayCfg.entry_fee_kgs,
            prevPayCfg.uzs_card_number,
            prevPayCfg.uzs_card_owner,
            prevPayCfg.kgs_card_number,
            prevPayCfg.kgs_card_owner
          );
          resetDivisions.push({ id: info.lastInsertRowid, code });
        }
      }

      // Count preserved records for admin confirmation
      const preservedArchives = db.prepare('SELECT COUNT(*) as c FROM season_archives').get().c;
      const preservedTitles = db.prepare('SELECT COUNT(*) as c FROM reigning_titles').get().c;
      const preservedPasses = db.prepare('SELECT COUNT(*) as c FROM season_passes WHERE used_participant_id IS NULL').get().c;

      return {
        archivedParticipants: archInfo.changes,
        deletedMatches: delMatches.changes,
        deletedBrackets: delBrackets.changes,
        resetDivisions,
        preservedArchives,
        preservedTitles,
        preservedPasses
      };
    })();

    scheduleNeonSync('start_new_season');
    broadcast({ type: 'new_season_started', season: nextSeason });
    broadcast({ type: 'standings_updated' });
    broadcast({ type: 'participants_updated' });
    broadcast({ type: 'playoffs_updated', playoffType: 'UCL' });
    broadcast({ type: 'playoffs_updated', playoffType: 'CHALLENGE' });
    broadcast({ type: 'cups_updated' });

    res.json({
      success: true,
      season: nextSeason,
      ...resetSummary,
      message: `Yangi ${nextSeason} tozalandi va tayyor! A–D ligalar, ChL va Chellenj yangilandi (Arxivlar: ${resetSummary.preservedArchives}, Chempionlar zali: ${resetSummary.preservedTitles}, 2-Mavsum chiptalari: ${resetSummary.preservedPasses} ta saqlandi).`
    });
  } catch (err) {
    console.error('Yangi mavsum boshlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message, message: err.message });
  }
});

// 9b. Admin Season Passes ("2-Mavsum chiptalari") management
router.get('/season-passes', (req, res) => {
  try {
    const seasonKey = String(req.query?.season_key || CURRENT_PASS_SEASON).trim();
    const passes = listSeasonPasses(seasonKey);
    res.json({ success: true, seasonKey, passes });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/season-passes/grant', (req, res) => {
  try {
    const username = req.body?.username || '';
    const telegramId = req.body?.telegram_id || req.body?.telegramId || null;
    const source = req.body?.source || 'admin_grant';
    const amount = req.body?.amount !== undefined ? Number(req.body.amount) : 25000;
    const seasonKey = String(req.body?.season_key || CURRENT_PASS_SEASON).trim();

    const result = grantSeasonPass({ telegramId, username, seasonKey, source, amount });
    broadcast({ type: 'payment_updated' });

    res.json({
      success: true,
      pass: result.pass,
      created: result.created,
      passes: listSeasonPasses(seasonKey),
      message: result.created
        ? `${result.pass.username ? '@' + result.pass.username : result.pass.telegram_id} ga 2-Mavsum chiptasi berildi!`
        : `${result.pass.username ? '@' + result.pass.username : result.pass.telegram_id} allaqachon 2-Mavsum chiptasiga ega.`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
});

router.delete('/season-passes/:id', (req, res) => {
  try {
    const ok = deleteSeasonPass(req.params.id);
    if (!ok) {
      return res.status(404).json({ success: false, message: 'Chipta topilmadi.' });
    }
    res.json({
      success: true,
      passes: listSeasonPasses(CURRENT_PASS_SEASON),
      message: "Chipta o'chirildi."
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 10. Manually edit any match score, screenshot, status, and stats
router.put('/matches/:id', async (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    const { home_score, away_score, status, screenshot_url, stats, is_technical_loss } = req.body;

    const match = db.prepare(`
      SELECT 
        m.*,
        l.code as league_code, l.name as league_name,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg, h.tech_losses as home_tech_losses,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg, a.tech_losses as away_tech_losses
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    let h = home_score !== undefined && home_score !== null && home_score !== '' ? parseInt(home_score, 10) : match.home_score;
    let a = away_score !== undefined && away_score !== null && away_score !== '' ? parseInt(away_score, 10) : match.away_score;

    // Status: default to 'submitted' if scores exist so both players are requested to confirm
    let s = status;
    if (!s) {
      s = (h !== null && a !== null) ? 'submitted' : match.status;
    }

    if (s === 'scheduled' || s === 'cancelled' || s === 'postponed') {
      h = null;
      a = null;
    }

    const scUrl = screenshot_url !== undefined ? screenshot_url : match.screenshot_url;

    let statsJson = match.stats_json;
    if (stats !== undefined) {
      statsJson = typeof stats === 'string' ? stats : JSON.stringify(stats);
    }

    const submitterTg = String(req.telegramUser?.id || '');
    const isSubmitterHome = String(match.home_tg) === submitterTg;
    const isSubmitterAway = String(match.away_tg) === submitterTg;

    // Confirmation flags:
    let homeConfirmed = 0;
    let awayConfirmed = 0;
    let homePostponeReq = Number(match.home_postpone_req) ? 1 : 0;
    let awayPostponeReq = Number(match.away_postpone_req) ? 1 : 0;
    if (s === 'finished') {
      homeConfirmed = 1;
      awayConfirmed = 1;
      homePostponeReq = 0;
      awayPostponeReq = 0;
    } else if (s === 'scheduled' || s === 'cancelled') {
      homeConfirmed = 0;
      awayConfirmed = 0;
      homePostponeReq = 0;
      awayPostponeReq = 0;
    } else if (s === 'postponed') {
      homeConfirmed = 0;
      awayConfirmed = 0;
      homePostponeReq = 1;
      awayPostponeReq = 1;
    } else if (s === 'submitted') {
      if (isSubmitterHome) {
        homeConfirmed = 1;
        awayConfirmed = 0;
      } else if (isSubmitterAway) {
        homeConfirmed = 0;
        awayConfirmed = 1;
      } else {
        homeConfirmed = 0;
        awayConfirmed = 0;
      }
    } else {
      homeConfirmed = match.home_confirmed;
      awayConfirmed = match.away_confirmed;
    }

    const wasFinished = match.status === 'finished';

    db.prepare(`
      UPDATE matches
      SET home_score = ?,
          away_score = ?,
          status = ?,
          screenshot_url = ?,
          stats_json = ?,
          home_confirmed = ?,
          away_confirmed = ?,
          home_postpone_req = ?,
          away_postpone_req = ?,
          dispute_reason = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(h, a, s, scUrl, statsJson, homeConfirmed, awayConfirmed, homePostponeReq, awayPostponeReq, matchId);

    // If submitted, notify ONLY opponent (exclude submitter from receiving bot message)
    if (s === 'submitted' && h !== null && a !== null) {
      try {
        const { notifyAdminSubmissionForConfirmation } = require('../services/botNotifier');
        const scoreText = `${h} - ${a}`;
        await notifyAdminSubmissionForConfirmation(match, scoreText, scUrl, submitterTg);
      } catch (err) {
        console.warn('Bot confirmation notification warning:', err.message);
      }
    }

    // If finished or was previously finished, settle predictions & update standings
    if (s === 'finished' && h !== null && a !== null) {
      try {
        const { settlePredictions } = require('./results');
        if (typeof settlePredictions === 'function') {
          settlePredictions(matchId, h, a);
        }
      } catch (e) { }

      // If admin explicitly recorded a technical loss (3:0 or 0:3), increment loser's tech_losses, penalize Trust Score (-15) & notify them (4G.3)
      if (is_technical_loss === true && ((h === 3 && a === 0) || (h === 0 && a === 3))) {
        const loserIsHome = h === 0;
        const loserId = loserIsHome ? match.home_participant_id : match.away_participant_id;
        const loserTg = loserIsHome ? match.home_tg : match.away_tg;
        const nextTechLosses = (Number(loserIsHome ? match.home_tech_losses : match.away_tech_losses) || 0) + 1;
        db.prepare('UPDATE participants SET tech_losses = ? WHERE id = ?').run(nextTechLosses, loserId);
        try {
          const { updateTrustScore } = require('../services/aiAnalyticsService');
          updateTrustScore(loserId, -15, 'tech_loss');
        } catch (e) {}
        notifyTechnicalLoss({ telegramId: loserTg, roundNumber: match.round, techLossesTotal: nextTechLosses }).catch(() => { });
      }

      checkAndAdvanceRound(match.league_id);
      broadcast({ type: 'standings_updated', leagueId: match.league_id });
    } else if (s === 'postponed') {
      if (match.status !== 'postponed') {
        notifyAdminPostponedMatch(match).catch(() => { });
      }
      checkAndAdvanceRound(match.league_id);
      broadcast({ type: 'standings_updated', leagueId: match.league_id });
    } else if (s === 'cancelled') {
      checkAndAdvanceRound(match.league_id);
      broadcast({ type: 'standings_updated', leagueId: match.league_id });
    } else if (wasFinished) {
      broadcast({ type: 'standings_updated', leagueId: match.league_id });
    }

    let parsedStats = null;
    try { if (statsJson) parsedStats = JSON.parse(statsJson); } catch (e) { }

    if (typeof broadcastMatchEvent === 'function') {
      broadcastMatchEvent(matchId, {
        status: s,
        home_score: h,
        away_score: a,
        screenshot_url: scUrl,
        home_confirmed: homeConfirmed,
        away_confirmed: awayConfirmed,
        stats: parsedStats
      });
    }

    const message = (s === 'submitted')
      ? 'Uchrashuv natijasi saqlandi. Ikkala o‘yinchiga Telegram orqali tasdiqlash so‘rovi yuborildi. Ikkalasi tasdiqlagach jadval yangilanadi.'
      : 'Uchrashuv ma‘lumotlari admin tomonidan muvaffaqiyatli saqlandi.';

    res.json({
      success: true,
      message,
      match: {
        id: matchId,
        home_score: h,
        away_score: a,
        status: s,
        screenshot_url: scUrl,
        home_confirmed: homeConfirmed,
        away_confirmed: awayConfirmed,
        stats: parsedStats
      }
    });
  } catch (err) {
    console.error('Uchrashuvni tahrirlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10b. Generate UEFA Symmetric Playoff Bracket (UCL: Top 1-4 | CHALLENGE: 5-8)
router.post('/playoffs/:type/generate', (req, res) => {
  try {
    const randomize = Boolean(req.body?.randomize);
    const { bracket, teamsCount } = generatePlayoffBracket(req.params.type, { randomize });
    notifyPlayoffBracketDraw(bracket).catch(() => { });
    broadcast({ type: 'playoffs_updated', playoffType: bracket.type });
    broadcast({ type: 'cups_updated', cupType: bracket.type.toLowerCase() });
    res.json({
      success: true,
      teamsCount,
      bracket,
      message: `${bracket.title} pley-off setkasi (${teamsCount} ta jamoa bilan, UEFA seeding) tuzildi!`
    });
  } catch (err) {
    const status = err.statusCode || 500;
    console.error('Pley-off setkasini tuzishda xatolik:', err);
    res.status(status).json({ success: false, message: err.message || 'Setka tuzishda xatolik.' });
  }
});

// 10b-2. Reset Playoff Bracket & delete all tracked Telegram draw messages (+ optional cancel notice)
router.post('/playoffs/:type/reset', async (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      return res.status(400).json({ success: false, message: "Pley-off turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak." });
    }

    const delRes = await deletePlayoffDrawMessages(type);
    const resetRes = resetPlayoffBracket(type);

    let cancelRes = null;
    if (req.body?.sendCancelNotice === true) {
      cancelRes = await notifyPlayoffDrawCancelled(type);
    }

    broadcast({ type: 'playoffs_updated', playoffType: type });
    broadcast({ type: 'cups_updated', cupType: type.toLowerCase() });

    const cancelNote = cancelRes && cancelRes.sent > 0 ? `, ${cancelRes.sent} ta bekor qilish xabari yuborildi` : '';
    res.json({
      success: true,
      type,
      deletedMessages: delRes.deletedCount,
      totalTrackedMessages: delRes.total,
      cancelNoticeSent: Boolean(req.body?.sendCancelNotice),
      cancelNoticeCount: cancelRes?.sent || 0,
      bracket: resetRes.bracket,
      message: `${resetRes.bracket.title} qur'asi tozalandi (${delRes.deletedCount} ta SMS o'chirildi${cancelNote}).`
    });
  } catch (err) {
    const status = err.statusCode || 500;
    console.error('Pley-off qur\'asini tozalashda xatolik:', err);
    res.status(status).json({ success: false, message: err.message || 'Qur\'ani tozalashda xatolik.' });
  }
});

// 10b-3. Manually trigger sync of completed leagues into UCL & CHALLENGE brackets (no draw SMS sent)
router.post('/playoffs/sync-completed', (req, res) => {
  try {
    const result = syncCompletedLeaguesToBrackets();
    res.json({
      success: true,
      ...result,
      message: result.synced
        ? `Yakunlangan ligalar (${result.completedLeagues.join(', ')}) pley-off setkasiga joylandi.`
        : 'Hozircha to‘liq yakunlangan liga topilmadi.'
    });
  } catch (err) {
    console.error('Pley-off sinxronizatsiya xatoligi:', err);
    res.status(500).json({ success: false, message: err.message || 'Sinxronizatsiya xatoligi.' });
  }
});

// 10b-4. Admin backup button: send deduplicated SMS notifications to resolved ChL / Challenge pairings
router.post('/playoffs/:type/notify', async (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      return res.status(400).json({ success: false, message: "Pley-off turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak." });
    }
    const result = await notifyResolvedPlayoffMatches(type);
    const title = type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi';
    res.json({
      success: true,
      type,
      ...result,
      message: result.sent > 0
        ? `${title}: ${result.sent} ta yangi SMS yuborildi (${result.pairsNotified} ta juftlik).`
        : `${title}: barcha tayyor juftliklarga SMS allaqachon yuborilgan (yangi juftlik yo'q).`
    });
  } catch (err) {
    console.error('Pley-off SMS yuborish xatoligi:', err);
    res.status(500).json({ success: false, message: err.message || 'SMS yuborishda xatolik.' });
  }
});

// 10c. Advance winner to next playoff stage (R16 -> QF -> SF -> FINAL -> Champion)
router.post('/playoffs/:type/advance', (req, res) => {
  try {
    const { bracket, winner, nextStage } = advancePlayoffMatch(req.params.type, req.body || {});
    broadcast({ type: 'playoffs_updated', playoffType: bracket.type });
    broadcast({ type: 'cups_updated', cupType: bracket.type.toLowerCase() });

    // Trigger post-match UEFA press conference interview for ChL (UCL) playoff winners
    try {
      if (bracket.type === 'UCL' && winner && winner.participant_id) {
        const wRow = db.prepare('SELECT telegram_id, club_name, player_name FROM participants WHERE id = ?').get(winner.participant_id);
        const matchObj = req.body?.match_id ? bracket.matchesById?.[req.body.match_id] : null;
        const hScore = Number(req.body?.home_score ?? matchObj?.home_score ?? 1);
        const aScore = Number(req.body?.away_score ?? matchObj?.away_score ?? 0);
        const homeWon = matchObj?.home?.participant_id === winner.participant_id;
        const { maybeRequestPostMatchInterview } = require('../services/aiMediaService');
        maybeRequestPostMatchInterview({
          leagueId: null,
          leagueCode: 'UCL',
          round: 0,
          homeClub: matchObj?.home?.club_name || winner.club_name,
          awayClub: matchObj?.away?.club_name || 'Raqib',
          homeTg: homeWon ? wRow?.telegram_id : '',
          awayTg: homeWon ? '' : wRow?.telegram_id,
          homeScore: homeWon ? Math.max(hScore, aScore, 1) : Math.min(hScore, aScore),
          awayScore: homeWon ? Math.min(hScore, aScore) : Math.max(hScore, aScore, 1),
          isPlayoff: true,
          playoffLabel: `Chempionlar Ligasi (${matchObj?.stage || 'Pley-off'})`
        }).catch(() => {});
      }
    } catch (intErr) {}

    res.json({
      success: true,
      bracket,
      winner,
      nextStage,
      message: nextStage === 'CHAMPION'
        ? `${winner.club_name} (${winner.player_name}) — ${bracket.title} CHEMPIONI!`
        : `${winner.club_name} keyingi bosqichga o‘tkazildi!`
    });
  } catch (err) {
    const status = err.statusCode || 500;
    console.error('Pley-off g‘olibini o‘tkazishda xatolik:', err);
    res.status(status).json({ success: false, message: err.message || 'G‘olibni o‘tkazishda xatolik.' });
  }
});

// 10d. Admin Playoff Round Management (R16, QF, SF, F — status, deadline, start+SMS, close)
router.get('/playoffs/:type/rounds', (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      return res.status(400).json({ success: false, message: "Pley-off turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak." });
    }
    const bracket = getPlayoffBracket(type);
    const rounds = getPlayoffRoundsForBracket(type, bracket.season);
    res.json({
      success: true,
      type,
      season: bracket.season || '1-Mavsum (2026)',
      exists: Boolean(bracket.exists),
      champion: bracket.champion || null,
      rounds
    });
  } catch (err) {
    console.error('Pley-off bosqichlarini olishda xatolik:', err);
    res.status(500).json({ success: false, message: err.message || 'Bosqichlarni yuklashda xatolik.' });
  }
});

router.post('/playoffs/:type/rounds/:roundKey/start', async (req, res) => {
  try {
    const { deadline_at = null, send_sms = true, force = false } = req.body || {};
    const result = await startPlayoffRound(req.params.type, req.params.roundKey, {
      deadline_at,
      send_sms: send_sms !== false,
      force: Boolean(force)
    });
    const smsCount = result.sms?.sent || 0;
    res.json({
      success: true,
      ...result,
      message: smsCount > 0
        ? `${result.round?.label || result.round_key} ochildi! ${smsCount} ta o‘yinchiga SMS yuborildi.`
        : `${result.round?.label || result.round_key} ochildi!`
    });
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({
      success: false,
      requiresConfirm: Boolean(err.requiresConfirm),
      previousLabel: err.previousLabel || null,
      unfinishedCount: err.unfinishedCount || 0,
      message: err.message || 'Bosqichni ochishda xatolik.'
    });
  }
});

router.put('/playoffs/:type/rounds/:roundKey/deadline', async (req, res) => {
  try {
    const { deadline_at = null, notify_players = false } = req.body || {};
    const result = await updatePlayoffRoundDeadline(req.params.type, req.params.roundKey, {
      deadline_at,
      notify_players: Boolean(notify_players)
    });
    const smsCount = result.sms?.sent || 0;
    res.json({
      success: true,
      ...result,
      message: notify_players && smsCount > 0
        ? `Deadline yangilandi va ${smsCount} ta o‘yinchiga xabar yuborildi.`
        : 'Deadline muvaffaqiyatli yangilandi.'
    });
  } catch (err) {
    const status = err.statusCode || 500;
    res.status(status).json({ success: false, message: err.message || 'Deadlineni yangilashda xatolik.' });
  }
});

router.post('/playoffs/:type/rounds/:roundKey/close', (req, res) => {
  try {
    const result = closePlayoffRound(req.params.type, req.params.roundKey);
    res.json({
      success: true,
      ...result,
      message: `${result.round?.label || result.round_key} yopildi (qulflandi).`
    });
  } catch (err) {
    const status = err.statusCode || 500;
    res.status(status).json({ success: false, message: err.message || 'Bosqichni yopishda xatolik.' });
  }
});

// 11. Export full database backup snapshot (Admin-only)
router.get('/export-backup', (req, res) => {
  try {
    const snapshot = {
      exportedAt: new Date().toISOString(),
      leagues: db.prepare('SELECT * FROM leagues ORDER BY id ASC').all(),
      participants: db.prepare('SELECT * FROM participants ORDER BY id ASC').all(),
      matches: db.prepare('SELECT * FROM matches ORDER BY id ASC').all(),
      predictions: db.prepare('SELECT * FROM predictions ORDER BY id ASC').all(),
      motw_votes: db.prepare('SELECT * FROM motw_votes ORDER BY id ASC').all(),
      payment_requests: db.prepare('SELECT * FROM payment_requests ORDER BY id ASC').all(),
      cup_tournaments: db.prepare('SELECT * FROM cup_tournaments ORDER BY id ASC').all(),
      cup_matches: db.prepare('SELECT * FROM cup_matches ORDER BY id ASC').all(),
      playoff_brackets: db.prepare('SELECT * FROM playoff_brackets ORDER BY id ASC').all(),
      postpone_requests: db.prepare('SELECT * FROM postpone_requests ORDER BY id ASC').all(),
      puskas_goals: db.prepare('SELECT * FROM puskas_goals ORDER BY id ASC').all(),
      season_archives: db.prepare('SELECT * FROM season_archives ORDER BY id ASC').all(),
      system_settings: db.prepare('SELECT * FROM system_settings').all()
    };
    res.json({ success: true, snapshot });
  } catch (err) {
    console.error('Backup export xatoligi:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12. Import database backup snapshot atomically (Admin-only)
router.post('/import-backup', express.json({ limit: '10mb' }), (req, res) => {
  try {
    const snapshot = req.body?.snapshot || req.body;
    if (!snapshot || !Array.isArray(snapshot.leagues) || !Array.isArray(snapshot.participants)) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri backup formati.' });
    }

    const restoreTx = db.transaction((snap) => {
      db.prepare('DELETE FROM predictions').run();
      db.prepare('DELETE FROM motw_votes').run();
      db.prepare('DELETE FROM payment_requests').run();
      db.prepare('DELETE FROM postpone_requests').run();
      db.prepare('DELETE FROM cup_matches').run();
      db.prepare('DELETE FROM cup_tournaments').run();
      db.prepare('DELETE FROM playoff_brackets').run();
      db.prepare('DELETE FROM puskas_votes').run();
      db.prepare('DELETE FROM puskas_goals').run();
      db.prepare('DELETE FROM matches').run();
      db.prepare('DELETE FROM participants').run();
      db.prepare('DELETE FROM season_archives').run();
      db.prepare('DELETE FROM leagues').run();

      const insLeague = db.prepare(`
        INSERT INTO leagues (
          id, code, name, season, participant_limit, unique_clubs, rules, status, current_round, total_rounds,
          registration_open, paid_entry_enabled, match_duration, round_deadline_at, round_locks_json,
          entry_fee_uzs, entry_fee_kgs, uzs_card_number, uzs_card_owner, kgs_card_number, kgs_card_owner,
          created_at, updated_at
        )
        VALUES (
          @id, @code, @name, @season, @participant_limit, @unique_clubs, @rules, @status, @current_round, @total_rounds,
          @registration_open, @paid_entry_enabled, @match_duration, @round_deadline_at, @round_locks_json,
          @entry_fee_uzs, @entry_fee_kgs, @uzs_card_number, @uzs_card_owner, @kgs_card_number, @kgs_card_owner,
          @created_at, @updated_at
        )
      `);
      for (const l of snap.leagues) {
        insLeague.run({
          id: l.id,
          code: l.code ?? 'A',
          name: l.name,
          season: l.season,
          participant_limit: l.participant_limit ?? 14,
          unique_clubs: l.unique_clubs ?? 1,
          rules: l.rules ?? null,
          status: l.status ?? 'registration',
          current_round: l.current_round ?? 1,
          total_rounds: l.total_rounds ?? 1,
          registration_open: l.registration_open !== undefined ? (l.registration_open ? 1 : 0) : 1,
          paid_entry_enabled: l.paid_entry_enabled ? 1 : 0,
          match_duration: l.match_duration ?? 10,
          round_deadline_at: l.round_deadline_at ?? null,
          round_locks_json: l.round_locks_json ? (typeof l.round_locks_json === 'string' ? l.round_locks_json : JSON.stringify(l.round_locks_json)) : '{}',
          entry_fee_uzs: l.entry_fee_uzs ?? config.entryFeeUzs,
          entry_fee_kgs: l.entry_fee_kgs ?? config.entryFeeKgs,
          uzs_card_number: l.uzs_card_number ?? config.uzsCardNumber,
          uzs_card_owner: l.uzs_card_owner ?? config.uzsCardOwner,
          kgs_card_number: l.kgs_card_number ?? config.kgsCardNumber,
          kgs_card_owner: l.kgs_card_owner ?? config.kgsCardOwner,
          created_at: l.created_at ?? new Date().toISOString(),
          updated_at: l.updated_at ?? new Date().toISOString()
        });
      }

      const insParticipant = db.prepare(`
        INSERT INTO participants (
          id, league_id, telegram_id, username, first_name, player_name,
          club_id, club_name, club_badge_color, avatar_url,
          vip_type, vip_expires_at, tech_losses,
          base_played, base_won, base_drawn, base_lost, base_gf, base_ga, base_points,
          status, waitlist_order, registered_at
        )
        VALUES (
          @id, @league_id, @telegram_id, @username, @first_name, @player_name,
          @club_id, @club_name, @club_badge_color, @avatar_url,
          @vip_type, @vip_expires_at, @tech_losses,
          @base_played, @base_won, @base_drawn, @base_lost, @base_gf, @base_ga, @base_points,
          @status, @waitlist_order, @registered_at
        )
      `);
      for (const p of snap.participants) {
        insParticipant.run({
          id: p.id,
          league_id: p.league_id,
          telegram_id: String(p.telegram_id),
          username: p.username ?? null,
          first_name: p.first_name ?? null,
          player_name: p.player_name,
          club_id: p.club_id ?? null,
          club_name: p.club_name ?? '',
          club_badge_color: p.club_badge_color ?? '#19c9ff',
          avatar_url: p.avatar_url ?? null,
          vip_type: p.vip_type ?? 'none',
          vip_expires_at: p.vip_expires_at ?? null,
          tech_losses: p.tech_losses ?? 0,
          base_played: p.base_played ?? 0,
          base_won: p.base_won ?? 0,
          base_drawn: p.base_drawn ?? 0,
          base_lost: p.base_lost ?? 0,
          base_gf: p.base_gf ?? 0,
          base_ga: p.base_ga ?? 0,
          base_points: p.base_points ?? 0,
          status: p.status ?? 'active',
          waitlist_order: p.waitlist_order ?? 0,
          registered_at: p.registered_at ?? new Date().toISOString()
        });
      }

      const insMatch = db.prepare(`
        INSERT INTO matches (id, league_id, round, home_participant_id, away_participant_id, home_score, away_score, status, scheduled_date, uploader_participant_id, screenshot_url, stats_json, ai_summary, home_confirmed, away_confirmed, dispute_reason, live_state_json, created_at, updated_at)
        VALUES (@id, @league_id, @round, @home_participant_id, @away_participant_id, @home_score, @away_score, @status, @scheduled_date, @uploader_participant_id, @screenshot_url, @stats_json, @ai_summary, @home_confirmed, @away_confirmed, @dispute_reason, @live_state_json, @created_at, @updated_at)
      `);
      for (const m of (snap.matches || [])) {
        insMatch.run({
          id: m.id,
          league_id: m.league_id,
          round: m.round,
          home_participant_id: m.home_participant_id,
          away_participant_id: m.away_participant_id,
          home_score: m.home_score ?? null,
          away_score: m.away_score ?? null,
          status: m.status ?? 'scheduled',
          scheduled_date: m.scheduled_date ?? null,
          uploader_participant_id: m.uploader_participant_id ?? null,
          screenshot_url: m.screenshot_url ?? null,
          stats_json: m.stats_json ? (typeof m.stats_json === 'string' ? m.stats_json : JSON.stringify(m.stats_json)) : null,
          ai_summary: m.ai_summary ?? null,
          home_confirmed: m.home_confirmed ?? 0,
          away_confirmed: m.away_confirmed ?? 0,
          dispute_reason: m.dispute_reason ?? null,
          live_state_json: m.live_state_json ? (typeof m.live_state_json === 'string' ? m.live_state_json : JSON.stringify(m.live_state_json)) : null,
          created_at: m.created_at ?? new Date().toISOString(),
          updated_at: m.updated_at ?? new Date().toISOString()
        });
      }

      if (Array.isArray(snap.payment_requests)) {
        const insPay = db.prepare(`
          INSERT INTO payment_requests (
            id, league_id, telegram_id, username, nickname, currency, amount, receipt_url, status, reject_reason, created_at, reviewed_at
          ) VALUES (
            @id, @league_id, @telegram_id, @username, @nickname, @currency, @amount, @receipt_url, @status, @reject_reason, @created_at, @reviewed_at
          )
        `);
        for (const pr of snap.payment_requests) {
          insPay.run({
            id: pr.id,
            league_id: pr.league_id,
            telegram_id: String(pr.telegram_id),
            username: pr.username ?? null,
            nickname: pr.nickname,
            currency: pr.currency,
            amount: pr.amount,
            receipt_url: pr.receipt_url,
            status: pr.status ?? 'pending',
            reject_reason: pr.reject_reason ?? null,
            created_at: pr.created_at ?? new Date().toISOString(),
            reviewed_at: pr.reviewed_at ?? null
          });
        }
      }

      if (Array.isArray(snap.playoff_brackets)) {
        const insPb = db.prepare(`
          INSERT INTO playoff_brackets (id, type, season, status, bracket_json, champion_json, created_at, updated_at)
          VALUES (@id, @type, @season, @status, @bracket_json, @champion_json, @created_at, @updated_at)
        `);
        for (const pb of snap.playoff_brackets) {
          insPb.run({
            id: pb.id,
            type: pb.type,
            season: pb.season ?? '1-Mavsum (2026)',
            status: pb.status ?? 'active',
            bracket_json: typeof pb.bracket_json === 'string' ? pb.bracket_json : JSON.stringify(pb.bracket_json || {}),
            champion_json: pb.champion_json ? (typeof pb.champion_json === 'string' ? pb.champion_json : JSON.stringify(pb.champion_json)) : null,
            created_at: pb.created_at ?? new Date().toISOString(),
            updated_at: pb.updated_at ?? new Date().toISOString()
          });
        }
      }

      if (Array.isArray(snap.season_archives)) {
        const insArch = db.prepare(`
          INSERT INTO season_archives (id, league_id, league_name, season, total_rounds, winner_name, winner_club, standings_json, matches_json, awards_json, completed_at)
          VALUES (@id, @league_id, @league_name, @season, @total_rounds, @winner_name, @winner_club, @standings_json, @matches_json, @awards_json, @completed_at)
        `);
        for (const a of snap.season_archives) {
          insArch.run({
            id: a.id,
            league_id: a.league_id,
            league_name: a.league_name,
            season: a.season,
            total_rounds: a.total_rounds ?? 1,
            winner_name: a.winner_name ?? null,
            winner_club: a.winner_club ?? null,
            standings_json: typeof a.standings_json === 'string' ? a.standings_json : JSON.stringify(a.standings || []),
            matches_json: typeof a.matches_json === 'string' ? a.matches_json : JSON.stringify(a.matches || []),
            awards_json: a.awards_json ? (typeof a.awards_json === 'string' ? a.awards_json : JSON.stringify(a.awards_json)) : (a.awards ? JSON.stringify(a.awards) : null),
            completed_at: a.completed_at ?? new Date().toISOString()
          });
        }
      }
    });

    db.pragma('foreign_keys = OFF');
    try {
      restoreTx(snapshot);
      if (typeof db.ensureFourLeagues === 'function') {
        db.ensureFourLeagues();
      }
    } finally {
      db.pragma('foreign_keys = ON');
    }

    broadcast({ type: 'standings_updated' });
    res.json({
      success: true,
      message: 'Backup muvaffaqiyatli tiklandi.',
      restored: {
        leagues: snapshot.leagues.length,
        participants: snapshot.participants.length,
        matches: (snapshot.matches || []).length,
        archives: (snapshot.season_archives || []).length
      }
    });
  } catch (err) {
    console.error('Backup import xatoligi:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 13. Restore an uploaded screenshot file safely (Admin-only, strict filename validation)
router.post('/restore-upload', express.json({ limit: '15mb' }), (req, res) => {
  try {
    const { filename, dataBase64 } = req.body || {};
    if (!filename || typeof filename !== 'string' || !/^(match|receipt|puskas)_[a-zA-Z0-9_-]+_\d+\.(jpg|jpeg|png|webp|mp4|webm|mov)$/i.test(filename)) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri fayl nomi.' });
    }
    if (!dataBase64 || typeof dataBase64 !== 'string') {
      return res.status(400).json({ success: false, message: 'Fayl ma‘lumoti kiritilmadi.' });
    }

    const buf = Buffer.from(dataBase64, 'base64');
    if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
      return res.status(400).json({ success: false, message: 'Fayl hajmi ruxsat etilgan chegaradan tashqarida.' });
    }

    if (!fs.existsSync(config.uploadDir)) {
      fs.mkdirSync(config.uploadDir, { recursive: true });
    }

    const safeTarget = path.join(config.uploadDir, path.basename(filename));
    fs.writeFileSync(safeTarget, buf);
    res.json({ success: true, url: `/uploads/${path.basename(filename)}`, bytes: buf.length });
  } catch (err) {
    console.error('Upload restore xatoligi:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 14. Send Generated Channel Poster PNG directly to requesting Admin's Telegram DM (NEVER to channel or players)
// Supports BOTH POST /api/admin/poster/send-to-me (iPhone primary) and legacy POST /api/admin/send-poster with 15mb limit
async function handleSendPosterToAdmin(req, res) {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Ruxsat berilmagan. Ushbu amal faqat adminlar uchun.'
      });
    }

    const { imageBase64, caption = '', filename = 'efootball_poster.png', asDocument = false } = req.body || {};
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ success: false, message: 'Poster tasviri (imageBase64) yuborilmadi.' });
    }

    const cleanBase64 = imageBase64.replace(/^data:image\/(png|jpe?g);base64,/i, '').trim();
    const imgBuffer = Buffer.from(cleanBase64, 'base64');

    // Validate PNG (89 50 4E 47) or JPEG (FF D8 FF) signature & size limit (<= 14 MB)
    const isPng = imgBuffer.length >= 100
      && imgBuffer[0] === 0x89
      && imgBuffer[1] === 0x50
      && imgBuffer[2] === 0x4e
      && imgBuffer[3] === 0x47;
    const isJpeg = imgBuffer.length >= 100
      && imgBuffer[0] === 0xff
      && imgBuffer[1] === 0xd8
      && imgBuffer[2] === 0xff;
    if (!isPng && !isJpeg) {
      return res.status(400).json({ success: false, message: 'Yaroqli PNG yoki JPEG rasm fayli yuborilmadi.' });
    }
    if (imgBuffer.length > 14 * 1024 * 1024) {
      return res.status(413).json({ success: false, message: 'Poster hajmi 14 MB dan oshmasligi kerak.' });
    }

    // Deliver STRICTLY to the requesting verified Admin's personal Telegram chat (NEVER to players or any channel)
    const requesterId = req.telegramUser?.id ? String(req.telegramUser.id).trim() : '';
    const targetAdminChatId = (/^\d+$/.test(requesterId) && config.adminId.includes(requesterId))
      ? requesterId
      : (config.adminId[0] || '');

    if (!targetAdminChatId) {
      return res.status(400).json({ success: false, message: 'Admin Telegram ID aniqlanmadi.' });
    }

    const defaultExt = isJpeg ? '.jpg' : '.png';
    let safeFilename = String(filename || `efootball_poster${defaultExt}`)
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 64) || `efootball_poster${defaultExt}`;
    if (isJpeg && /\.png$/i.test(safeFilename)) {
      safeFilename = safeFilename.replace(/\.png$/i, '.jpg');
    } else if (isPng && /\.jpe?g$/i.test(safeFilename)) {
      safeFilename = safeFilename.replace(/\.jpe?g$/i, '.png');
    }
    const safeCaption = String(caption || '').trim().slice(0, 950);

    const bot = getBotInstance();
    if (!bot) {
      console.log(`[Poster DM Simulation] To Admin ${targetAdminChatId} (${imgBuffer.length} bytes, doc=${Boolean(asDocument)}): ${safeCaption}`);
      return res.json({
        success: true,
        simulated: true,
        targetAdminChatId,
        asDocument: Boolean(asDocument),
        bytes: imgBuffer.length,
        message: 'Poster botingizga yuborildi'
      });
    }

    if (asDocument) {
      await bot.telegram.sendDocument(
        targetAdminChatId,
        { source: imgBuffer, filename: safeFilename },
        {
          caption: safeCaption || 'EFOOTBALL SUPERLIGA • @efootballleagueuz',
          parse_mode: 'HTML'
        }
      );
    } else {
      await bot.telegram.sendPhoto(
        targetAdminChatId,
        { source: imgBuffer, filename: safeFilename },
        {
          caption: safeCaption || 'EFOOTBALL SUPERLIGA • @efootballleagueuz',
          parse_mode: 'HTML'
        }
      );
    }

    return res.json({
      success: true,
      targetAdminChatId,
      asDocument: Boolean(asDocument),
      bytes: imgBuffer.length,
      message: 'Poster botingizga yuborildi'
    });
  } catch (err) {
    console.error('Poster yuborishda xatolik:', err);
    return res.status(500).json({
      success: false,
      message: 'Posterni botga yuborishda xatolik: ' + (err.message || 'Noma‘lum xato')
    });
  }
}

router.post('/poster/send-to-me', express.json({ limit: '15mb' }), handleSendPosterToAdmin);
router.post('/send-poster', express.json({ limit: '15mb' }), handleSendPosterToAdmin);

// 15. Reigning Champion Rotating Titles (GET & POST award-title)
router.get('/reigning-titles', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const reigningTitles = listReigningTitles({ includeTelegramId: true });
    res.json({
      success: true,
      reigningTitles
    });
  } catch (err) {
    console.error('Reigning titles olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Amaldagi chempionlarni yuklashda xatolik.' });
  }
});

router.post('/award-title', async (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const titleKey = req.body?.titleKey || req.body?.title_key;
    const participantId = req.body?.participantId ?? req.body?.participant_id;
    const seasonLabel = req.body?.seasonLabel ?? req.body?.season_label ?? '';

    const result = awardReigningTitle({ titleKey, participantId, seasonLabel });
    scheduleNeonSync('award_title');

    broadcast({
      type: 'match_event',
      leagueId: result.participant.league_id,
      reason: 'title_awarded',
      titleKey: result.title.title_key,
      participantId: result.participant.id
    });
    broadcast({ type: 'standings_updated', leagueId: result.participant.league_id });
    broadcast({ type: 'participants_updated', leagueId: result.participant.league_id });

    // Send congratulatory Telegram DM to champion (fire-and-forget safe)
    notifyTitleAwarded(result.participant, result.meta, result.seasonLabel).catch(() => {});

    const prevText = result.previousHolder && Number(result.previousHolder.participant_id) !== Number(result.participant.id)
      ? ` (eski g'olib ${result.previousHolder.club_name || result.previousHolder.player_name} dan o'tkazildi)`
      : '';
    const extraText = result.uclDirectQualified ? " + ChL yo'llanmasi berildi" : '';

    res.json({
      success: true,
      title: result.title,
      previousHolder: result.previousHolder,
      vipType: result.vipType,
      vipExpiresAt: result.vipExpiresAt,
      uclDirectQualified: result.uclDirectQualified,
      reigningTitles: listReigningTitles({ includeTelegramId: true }),
      message: `${result.meta.label} nishoni ${result.participant.club_name || result.participant.player_name} ga topshirildi! (${result.meta.vipRewardText}${extraText})${prevText}`
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('G‘olibni taqdirlashda xatolik:', err);
    res.status(status).json({ success: false, message: err.message || "G'olibni taqdirlashda xatolik." });
  }
});

// 16. AI System Health Monitor (Manual trigger + diagnostics summary, Admin-only)
router.get('/health/summary', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const hours = parseInt(req.query?.hours, 10) || 12;
    const snapshot = collectHealthSnapshot(hours);
    res.json({ success: true, snapshot });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/health/ai-check', async (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const hours = parseInt(req.body?.hours, 10) || 12;
    const result = await runAiHealthCheck({ trigger: 'manual', hoursBack: hours, notifyAdmins: true });
    res.json(result);
  } catch (err) {
    console.error('AI Health Check xatoligi:', err);
    res.status(500).json({ success: false, message: err.message || 'AI tekshiruvda xatolik yuz berdi.' });
  }
});

// 17. Daily AI Learning & Knowledge Base (Admin-only)
router.get('/ai-learning/knowledge', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const overview = getLearningOverview();
    res.json({ success: true, ...overview });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message || 'Bilim bazasini yuklashda xatolik.' });
  }
});

router.post('/ai-learning/run', async (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const result = await runDailyAiLearning({
      trigger: 'manual',
      notifyAdmins: req.body?.notifyAdmins !== false
    });
    res.json(result);
  } catch (err) {
    console.error('AI Learning run xatoligi:', err);
    res.status(500).json({ success: false, message: err.message || 'AI bilimini yangilashda xatolik.' });
  }
});

router.post('/ai-learning/knowledge', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const factText = String(req.body?.fact_text || req.body?.factText || '').trim();
    const category = String(req.body?.category || 'general').trim();
    if (factText.length < 6) {
      return res.status(400).json({ success: false, message: 'Fakt matni kamida 6 ta belgidan iborat bo‘lishi kerak.' });
    }
    const created = addKnowledgeFact({ category, factText, source: 'support' });
    if (!created) {
      return res.status(400).json({ success: false, message: 'Bu fakt allaqachon mavjud yoki ruxsat etilmagan (masalan, VIP narxi).' });
    }
    res.json({ success: true, fact: created, message: 'Yangi bilim bazaga qo‘shildi!' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/ai-learning/knowledge/:id', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmagan.' });
    }
    const removed = deactivateKnowledgeFact(req.params.id);
    if (!removed) {
      return res.status(404).json({ success: false, message: 'Bilim topilmadi yoki allaqachon o‘chirilgan.' });
    }
    res.json({ success: true, message: 'Bilim bazadan o‘chirildi.' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ============================================================================
// AI CHANNEL JOURNALIST (Match of the Week & Round Recap — Admin Approval Only!)
// ============================================================================
router.post('/ai-media/motw', async (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Faqat adminlar ruxsatiga ega.' });
    }
    const league = resolveLeague(req.body?.league_code || req.body?.league_id || 'A');
    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }
    const round = req.body?.round ? parseInt(req.body.round, 10) : (league.current_round || 1);
    const { generateMatchOfTheWeekPost } = require('../services/aiMediaService');
    const result = await generateMatchOfTheWeekPost(league.id, round, { sendToAdmins: true });
    res.json({
      success: true,
      draftId: result.draftId,
      roundNumber: result.roundNumber,
      leagueCode: result.leagueCode,
      postHtml: result.postHtml,
      message: `${result.leagueCode} Liga ${result.roundNumber}-tur markaziy o'yini anonsi tayyorlandi va Telegram botingizga tasdiqlash uchun yuborildi!`
    });
  } catch (err) {
    console.error('AI MOTW yaratishda xatolik:', err);
    res.status(400).json({ success: false, message: err.message || "Markaziy o'yin anonsini yaratib bo'lmadi." });
  }
});

router.post('/ai-media/recap', async (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Faqat adminlar ruxsatiga ega.' });
    }
    const league = resolveLeague(req.body?.league_code || req.body?.league_id || 'A');
    if (!league) {
      return res.status(404).json({ success: false, message: 'Liga topilmadi.' });
    }
    const round = req.body?.round ? parseInt(req.body.round, 10) : (league.current_round || 1);
    const { generateRoundRecapPost } = require('../services/aiMediaService');
    const result = await generateRoundRecapPost(league.id, round, { sendToAdmins: true });
    res.json({
      success: true,
      draftId: result.draftId,
      roundNumber: result.roundNumber,
      leagueCode: result.leagueCode,
      postHtml: result.postHtml,
      message: `${result.leagueCode} Liga ${result.roundNumber}-tur sharhi tayyorlandi va Telegram botingizga tasdiqlash uchun yuborildi!`
    });
  } catch (err) {
    console.error('AI Tur sharhi yaratishda xatolik:', err);
    res.status(400).json({ success: false, message: err.message || 'Tur sharhini yaratib bo‘lmadi.' });
  }
});

module.exports = router;
