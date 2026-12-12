/**
 * Telegram Media Streaming Proxy (/api/media/:fileId)
 * Serves photos and HTML5 videos (with full HTTP Range / 206 Partial Content seeking)
 * directly from Telegram Cloud without exposing BOT_TOKEN to clients.
 */
const express = require('express');
const https = require('https');
const router = express.Router();
const config = require('../config');
const {
  FILE_ID_RE,
  resolveTelegramFilePath,
  guessContentType
} = require('../services/telegramMedia');

router.get('/:fileId', async (req, res) => {
  try {
    const fileId = String(req.params.fileId || '').trim();
    if (!FILE_ID_RE.test(fileId)) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri media ID.' });
    }

    const token = config.botToken;
    if (!token) {
      return res.status(503).json({ success: false, message: 'Media servisi ulanmagan.' });
    }

    const filePath = await resolveTelegramFilePath(fileId);
    if (!filePath) {
      return res.status(404).json({ success: false, message: 'Media fayl topilmadi.' });
    }

    const telegramUrl = `https://api.telegram.org/file/bot${token}/${filePath}`;
    const headers = {};
    if (req.headers.range) {
      headers.Range = req.headers.range;
    }

    const upstreamReq = https.get(telegramUrl, { headers }, (upstreamRes) => {
      if (upstreamRes.statusCode >= 400) {
        upstreamRes.resume();
        if (!res.headersSent) {
          return res.status(upstreamRes.statusCode === 404 ? 404 : 502).json({
            success: false,
            message: 'Media faylni yuklab bo‘lmadi.'
          });
        }
        return;
      }

      const contentType = guessContentType(filePath, upstreamRes.headers['content-type']);
      res.status(upstreamRes.statusCode || 200);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', upstreamRes.headers['accept-ranges'] || 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      if (upstreamRes.headers['content-length']) {
        res.setHeader('Content-Length', upstreamRes.headers['content-length']);
      }
      if (upstreamRes.headers['content-range']) {
        res.setHeader('Content-Range', upstreamRes.headers['content-range']);
      }

      upstreamRes.pipe(res);
    });

    upstreamReq.on('error', (err) => {
      console.error('[MediaProxy] Stream error:', err.message);
      if (!res.headersSent) {
        res.status(502).json({ success: false, message: 'Media ulanish xatoligi.' });
      }
    });

    req.on('close', () => {
      upstreamReq.destroy();
    });
  } catch (err) {
    console.error('[MediaProxy] Error:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'Media xatoligi.' });
    }
  }
});

module.exports = router;
