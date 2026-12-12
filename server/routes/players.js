const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const { pingOpponent } = require('../services/pingService');

/**
 * POST /api/players/:id/ping
 * Sends a Telegram bot notification inviting a player (especially without @username) to play.
 * Rate-limited to 1 ping per 5 minutes per sender -> target.
 */
router.post('/:id/ping', requireAuth, async (req, res) => {
  try {
    const result = await pingOpponent({
      req,
      targetParticipantId: req.params.id,
      matchId: req.body?.match_id || null
    });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('Player ping xatoligi:', err);
    return res.status(500).json({ success: false, message: 'Chaqiruv yuborishda xatolik yuz berdi.' });
  }
});

module.exports = router;
