/**
 * CORS-safe Club Logo Proxy for HTML5 Canvas Poster Generation
 * GET /api/logo-proxy?url=...
 *
 * Security:
 * - Supports local club assets (/assets/clubs/<id>.png) directly from disk (fast & safe).
 * - For external HTTPS URLs, strictly enforces an explicit allowlist of trusted club logo hosts
 *   (no SSRF, no localhost/private IPs, no redirects to untrusted hosts, image/* only, <= 2 MB).
 */
const express = require('express');
const path = require('path');
const fs = require('fs');

const router = express.Router();

const ALLOWED_HOSTS = new Set([
  'a.espncdn.com',
  'espncdn.com',
  'ssl.gstatic.com',
  'upload.wikimedia.org',
  'crests.football-data.org'
]);

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB
const LOCAL_CLUBS_DIR = path.resolve(__dirname, '..', '..', 'public', 'assets', 'clubs');

router.get('/', async (req, res) => {
  try {
    const rawUrl = String(req.query.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ success: false, message: 'Logo URL kiritilmadi.' });
    }

    // 1. Fast & safe local club PNG/SVG/JPG/WEBP asset (/assets/clubs/<id>.png)
    if (rawUrl.startsWith('/assets/clubs/')) {
      const cleanRel = rawUrl.split('?')[0];
      if (!/^\/assets\/clubs\/[a-z0-9_-]+\.(png|jpg|jpeg|webp|svg)$/i.test(cleanRel)) {
        return res.status(400).json({ success: false, message: 'Noto‘g‘ri lokal logo yo‘li.' });
      }
      const fileName = path.basename(cleanRel);
      const absPath = path.join(LOCAL_CLUBS_DIR, fileName);
      if (!absPath.startsWith(LOCAL_CLUBS_DIR) || !fs.existsSync(absPath)) {
        return res.status(404).json({ success: false, message: 'Logo fayli topilmadi.' });
      }
      const buf = fs.readFileSync(absPath);
      let mime = 'image/png';
      if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        mime = 'image/jpeg';
      } else if (buf.length >= 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') {
        mime = 'image/webp';
      } else if (path.extname(fileName).toLowerCase() === '.svg') {
        mime = 'image/svg+xml';
      }
      res.setHeader('Content-Type', mime);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buf);
    }

    // 2. Strict allowlisted external HTTPS image URL
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch (e) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri URL formati.' });
    }

    if (parsed.protocol !== 'https:') {
      return res.status(403).json({ success: false, message: 'Faqat HTTPS logo manzillari ruxsat etilgan.' });
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_HOSTS.has(host)) {
      return res.status(403).json({ success: false, message: 'Ushbu domen logo proxy uchun ruxsat etilmagan.' });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let upstream;
    try {
      upstream = await fetch(parsed.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'eFootball-Superliga-Poster/1.0' }
      });
    } finally {
      clearTimeout(timer);
    }

    if (!upstream || !upstream.ok) {
      return res.status(502).json({ success: false, message: 'Logo rasmini yuklab bo‘lmadi.' });
    }

    const contentType = String(upstream.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      return res.status(400).json({ success: false, message: 'Rasm fayli emas.' });
    }

    const arrayBuf = await upstream.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    if (buf.length === 0 || buf.length > MAX_BYTES) {
      return res.status(413).json({ success: false, message: 'Logo hajmi ruxsat etilgan chegaradan katta.' });
    }

    res.setHeader('Content-Type', contentType.split(';')[0]);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(buf);
  } catch (err) {
    console.warn('Logo proxy warning:', err.message);
    res.status(502).json({ success: false, message: 'Logo proxy xatoligi.' });
  }
});

module.exports = router;
