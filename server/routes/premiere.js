const express = require('express');
const router = express.Router();
const { getPremiereState } = require('../services/premiereService');

/**
 * GET /api/premiere/status
 * Public-safe + auth-aware Season Launch Premiere status computed strictly from SERVER time.
 */
router.get('/status', (req, res) => {
  try {
    const telegramId = req.telegramUser?.id ? String(req.telegramUser.id) : null;
    const state = getPremiereState(telegramId, { isAdmin: Boolean(req.isAdmin) });
    res.json({
      success: true,
      enabled: state.enabled,
      title: state.title,
      openAt: state.openAt,
      phase: state.phase,
      canRegister: state.canRegister,
      isVip: state.isVip,
      isReigningChampion: state.isReigningChampion,
      isFreeChampion: state.isFreeChampion,
      serverNowMs: state.serverNowMs,
      vipOpenMs: state.vipOpenMs,
      publicOpenMs: state.publicOpenMs
    });
  } catch (err) {
    console.error('Premyera holatini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

module.exports = router;
