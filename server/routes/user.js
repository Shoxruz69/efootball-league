const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { normalizeLang } = require('../services/i18n');

/**
 * GET /api/user/language
 */
router.get('/language', requireAuth, (req, res) => {
  const telegramId = String(req.telegramUser?.id || '').trim();
  const language = db.getUserLanguage(telegramId);
  res.json({ success: true, language });
});

/**
 * PUT /api/user/language
 * Saves user's preferred language ('uz' | 'pt') to bot_users + participants.
 */
router.put('/language', requireAuth, (req, res) => {
  try {
    const telegramId = String(req.telegramUser?.id || '').trim();
    const raw = req.body?.language;
    const language = normalizeLang(raw);
    if (telegramId && /^\d+$/.test(telegramId)) {
      db.setUserLanguage(telegramId, language);
    }
    res.json({
      success: true,
      language,
      message: language === 'pt'
        ? 'Idioma salvo: Português (BR)'
        : (language === 'en' ? 'Language saved: English' : "Til saqlandi: O'zbekcha")
    });
  } catch (err) {
    console.error('Tilni saqlashda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatoligi.' });
  }
});

module.exports = router;
