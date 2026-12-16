const express = require('express');
const router = express.Router();
const db = require('../db');
const { generateRoundRobinFixtures, calculateStandings } = require('../services/fixtureGenerator');
const { broadcast, broadcastMatchEvent } = require('../services/websocket');
const { notifyMatchReminder, sendTelegramNotification, createAppButton, escapeHtml } = require('../services/botNotifier');
const { parseRoundLocks, isRoundLockedForLeague, checkAndAdvanceRound } = require('../services/roundManager');
const config = require('../config');
const { resolveLeague, getUserVipStatus } = require('../services/leagueHelper');
const { formatMatchRow } = require('./leagues');
const { requireAuth } = require('../middleware/auth');
const { handleSubmitMatchResult } = require('./results');
const { pingOpponent } = require('../services/pingService');
const { scheduleNeonSync } = require('../services/neonSync');
const { attachTitlesToStandings } = require('../services/titlesService');
const { formatClubWithUserHtml } = require('../services/notificationsService');
const { t, getUserLang } = require('../services/i18n');

const ALLOWED_TIME_SLOTS = ['now', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00'];

function formatTimeSlotLabel(slot, lang = 'uz') {
  return slot === 'now' ? (lang === 'pt' ? 'Agora' : 'Hozir') : String(slot || '');
}

// Ping opponent via Telegram bot (for opponents without @username or direct call-out)
router.post('/ping-opponent', requireAuth, async (req, res) => {
  try {
    const result = await pingOpponent({
      req,
      targetParticipantId: req.body?.participant_id || req.body?.player_id || null,
      matchId: req.body?.match_id || null
    });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('Match ping-opponent xatoligi:', err);
    return res.status(500).json({ success: false, message: 'Raqibni chaqirishda xatolik yuz berdi.' });
  }
});

// Get matches for selected league (?league=A|B|C|D) with strict non-admin visibility filter
router.get('/', (req, res) => {
  try {
    const league = resolveLeague(req.query.league || req.query.code);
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

      const matches = db.prepare(query).all(...params);
      const rounds = db.prepare('SELECT DISTINCT round FROM matches WHERE league_id = ? ORDER BY round ASC').all(league.id).map(r => r.round);
      const roundsInfo = rounds.map(r => ({
        round: r,
        isCurrent: r === curRound,
        isCompleted: r < curRound,
        isLocked: isRoundLockedForLeague(league, r)
      }));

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
        matches: matches.map(m => formatMatchRow(m, league, true))
      });
    }

    // NON-ADMIN: Strictly current_round AND own single match only!
    const telegramId = req.isAuthenticated ? String(req.telegramUser?.id || '') : '';
    const vipInfo = getUserVipStatus(telegramId);
    const hasSchedule = db.prepare('SELECT COUNT(*) as c FROM matches WHERE league_id = ?').get(league.id).c > 0;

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
        hasSchedule,
        rounds: hasSchedule ? [curRound] : [],
        roundsInfo: hasSchedule ? [{ round: curRound, isCurrent: true, isCompleted: false, isLocked: isRoundLockedForLeague(league, curRound) }] : [],
        matches: []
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
        hasSchedule,
        rounds: hasSchedule ? [curRound] : [],
        roundsInfo: hasSchedule ? [{ round: curRound, isCurrent: true, isCompleted: false, isLocked: isRoundLockedForLeague(league, curRound) }] : [],
        matches: []
      });
    }

    const ownMatches = db.prepare(`
      ${baseSelect}
      AND m.round = ?
      AND (m.home_participant_id = ? OR m.away_participant_id = ?)
      ORDER BY m.id ASC
      LIMIT 1
    `).all(league.id, curRound, myParticipant.id, myParticipant.id);

    res.json({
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
      isByeRound: hasSchedule && ownMatches.length === 0,
      rounds: hasSchedule ? [curRound] : [],
      roundsInfo: hasSchedule ? [{ round: curRound, isCurrent: true, isCompleted: false, isLocked: isRoundLockedForLeague(league, curRound) }] : [],
      matches: ownMatches.map(m => formatMatchRow(m, league, false))
    });
  } catch (err) {
    console.error('Uchrashuvlarni olishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message, message: 'Uchrashuvlarni yuklashda xatolik' });
  }
});

// Get matches of a specific round (Admin: all; Regular user: strictly own matches in round <= current_round)
router.get('/round/:round', (req, res) => {
  try {
    const roundNum = parseInt(req.params.round, 10);
    const league = resolveLeague(req.query.league || req.query.code);
    if (!league) {
      return res.json({ success: true, matches: [], round: roundNum });
    }

    const curRound = league.current_round || 1;
    let query = `
      SELECT 
        m.*,
        h.player_name as home_player_name,
        h.club_id as home_club_id,
        h.club_name as home_club_name,
        h.club_badge_color as home_badge_color,
        h.avatar_url as home_avatar_url,
        h.telegram_id as home_telegram_id,
        a.player_name as away_player_name,
        a.club_id as away_club_id,
        a.club_name as away_club_name,
        a.club_badge_color as away_badge_color,
        a.avatar_url as away_avatar_url,
        a.telegram_id as away_telegram_id
      FROM matches m
      LEFT JOIN participants h ON m.home_participant_id = h.id
      LEFT JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ? AND m.round = ?
    `;
    const params = [league.id, roundNum];

    if (!req.isAdmin) {
      if (roundNum > curRound) {
        return res.json({
          success: true,
          leagueId: league.id,
          currentRound: curRound,
          totalRounds: league.total_rounds || 1,
          round: roundNum,
          matches: []
        });
      }
      const telegramId = req.isAuthenticated ? String(req.telegramUser?.id || '') : '';
      const myP = telegramId
        ? db.prepare("SELECT id FROM participants WHERE league_id = ? AND telegram_id = ? AND status != 'removed' LIMIT 1").get(league.id, telegramId)
        : null;
      if (!myP) {
        return res.json({
          success: true,
          leagueId: league.id,
          currentRound: curRound,
          totalRounds: league.total_rounds || 1,
          round: roundNum,
          matches: []
        });
      }
      query += ' AND (m.home_participant_id = ? OR m.away_participant_id = ?)';
      params.push(myP.id, myP.id);
    }

    query += ' ORDER BY m.id ASC';
    const matches = db.prepare(query).all(...params);

    res.json({
      success: true,
      leagueId: league.id,
      currentRound: curRound,
      totalRounds: league.total_rounds || 1,
      round: roundNum,
      matches: matches.map(m => formatMatchRow(m, league, req.isAdmin))
    });
  } catch (err) {
    console.error('Tur o‘yinlarini olishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Get single match by ID (non-admin can only inspect own match in round <= current_round)
router.get('/:id', (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    const match = db.prepare(`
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
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(match.league_id);
    if (!req.isAdmin) {
      const telegramId = req.isAuthenticated ? String(req.telegramUser?.id || '') : '';
      const isParticipant = Boolean(telegramId && (String(match.home_telegram_id) === telegramId || String(match.away_telegram_id) === telegramId));
      const curRound = league?.current_round || 1;
      if (!isParticipant || match.round > curRound) {
        return res.status(403).json({
          success: false,
          message: 'Ushbu uchrashuv tafsilotlarini faqat unda qatnashuvchi o‘yinchilar (joriy turda) yoki admin ko‘ra oladi.'
        });
      }
    }

    res.json({
      success: true,
      match: formatMatchRow(match, league, req.isAdmin)
    });
  } catch (err) {
    console.error('Uchrashuv ma\'lumotlarini olishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Admin: Generate round-robin fixture schedule (Qur'a / Taqvim)
router.post('/generate-schedule', (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Faqat admin uchun ruxsat etilgan.' });
    }

    const league = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    if (!league) {
      return res.status(400).json({ success: false, message: 'Faol liga mavjud emas.' });
    }

    // Check existing matches
    const existingCount = db.prepare("SELECT COUNT(*) as count FROM matches WHERE league_id = ?").get(league.id).count;
    if (existingCount > 0 && !req.body.force) {
      return res.status(400).json({
        success: false,
        message: 'Taqvim allaqachon tuzilgan. Qaytadan qur\'a tashlash uchun "force" belgisini yuboring.'
      });
    }

    const participants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'active'").all(league.id);
    if (participants.length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Taqvim tuzish uchun kamida 2 nafar faol ishtirokchi kerak.'
      });
    }

    // Clear existing matches if force
    if (existingCount > 0 && req.body.force) {
      db.prepare('DELETE FROM matches WHERE league_id = ?').run(league.id);
      db.prepare('DELETE FROM predictions WHERE match_id NOT IN (SELECT id FROM matches)').run();
    }

    // Generate round-robin schedule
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

    // Update league status to active
    db.prepare(`
      UPDATE leagues 
      SET status = 'active', total_rounds = ?, updated_at = CURRENT_TIMESTAMP 
      WHERE id = ?
    `).run(maxRound, league.id);

    broadcast({ type: 'schedule_generated', leagueId: league.id, totalMatches: fixtures.length });

    res.json({
      success: true,
      message: `Taqvim muvaffaqiyatli tuzildi! Jami ${fixtures.length} ta uchrashuv va ${maxRound} ta tur yaratildi.`,
      totalMatches: fixtures.length,
      totalRounds: maxRound
    });
  } catch (err) {
    console.error('Taqvim tuzishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Admin: Send match reminder to both participants
router.post('/:id/remind', async (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Faqat admin uchun ruxsat etilgan.' });
    }

    const matchId = parseInt(req.params.id, 10);
    const match = db.prepare(`
      SELECT 
        m.*,
        h.player_name as home_name, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.club_name as away_club, a.telegram_id as away_tg
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    await notifyMatchReminder(
      match.home_tg,
      match.away_tg,
      `${match.home_name} (${match.home_club})`,
      `${match.away_name} (${match.away_club})`,
      match.round
    );

    res.json({ success: true, message: 'Eslatma ikkala ishtirokchiga yuborildi!' });
  } catch (err) {
    console.error('Eslatma yuborishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Get Standings Table (Turnir jadvali) — supports ?league=A|B|C|D
router.get('/table/standings', (req, res) => {
  try {
    const league = resolveLeague(req.query.league || req.query.code);
    if (!league) {
      return res.json({ success: true, standings: [] });
    }

    const participants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')").all(league.id);
    const matches = db.prepare("SELECT * FROM matches WHERE league_id = ?").all(league.id);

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
    console.error('Turnir jadvalini hisoblashda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Mutual match postponement vote (both players click "O'yinni qoldirish" -> status = 'postponed')
router.post('/:id/postpone-vote', requireAuth, async (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    if (!Number.isFinite(matchId)) {
      return res.status(400).json({ success: false, message: "Noto'g'ri uchrashuv ID." });
    }

    const telegramId = String(req.telegramUser?.id || '').trim();
    const cancelVote = Boolean(req.body?.cancel);

    const match = db.prepare(`
      SELECT
        m.*,
        l.code as league_code, l.name as league_name, l.current_round as league_current_round,
        h.player_name as home_name, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.club_name as away_club, a.telegram_id as away_tg
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const isHome = Boolean(telegramId && String(match.home_tg) === telegramId);
    const isAway = Boolean(telegramId && String(match.away_tg) === telegramId);

    if (!isHome && !isAway) {
      return res.status(403).json({
        success: false,
        message: "O'yinni qoldirish tugmasini faqat shu uchrashuvdagi ikki o'yinchi bosa oladi."
      });
    }

    if (match.status === 'finished' || match.status === 'cancelled') {
      return res.status(400).json({
        success: false,
        message: "Yakunlangan yoki bekor qilingan o'yinni qoldirib bo'lmaydi."
      });
    }

    if (match.status === 'postponed') {
      return res.json({
        success: true,
        postponed: true,
        home_postpone_req: 1,
        away_postpone_req: 1,
        message: "Bu o'yin allaqachon qoldirilgan."
      });
    }

    let nextHomeReq = Number(match.home_postpone_req) ? 1 : 0;
    let nextAwayReq = Number(match.away_postpone_req) ? 1 : 0;

    if (isHome) nextHomeReq = cancelVote ? 0 : 1;
    if (isAway) nextAwayReq = cancelVote ? 0 : 1;

    const leagueLabel = `${(match.league_code || 'A').toUpperCase()} Liga`;
    const homeLabel = match.home_club || match.home_name || 'Mezbon';
    const awayLabel = match.away_club || match.away_name || 'Mehmon';
    const myLabel = isHome ? homeLabel : awayLabel;
    const oppTg = isHome ? String(match.away_tg || '') : String(match.home_tg || '');

    if (nextHomeReq === 1 && nextAwayReq === 1) {
      // BOTH players agreed -> officially postpone the match!
      db.prepare(`
        UPDATE matches
        SET status = 'postponed',
            home_score = NULL,
            away_score = NULL,
            home_confirmed = 0,
            away_confirmed = 0,
            home_postpone_req = 1,
            away_postpone_req = 1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(matchId);

      checkAndAdvanceRound(match.league_id);
      broadcast({ type: 'standings_updated', leagueId: match.league_id });
      if (typeof broadcastMatchEvent === 'function') {
        broadcastMatchEvent(matchId, {
          status: 'postponed',
          home_score: null,
          away_score: null,
          home_postpone_req: 1,
          away_postpone_req: 1
        });
      }

      // Notify BOTH players (in their preferred language) & ALL admins
      const leagueCodeUpper = (match.league_code || 'A').toUpperCase();
      for (const tgId of [match.home_tg, match.away_tg]) {
        const tgStr = String(tgId || '').trim();
        if (!/^\d+$/.test(tgStr)) continue;
        const pLang = getUserLang(db, tgStr);
        const pLeague = pLang === 'pt' ? `Liga ${leagueCodeUpper}` : `${leagueCodeUpper} Liga`;
        const playerMsg = t(pLang, 'bot.postponeAgreedPlayer', {
          league: escapeHtml(pLeague),
          round: match.round,
          home: escapeHtml(homeLabel),
          away: escapeHtml(awayLabel)
        });
        const appBtn = config.miniAppUrl && config.miniAppUrl.startsWith('https://')
          ? { inline_keyboard: [[createAppButton(t(pLang, 'bot.openMatchesBtn'), config.miniAppUrl)]] }
          : null;
        sendTelegramNotification(tgStr, playerMsg, appBtn).catch(() => {});
      }

      const adminMsg =
        `⏸ <b>O'yin qoldirildi (${escapeHtml(leagueLabel)} • ${match.round}-tur)</b>\n\n` +
        `⚔️ <b>${escapeHtml(homeLabel)}</b> vs <b>${escapeHtml(awayLabel)}</b>\n` +
        `📌 Sabab: Har ikki o'yinchi o'yinni qoldirish tugmasini bosdi.\n` +
        `Admin Panel -> Turlar va Hisob bo'limida ko'rishingiz mumkin.`;
      const adminBtn = config.miniAppUrl && config.miniAppUrl.startsWith('https://')
        ? { inline_keyboard: [[createAppButton('⚙️ Admin Panelni ochish', `${config.miniAppUrl}?tab=admin`)]] }
        : null;

      for (const aId of (config.adminId || [])) {
        if (/^\d+$/.test(String(aId))) {
          sendTelegramNotification(String(aId), adminMsg, adminBtn).catch(() => {});
        }
      }

      return res.json({
        success: true,
        postponed: true,
        waitingOpponent: false,
        home_postpone_req: 1,
        away_postpone_req: 1,
        message: "Har ikki o'yinchi roziligi bilan o'yin qoldirildi!"
      });
    }

    // Only 1 player voted (or withdrew vote)
    db.prepare(`
      UPDATE matches
      SET home_postpone_req = ?,
          away_postpone_req = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(nextHomeReq, nextAwayReq, matchId);

    if (typeof broadcastMatchEvent === 'function') {
      broadcastMatchEvent(matchId, {
        status: match.status,
        home_postpone_req: nextHomeReq,
        away_postpone_req: nextAwayReq
      });
    }

    if (!cancelVote && /^\d+$/.test(oppTg)) {
      const oppLang = getUserLang(db, oppTg);
      const leagueCodeUpper = (match.league_code || 'A').toUpperCase();
      const oppLeague = oppLang === 'pt' ? `Liga ${leagueCodeUpper}` : `${leagueCodeUpper} Liga`;
      const oppMsg = t(oppLang, 'bot.postponeRequestedOpp', {
        league: escapeHtml(oppLeague),
        round: match.round,
        requester: escapeHtml(myLabel)
      });
      const oppBtn = config.miniAppUrl && config.miniAppUrl.startsWith('https://')
        ? { inline_keyboard: [[createAppButton(t(oppLang, 'bot.openMatchBtn'), `${config.miniAppUrl}?match_id=${matchId}&view=matches`)]] }
        : null;
      sendTelegramNotification(oppTg, oppMsg, oppBtn).catch(() => {});
    }

    return res.json({
      success: true,
      postponed: false,
      waitingOpponent: !cancelVote,
      home_postpone_req: nextHomeReq,
      away_postpone_req: nextAwayReq,
      message: cancelVote
        ? "O'yinni qoldirish so'rovingiz bekor qilindi."
        : "So'rovingiz yuborildi (1/2). Raqibingiz ham 'O'yinni qoldirish' tugmasini bossa o'yin qoldiriladi."
    });
  } catch (err) {
    console.error('Match postpone-vote xatoligi:', err);
    return res.status(500).json({ success: false, message: "O'yinni qoldirishda xatolik yuz berdi." });
  }
});

// Propose an upfront match start time (only home/away active participant, status === 'scheduled')
router.post('/:id/propose-time', requireAuth, async (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    if (!Number.isFinite(matchId)) {
      return res.status(400).json({ success: false, message: "Noto'g'ri uchrashuv ID." });
    }

    const rawSlot = String(req.body?.timeSlot ?? req.body?.time_slot ?? '').trim().toLowerCase();
    if (!ALLOWED_TIME_SLOTS.includes(rawSlot)) {
      return res.status(400).json({
        success: false,
        message: "Noto'g'ri vaqt tanlandi. Ruxsat etilgan: Hozir yoki 16:00–22:00."
      });
    }

    const telegramId = String(req.telegramUser?.id || '').trim();
    const match = db.prepare(`
      SELECT
        m.*,
        l.code as league_code, l.name as league_name,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg, h.status as home_status,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg, a.status as away_status
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const isHome = Boolean(telegramId && String(match.home_tg) === telegramId && match.home_status === 'active');
    const isAway = Boolean(telegramId && String(match.away_tg) === telegramId && match.away_status === 'active');
    if (!isHome && !isAway) {
      return res.status(403).json({
        success: false,
        message: "Faqat shu o'yindagi mezbon yoki mehmon ishtirokchi vaqt taklif qila oladi."
      });
    }

    if (match.status !== 'scheduled') {
      return res.status(400).json({
        success: false,
        message: "Faqat hali o'ynalmagan (rejalashtirilgan) uchrashuv uchun vaqt kelishish mumkin."
      });
    }

    const proposerId = isHome ? match.home_participant_id : match.away_participant_id;
    const oppTg = isHome ? String(match.away_tg || '').trim() : String(match.home_tg || '').trim();
    const proposerTag = isHome
      ? formatClubWithUserHtml({ clubName: match.home_club || match.home_name, username: match.home_username, firstName: match.home_first_name, playerName: match.home_name, telegramId: match.home_tg })
      : formatClubWithUserHtml({ clubName: match.away_club || match.away_name, username: match.away_username, firstName: match.away_first_name, playerName: match.away_name, telegramId: match.away_tg });

    db.prepare(`
      UPDATE matches
      SET proposed_time = ?,
          proposed_by_participant_id = ?,
          agreed_time = NULL,
          agreed_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(rawSlot, proposerId, matchId);

    scheduleNeonSync('match_time_proposed');

    const timeLabel = formatTimeSlotLabel(rawSlot);
    broadcast({ type: 'match_event', leagueId: match.league_id, matchId, reason: 'time_proposed' });
    if (typeof broadcastMatchEvent === 'function') {
      broadcastMatchEvent(matchId, {
        status: match.status,
        proposed_time: rawSlot,
        proposed_by_participant_id: proposerId,
        agreed_time: null,
        agreed_at: null
      });
    }

    // Notify opponent immediately via Telegram Bot with 1-click accept callback (in opponent's language)
    if (/^\d+$/.test(oppTg)) {
      const oppLang = getUserLang(db, oppTg);
      const oppTimeLabel = formatTimeSlotLabel(rawSlot, oppLang);
      const oppMsg = t(oppLang, 'bot.timeProposed', {
        proposer: proposerTag,
        round: match.round,
        time: escapeHtml(oppTimeLabel)
      });
      const inlineKeyboard = [
        [{ text: t(oppLang, 'bot.timeAcceptBtn', { time: oppTimeLabel }), callback_data: `match_time_accept:${matchId}` }],
        [createAppButton(t(oppLang, 'bot.timeOtherBtn'), `${config.miniAppUrl}?match_id=${matchId}&view=matches`)]
      ];
      sendTelegramNotification(oppTg, oppMsg, { inline_keyboard: inlineKeyboard }).catch(() => {});
    }

    return res.json({
      success: true,
      matchId,
      proposed_time: rawSlot,
      proposed_by_participant_id: proposerId,
      agreed_time: null,
      agreed_at: null,
      timeLabel,
      message: `Taklif yuborildi: ${timeLabel}. Raqib tasdiqlashi kutilmoqda.`
    });
  } catch (err) {
    console.error('Match propose-time xatoligi:', err);
    return res.status(500).json({ success: false, message: 'Vaqt taklif qilishda xatolik yuz berdi.' });
  }
});

// Confirm opponent's proposed match start time (strictly the OTHER participant only)
router.post('/:id/confirm-time', requireAuth, async (req, res) => {
  try {
    const matchId = parseInt(req.params.id, 10);
    if (!Number.isFinite(matchId)) {
      return res.status(400).json({ success: false, message: "Noto'g'ri uchrashuv ID." });
    }

    const telegramId = String(req.telegramUser?.id || '').trim();
    const match = db.prepare(`
      SELECT
        m.*,
        l.code as league_code, l.name as league_name,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg, h.status as home_status,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg, a.status as away_status
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.id = ?
    `).get(matchId);

    if (!match) {
      return res.status(404).json({ success: false, message: 'Uchrashuv topilmadi.' });
    }

    const isHome = Boolean(telegramId && String(match.home_tg) === telegramId && match.home_status === 'active');
    const isAway = Boolean(telegramId && String(match.away_tg) === telegramId && match.away_status === 'active');
    if (!isHome && !isAway) {
      return res.status(403).json({
        success: false,
        message: "Faqat shu uchrashuv ishtirokchilari vaqtni tasdiqlay oladi."
      });
    }

    if (match.status !== 'scheduled') {
      return res.status(400).json({
        success: false,
        message: "Bu uchrashuv endi rejalashtirilgan holatda emas."
      });
    }

    if (!match.proposed_time || !match.proposed_by_participant_id) {
      return res.status(400).json({
        success: false,
        message: "Tasdiqlash uchun faol vaqt taklifi topilmadi."
      });
    }

    const myParticipantId = isHome ? match.home_participant_id : match.away_participant_id;
    if (Number(match.proposed_by_participant_id) === Number(myParticipantId)) {
      return res.status(403).json({
        success: false,
        message: "O'zingiz yuborgan vaqt taklifini o'zingiz tasdiqlay olmaysiz — raqib tasdig'ini kuting."
      });
    }

    db.prepare(`
      UPDATE matches
      SET agreed_time = proposed_time,
          agreed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(matchId);

    scheduleNeonSync('match_time_confirmed');

    const timeLabel = formatTimeSlotLabel(match.proposed_time);
    const leagueLabel = `${(match.league_code || 'A').toUpperCase()} Liga`;
    const homeTag = formatClubWithUserHtml({ clubName: match.home_club || match.home_name, username: match.home_username, firstName: match.home_first_name, playerName: match.home_name, telegramId: match.home_tg });
    const awayTag = formatClubWithUserHtml({ clubName: match.away_club || match.away_name, username: match.away_username, firstName: match.away_first_name, playerName: match.away_name, telegramId: match.away_tg });

    broadcast({ type: 'match_event', leagueId: match.league_id, matchId, reason: 'time_confirmed' });
    if (typeof broadcastMatchEvent === 'function') {
      broadcastMatchEvent(matchId, {
        status: match.status,
        proposed_time: match.proposed_time,
        proposed_by_participant_id: match.proposed_by_participant_id,
        agreed_time: match.proposed_time,
        agreed_at: new Date().toISOString()
      });
    }

    const leagueCodeUpper = (match.league_code || 'A').toUpperCase();
    for (const tgId of [match.home_tg, match.away_tg]) {
      const tgStr = String(tgId || '').trim();
      if (!/^\d+$/.test(tgStr)) continue;
      const pLang = getUserLang(db, tgStr);
      const pTime = formatTimeSlotLabel(match.proposed_time, pLang);
      const pLeague = pLang === 'pt' ? `Liga ${leagueCodeUpper}` : `${leagueCodeUpper} Liga`;
      const agreedMsg = t(pLang, 'bot.timeAgreed', {
        time: escapeHtml(pTime),
        league: escapeHtml(pLeague),
        round: match.round,
        home: homeTag,
        away: awayTag
      });
      const appMarkup = {
        inline_keyboard: [[createAppButton(t(pLang, 'bot.openMatchBtn'), `${config.miniAppUrl}?match_id=${matchId}&view=matches`)]]
      };
      sendTelegramNotification(tgStr, agreedMsg, appMarkup).catch(() => {});
    }

    return res.json({
      success: true,
      matchId,
      agreed_time: match.proposed_time,
      timeLabel,
      message: `O'yin vaqti kelishildi: ${timeLabel}`
    });
  } catch (err) {
    console.error('Match confirm-time xatoligi:', err);
    return res.status(500).json({ success: false, message: 'Vaqtni tasdiqlashda xatolik yuz berdi.' });
  }
});

// Strict match result submission alias: POST /api/matches/:id/submit
// Enforces initData participant ownership (home_participant_id / away_participant_id) + active round lock (403 Forbidden)
router.post('/:id/submit', requireAuth, handleSubmitMatchResult);

module.exports = router;
