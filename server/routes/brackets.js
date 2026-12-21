const express = require('express');
const router = express.Router();
const { broadcast } = require('../services/websocket');
const {
  getPlayoffBracket,
  generatePlayoffBracket,
  advancePlayoffMatch,
  resetPlayoffBracket,
  normalizePlayoffType
} = require('../services/playoffService');
const {
  notifyPlayoffBracketDraw,
  deletePlayoffDrawMessages,
  notifyPlayoffDrawCancelled
} = require('../services/notificationsService');

/**
 * GET /api/brackets/:type ('UCL' | 'CHALLENGE')
 * Alias/standard endpoint for full-screen UEFA Road-to-Final bracket.
 */
router.get('/:type', (req, res) => {
  try {
    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      return res.status(400).json({ success: false, message: "Bracket turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak." });
    }
    res.json(getPlayoffBracket(type));
  } catch (err) {
    console.error('Bracket olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Setkani yuklashda xatolik.' });
  }
});

/**
 * PATCH /api/brackets/:type ('UCL' | 'CHALLENGE')
 * Admin-only: Advance a match winner (or regenerate with action: 'generate') and persist immediately.
 */
router.patch('/:type', async (req, res) => {
  try {
    if (!req.isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Ruxsat berilmagan. Ushbu amal faqat tasdiqlangan liga adminlari uchun.'
      });
    }

    const type = normalizePlayoffType(req.params.type);
    if (!type) {
      return res.status(400).json({ success: false, message: "Bracket turi faqat 'UCL' yoki 'CHALLENGE' bo‘lishi kerak." });
    }

    if (req.body?.action === 'reset') {
      const delRes = await deletePlayoffDrawMessages(type);
      const resetRes = resetPlayoffBracket(type);
      let cancelRes = null;
      if (req.body?.sendCancelNotice === true) {
        cancelRes = await notifyPlayoffDrawCancelled(type);
      }
      broadcast({ type: 'playoffs_updated', playoffType: type });
      return res.json({
        success: true,
        type,
        deletedMessages: delRes.deletedCount,
        totalTrackedMessages: delRes.total,
        cancelNoticeSent: Boolean(req.body?.sendCancelNotice),
        cancelNoticeCount: cancelRes?.sent || 0,
        bracket: resetRes.bracket,
        message: `${resetRes.bracket.title} qur'asi tozalandi (${delRes.deletedCount} ta SMS o'chirildi).`
      });
    }

    if (req.body?.action === 'generate') {
      const randomize = Boolean(req.body?.randomize);
      const { bracket, teamsCount } = generatePlayoffBracket(type, { randomize });
      broadcast({ type: 'playoffs_updated', playoffType: bracket.type });
      notifyPlayoffBracketDraw(bracket).catch(e => console.error('Playoff bracket draw notif error:', e.message));
      return res.json({
        success: true,
        teamsCount,
        bracket,
        message: `${bracket.title} pley-off setkasi (${teamsCount} ta jamoa) UEFA qoidasi bo‘yicha tuzildi.`
      });
    }

    const { bracket, winner, nextStage } = advancePlayoffMatch(type, req.body || {});
    broadcast({ type: 'playoffs_updated', playoffType: bracket.type });
    res.json({
      success: true,
      bracket,
      winner,
      nextStage,
      message: nextStage === 'CHAMPION'
        ? `${winner.club_name} (${winner.player_name}) — ${bracket.title} CHEMPIONI!`
        : `${winner.club_name} keyingi bosqichga o‘tkazildi.`
    });
  } catch (err) {
    const status = err.statusCode || 500;
    console.error('Bracket yangilashda xatolik:', err);
    res.status(status).json({ success: false, message: err.message || 'Setkani yangilashda xatolik.' });
  }
});

module.exports = router;
