const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { scheduleNeonSync } = require('../services/neonSync');

/**
 * GET /api/celebrations/pending
 * Returns unseen (seen_at IS NULL) championship ceremonies for the authenticated user (newest first).
 */
router.get('/pending', requireAuth, (req, res) => {
  try {
    const tgId = String(req.telegramUser?.id || '').trim();
    if (!tgId) {
      return res.json({ success: true, celebrations: [] });
    }
    const celebrations = db.getPendingCelebrations(tgId);
    res.json({ success: true, celebrations });
  } catch (err) {
    console.error('[Celebrations] GET /pending error:', err.message);
    res.status(500).json({ success: false, message: 'Taqdirlash ma’lumotlarini yuklashda xatolik.' });
  }
});

/**
 * POST /api/celebrations/:id/ack
 * Marks a pending celebration as seen (seen_at = CURRENT_TIMESTAMP) strictly for its owner.
 */
router.post('/:id/ack', requireAuth, (req, res) => {
  try {
    const tgId = String(req.telegramUser?.id || '').trim();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri taqdirlash ID.' });
    }
    const result = db.ackPendingCelebration(id, tgId);
    if (result.updated) {
      scheduleNeonSync('celebration_ack');
    }
    res.json({ success: true, updated: Boolean(result.updated) });
  } catch (err) {
    console.error('[Celebrations] POST /:id/ack error:', err.message);
    res.status(500).json({ success: false, message: 'Taqdirlashni tasdiqlashda xatolik.' });
  }
});

module.exports = router;
