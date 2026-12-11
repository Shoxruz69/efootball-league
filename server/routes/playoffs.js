const express = require('express');
const router = express.Router();
const { getPlayoffBracket, normalizePlayoffType } = require('../services/playoffService');

/**
 * GET /api/playoffs/:type
 * Public endpoint returning UEFA symmetric Road-to-Final bracket ('UCL' | 'CHALLENGE').
 * Returns R16, QF, SF, FINAL, champion with club_id, club_name, club_logo, username & telegram_link.
 * NEVER exposes raw telegram_id.
 */
router.get('/:type', (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      return res.status(400).json({
        success: false,
        message: "Pley-off turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak."
      });
    }
    const data = getPlayoffBracket(type);
    res.json(data);
  } catch (err) {
    console.error('Pley-off setkasini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Pley-off setkasini yuklashda xatolik.' });
  }
});

module.exports = router;
