const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { broadcast } = require('../services/websocket');
const { listActiveDivisions, findUserParticipant } = require('../services/leagueHelper');

function buildWaitingRoomState(telegramId = null) {
  const divisions = listActiveDivisions();
  const openDivisions = divisions.filter(d => d.registration_open !== false && d.active_count < d.participant_limit);
  const allLeaguesFull = divisions.length > 0 && openDivisions.length === 0;
  const paidEntryEnabled = divisions.some(d => d.paid_entry_enabled === true);
  const limit = db.getWaitingRoomLimit();

  const waitingRows = db.prepare(`
    SELECT id, telegram_id, username, first_name, favorite_club, created_at
    FROM waiting_room
    WHERE status = 'waiting'
    ORDER BY id ASC
  `).all();

  const count = waitingRows.length;
  const seatsLeft = Math.max(0, limit - count);

  let myEntry = null;
  if (telegramId) {
    const tgStr = String(telegramId).trim();
    const idx = waitingRows.findIndex(r => String(r.telegram_id) === tgStr);
    if (idx !== -1) {
      const row = waitingRows[idx];
      myEntry = {
        id: row.id,
        position: idx + 1,
        favorite_club: row.favorite_club || '',
        created_at: row.created_at
      };
    }
  }

  return {
    allLeaguesFull,
    paidEntryEnabled,
    limit,
    count,
    seatsLeft,
    isFull: count >= limit,
    myEntry,
    divisions
  };
}

/**
 * GET /api/waitlist/status
 * Public-safe status of the 50-seat global Waiting Room ("Kutuv zali") + user's own queue position if authenticated.
 */
router.get('/status', (req, res) => {
  try {
    const tgId = req.telegramUser?.id ? String(req.telegramUser.id) : null;
    const state = buildWaitingRoomState(tgId);
    res.json({ success: true, ...state });
  } catch (err) {
    console.error('Kutuv zali holatini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

/**
 * POST /api/waitlist/join
 * Authenticated user enrolls in the 50-seat Waiting Room (no duplicate entries).
 */
router.post('/join', requireAuth, (req, res) => {
  try {
    const tgUser = req.telegramUser;
    const telegramId = String(tgUser?.id || '').trim();
    if (!telegramId || req.isAdminSession) {
      return res.status(401).json({ success: false, message: 'Ilovani Telegram bot ichidan oching.' });
    }

    // Already an active league participant?
    const existingParticipant = findUserParticipant(telegramId);
    if (existingParticipant) {
      return res.status(400).json({
        success: false,
        code: 'ALREADY_IN_LEAGUE',
        message: 'Siz allaqachon faol ligada ishtirok etmoqdasiz.'
      });
    }

    const cleanUsername = tgUser.username ? String(tgUser.username).trim().replace(/^@+/, '') : null;
    const cleanFirstName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ').trim().slice(0, 64) || null;
    const favoriteClub = String(req.body?.favorite_club || '').trim().slice(0, 60);

    const existing = db.prepare('SELECT * FROM waiting_room WHERE telegram_id = ? LIMIT 1').get(telegramId);
    if (existing && existing.status === 'waiting') {
      const state = buildWaitingRoomState(telegramId);
      return res.status(409).json({
        success: false,
        code: 'ALREADY_IN_WAITLIST',
        position: state.myEntry?.position || 1,
        ...state,
        message: `Siz allaqachon kutuv zalidasiz (#${state.myEntry?.position || 1}-navbat).`
      });
    }

    const limit = db.getWaitingRoomLimit();
    const curCount = db.prepare("SELECT COUNT(*) as c FROM waiting_room WHERE status = 'waiting'").get().c;
    if (curCount >= limit) {
      return res.status(400).json({
        success: false,
        code: 'WAITLIST_FULL',
        message: `Kutuv zali to'lgan (${limit}/${limit}). Joy bo'shashini kuting.`
      });
    }

    if (existing) {
      db.prepare(`
        UPDATE waiting_room
        SET username = ?, first_name = ?, favorite_club = ?, status = 'waiting',
            assigned_league_code = NULL, assigned_club_id = NULL,
            created_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(cleanUsername, cleanFirstName, favoriteClub, existing.id);
    } else {
      db.prepare(`
        INSERT INTO waiting_room (telegram_id, username, first_name, favorite_club, status)
        VALUES (?, ?, ?, ?, 'waiting')
      `).run(telegramId, cleanUsername, cleanFirstName, favoriteClub);
    }

    const state = buildWaitingRoomState(telegramId);
    broadcast({ type: 'waitlist_updated', count: state.count, limit: state.limit });

    res.json({
      success: true,
      position: state.myEntry?.position || state.count,
      ...state,
      message: `Siz kutuv zaliga #${state.myEntry?.position || state.count}-o'ringa yozildingiz!`
    });
  } catch (err) {
    console.error('Kutuv zaliga yozilishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

/**
 * DELETE /api/waitlist/leave
 * Authenticated user leaves the Waiting Room queue.
 */
router.delete('/leave', requireAuth, (req, res) => {
  try {
    const telegramId = String(req.telegramUser?.id || '').trim();
    if (!telegramId) {
      return res.status(401).json({ success: false, message: 'Autentifikatsiya talab qilinadi.' });
    }

    db.prepare("DELETE FROM waiting_room WHERE telegram_id = ? AND status = 'waiting'").run(telegramId);
    const state = buildWaitingRoomState(telegramId);
    broadcast({ type: 'waitlist_updated', count: state.count, limit: state.limit });

    res.json({
      success: true,
      ...state,
      message: 'Kutuv zalidan chiqdingiz.'
    });
  } catch (err) {
    console.error('Kutuv zalidan chiqishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

module.exports = router;
module.exports.buildWaitingRoomState = buildWaitingRoomState;
