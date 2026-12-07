const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');
const { broadcast, broadcastMatchEvent } = require('../services/websocket');
const { createAdminSession, destroyAdminSession } = require('../middleware/auth');
const { generateRoundRobinFixtures, calculateStandings } = require('../services/fixtureGenerator');
const { checkAndAdvanceRound } = require('../services/roundManager');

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

// 4. Get all participants with Telegram IDs (Admin-only)
router.get('/participants', (req, res) => {
  try {
    const league = db.prepare("SELECT id FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    if (!league) {
      return res.json({ success: true, active: [], waitlist: [], slots: { total: 0, waitlist: 0 } });
    }

    const active = db.prepare(`
      SELECT id, telegram_id, username, first_name, player_name, club_name, club_badge_color, avatar_url, registered_at
      FROM participants
      WHERE league_id = ? AND status = 'active'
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

// 6. Trigger draw / generate Berger schedule
router.post('/draw', (req, res) => {
  try {
    const league = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    if (!league) {
      return res.status(400).json({ success: false, message: 'Faol liga mavjud emas.' });
    }

    const existingCount = db.prepare("SELECT COUNT(*) as count FROM matches WHERE league_id = ?").get(league.id).count;
    if (existingCount > 0 && !req.body.force) {
      return res.status(400).json({
        success: false,
        message: 'Taqvim allaqachon tuzilgan. Qaytadan qur‘a tashlash uchun "force" belgisini yuboring.'
      });
    }

    const participants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'active'").all(league.id);
    if (participants.length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Taqvim tuzish uchun kamida 2 nafar faol ishtirokchi kerak.'
      });
    }

    if (existingCount > 0 && req.body.force) {
      db.prepare('DELETE FROM matches WHERE league_id = ?').run(league.id);
      db.prepare('DELETE FROM predictions WHERE match_id NOT IN (SELECT id FROM matches)').run();
    }

    const fixtures = generateRoundRobinFixtures(participants);
    const maxRound = Math.max(...fixtures.map(f => f.round), 1);

    const insertStmt = db.prepare(`
      INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, status)
      VALUES (?, ?, ?, ?, 'scheduled')
    `);

    const insertMany = db.transaction((fixtureList) => {
      for (const f of fixtureList) {
        insertStmt.run(league.id, f.round, f.homeId, f.awayId);
      }
    });

    insertMany(fixtures);

    db.prepare(`
      UPDATE leagues 
      SET status = 'active', total_rounds = ?, updated_at = CURRENT_TIMESTAMP 
      WHERE id = ?
    `).run(maxRound, league.id);

    broadcast({ type: 'schedule_generated', leagueId: league.id });

    res.json({
      success: true,
      message: `Qur‘a muvaffaqiyatli tashlandi! ${participants.length} ta jamoa uchun ${fixtures.length} ta o‘yin (${maxRound} tur) taqvimi tuzildi.`
    });
  } catch (err) {
    console.error('Taqvim tuzishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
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

// 8. Complete season & archive
router.post('/complete-season', (req, res) => {
  try {
    let league = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    
    // Idempotent check: if already completed, don't error or create duplicate archive
    if (!league) {
      const latest = db.prepare("SELECT * FROM leagues ORDER BY id DESC LIMIT 1").get();
      return res.json({
        success: true,
        alreadyCompleted: true,
        message: latest ? `${latest.season} allaqachon yakunlangan va arxivga saqlangan.` : 'Hech qanday liga topilmadi.'
      });
    }

    // Check if an archive already exists for this league to prevent duplicates
    const existingArchive = db.prepare("SELECT id FROM season_archives WHERE league_id = ?").get(league.id);
    if (!existingArchive) {
      // 1. Gather all active participants
      const participants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'active'").all(league.id);

      // 2. Gather all matches with player names and screenshots
      const matches = db.prepare(`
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

      // 3. Calculate final standings and tie-breakers
      const standings = calculateStandings(participants, matches);

      // 4. Determine awards & winner
      const winner = standings[0] || null;
      const topScorer = [...standings].sort((a, b) => (b.goals_for || 0) - (a.goals_for || 0))[0] || null;
      const playedPlayers = standings.filter(s => (s.played || 0) > 0);
      const bestDefense = [...playedPlayers].sort((a, b) => (a.goals_against || 0) - (b.goals_against || 0))[0] || null;

      const awards = {
        winner: winner ? { player: winner.player_name, club: winner.club_name, points: winner.points } : null,
        topScorer: topScorer && topScorer.goals_for > 0 ? { player: topScorer.player_name, club: topScorer.club_name, goals: topScorer.goals_for } : null,
        bestDefense: bestDefense ? { player: bestDefense.player_name, club: bestDefense.club_name, conceded: bestDefense.goals_against } : null
      };

      // 5. Store permanently into season_archives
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
        JSON.stringify(standings),
        JSON.stringify(matches),
        JSON.stringify(awards)
      );

      console.log(`📦 [SEASON ARCHIVED] ${league.season} (Liga #${league.id}) natijalari muvaffaqiyatli arxivlandi.`);
    }

    // Mark league as completed
    db.prepare("UPDATE leagues SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(league.id);
    broadcast({ type: 'season_completed', leagueId: league.id });
    broadcast({ type: 'standings_updated', leagueId: league.id });

    res.json({
      success: true,
      message: `${league.season} rasman yakunlandi va barcha natijalar arxivga saqlandi!`,
      leagueId: league.id
    });
  } catch (err) {
    console.error('Mavsumni yakunlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. Start New Season (transfers all players with fresh 0 stats, auto-generates fixtures)
router.post('/start-new-season', (req, res) => {
  try {
    const activeLeague = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    if (activeLeague) {
      return res.status(400).json({
        success: false,
        message: 'Avvalgi mavsum hali yakunlanmagan. Yangi mavsum boshlash uchun avval mavsumni yakunlang.'
      });
    }

    const prevLeague = db.prepare("SELECT * FROM leagues ORDER BY id DESC LIMIT 1").get();
    
    // Auto-increment season name: e.g. "1-Mavsum (2026)" -> "2-Mavsum (2026)"
    let nextNum = 2;
    if (prevLeague && prevLeague.season) {
      const match = prevLeague.season.match(/(\d+)-Mavsum/i);
      if (match) nextNum = parseInt(match[1], 10) + 1;
    }
    const nextSeason = req.body.season || `${nextNum}-Mavsum (2026)`;
    const leagueName = req.body.name || prevLeague?.name || 'eFootball Uzbekistan Masters';
    const limit = parseInt(req.body.participant_limit, 10) || prevLeague?.participant_limit || 12;
    const rules = req.body.rules || prevLeague?.rules || '';

    // Create new league
    const stmt = db.prepare(`
      INSERT INTO leagues (name, season, participant_limit, unique_clubs, rules, status, current_round, total_rounds)
      VALUES (?, ?, ?, ?, ?, 'active', 1, 1)
    `);
    const info = stmt.run(leagueName, nextSeason, limit, prevLeague?.unique_clubs || 0, rules);
    const newLeagueId = info.lastInsertRowid;

    // Carry over all active participants from previous league (they NEVER have to re-register!)
    let transferredCount = 0;
    if (prevLeague) {
      const prevParticipants = db.prepare(`
        SELECT telegram_id, username, first_name, player_name, club_name, club_badge_color, avatar_url
        FROM participants 
        WHERE league_id = ? AND status = 'active'
        ORDER BY id ASC
      `).all(prevLeague.id);

      const insertP = db.prepare(`
        INSERT INTO participants (
          league_id, telegram_id, username, first_name, player_name, 
          club_name, club_badge_color, avatar_url, status, waitlist_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 0)
      `);

      for (const p of prevParticipants) {
        insertP.run(newLeagueId, p.telegram_id, p.username, p.first_name, p.player_name, p.club_name, p.club_badge_color, p.avatar_url);
        transferredCount++;
      }
    }

    // Auto-generate fresh round-robin schedule for new season
    const newParticipants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'active'").all(newLeagueId);
    let totalMatches = 0;
    let maxRound = 1;

    if (newParticipants.length >= 2) {
      const fixtures = generateRoundRobinFixtures(newParticipants);
      maxRound = Math.max(...fixtures.map(f => f.round), 1);
      totalMatches = fixtures.length;

      const insertMatch = db.prepare(`
        INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, status)
        VALUES (?, ?, ?, ?, 'scheduled')
      `);

      for (const f of fixtures) {
        insertMatch.run(newLeagueId, f.round, f.homeId, f.awayId);
      }

      db.prepare("UPDATE leagues SET total_rounds = ?, current_round = 1 WHERE id = ?").run(maxRound, newLeagueId);
    }

    broadcast({ type: 'new_season_started', leagueId: newLeagueId, season: nextSeason });
    broadcast({ type: 'standings_updated', leagueId: newLeagueId });

    res.json({
      success: true,
      message: `Yangi ${nextSeason} muvaffaqiyatli boshlandi! ${transferredCount} ta o‘yinchi qayta ro‘yxatdan o‘tmasdan yangi mavsumga o‘tkazildi.`,
      leagueId: newLeagueId,
      transferredPlayers: transferredCount,
      totalMatches,
      totalRounds: maxRound
    });
  } catch (err) {
    console.error('Yangi mavsum boshlashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10. Manually edit any match score, screenshot, status, and stats
router.put('/matches/:id', async (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    const { home_score, away_score, status, screenshot_url, stats } = req.body;

    const match = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_name, h.telegram_id as home_tg,
        a.player_name as away_name, a.telegram_id as away_tg
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const h = home_score !== undefined && home_score !== null && home_score !== '' ? parseInt(home_score, 10) : match.home_score;
    const a = away_score !== undefined && away_score !== null && away_score !== '' ? parseInt(away_score, 10) : match.away_score;

    // Status: default to 'submitted' if scores exist so both players are requested to confirm
    let s = status;
    if (!s) {
      s = (h !== null && a !== null) ? 'submitted' : match.status;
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
    // If 'finished': explicitly finalized, so both are 1.
    // If 'submitted':
    //   - If the submitter is Home player: Home is confirmed (1), Away is pending (0).
    //   - If the submitter is Away player: Away is confirmed (1), Home is pending (0).
    //   - If 3rd party admin: both are 0 until confirmed.
    let homeConfirmed = 0;
    let awayConfirmed = 0;
    if (s === 'finished') {
      homeConfirmed = 1;
      awayConfirmed = 1;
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

    db.prepare(`
      UPDATE matches
      SET home_score = ?,
          away_score = ?,
          status = ?,
          screenshot_url = ?,
          stats_json = ?,
          home_confirmed = ?,
          away_confirmed = ?,
          dispute_reason = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(h, a, s, scUrl, statsJson, homeConfirmed, awayConfirmed, matchId);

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

    // Only if finished, settle prediction points and check auto-advance round
    if (s === 'finished' && h !== null && a !== null) {
      try {
        const { settlePredictions } = require('./results');
        if (typeof settlePredictions === 'function') {
          settlePredictions(matchId, h, a);
        }
      } catch (e) {}

      checkAndAdvanceRound(match.league_id);
      broadcast({ type: 'standings_updated', leagueId: match.league_id });
    }

    let parsedStats = null;
    try { if (statsJson) parsedStats = JSON.parse(statsJson); } catch (e) {}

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
      db.prepare('DELETE FROM matches').run();
      db.prepare('DELETE FROM participants').run();
      db.prepare('DELETE FROM season_archives').run();
      db.prepare('DELETE FROM leagues').run();

      const insLeague = db.prepare(`
        INSERT INTO leagues (id, name, season, participant_limit, unique_clubs, rules, status, current_round, total_rounds, created_at, updated_at)
        VALUES (@id, @name, @season, @participant_limit, @unique_clubs, @rules, @status, @current_round, @total_rounds, @created_at, @updated_at)
      `);
      for (const l of snap.leagues) {
        insLeague.run({
          id: l.id,
          name: l.name,
          season: l.season,
          participant_limit: l.participant_limit ?? 12,
          unique_clubs: l.unique_clubs ?? 0,
          rules: l.rules ?? null,
          status: l.status ?? 'registration',
          current_round: l.current_round ?? 1,
          total_rounds: l.total_rounds ?? 1,
          created_at: l.created_at ?? new Date().toISOString(),
          updated_at: l.updated_at ?? new Date().toISOString()
        });
      }

      const insParticipant = db.prepare(`
        INSERT INTO participants (id, league_id, telegram_id, username, first_name, player_name, club_name, club_badge_color, avatar_url, status, waitlist_order, registered_at)
        VALUES (@id, @league_id, @telegram_id, @username, @first_name, @player_name, @club_name, @club_badge_color, @avatar_url, @status, @waitlist_order, @registered_at)
      `);
      for (const p of snap.participants) {
        insParticipant.run({
          id: p.id,
          league_id: p.league_id,
          telegram_id: String(p.telegram_id),
          username: p.username ?? null,
          first_name: p.first_name ?? null,
          player_name: p.player_name,
          club_name: p.club_name ?? '',
          club_badge_color: p.club_badge_color ?? '#7c528a',
          avatar_url: p.avatar_url ?? null,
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
    if (!filename || typeof filename !== 'string' || !/^match_\d+_\d+\.(jpg|jpeg|png|webp)$/i.test(filename)) {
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

module.exports = router;
