const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const { checkUserSubscription } = require('../services/subscriptionService');

/**
 * GET /api/subscription/status?refresh=1
 * Verifies official Telegram Channel & Group membership via Bot API getChatMember.
 * Admins automatically bypass.
 */
router.get('/status', requireAuth, async (req, res) => {
  try {
    const telegramId = String(req.telegramUser?.id || '');
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const result = await checkUserSubscription(telegramId, {
      isAdmin: Boolean(req.isAdmin),
      forceRefresh
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Obuna holatini tekshirishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Obuna tekshiruvida xatolik yuz berdi.' });
  }
});

module.exports = router;
