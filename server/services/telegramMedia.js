/**
 * Telegram Group / Channel Media Archive Service
 *
 * Stores Puskas goal videos (max 20s / 20MB) and match/payment screenshots directly
 * inside the Admin's private Telegram Group/Channel instead of Render's ephemeral disk.
 *
 * Setup:
 * - Add the bot as Admin in your Telegram Group or Private Channel, then send `/setmedia`
 *   (or set MEDIA_ARCHIVE_CHAT_ID in .env / Render env vars).
 * - Uploaded media is stored on Telegram's cloud forever (0 MB disk used on Render),
 *   saved in DB as `/api/media/<file_id>`, and streamed cleanly with HTTP Range support.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const db = require('../db');
const config = require('../config');
const { getBotInstance } = require('./botNotifier');
const { scheduleNeonSync } = require('./neonSync');

const FILE_ID_RE = /^[A-Za-z0-9_-]{15,200}$/;
const FILE_PATH_CACHE = new Map(); // fileId -> { filePath, expiresAt }
const FILE_PATH_TTL_MS = 30 * 60 * 1000; // 30 minutes (Telegram links stay valid >= 1h)

function getArchiveChatId() {
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'media_archive_chat_id'").get();
    if (row && row.value && String(row.value).trim()) {
      return String(row.value).trim();
    }
  } catch (e) {}
  const envVal = (process.env.MEDIA_ARCHIVE_CHAT_ID || '').trim();
  return envVal || null;
}

function setArchiveChatId(chatId, chatTitle = '') {
  const cleanId = String(chatId || '').trim();
  if (!cleanId) return false;
  db.prepare(`
    INSERT INTO system_settings (key, value) VALUES ('media_archive_chat_id', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(cleanId);
  if (chatTitle) {
    db.prepare(`
      INSERT INTO system_settings (key, value) VALUES ('media_archive_chat_title', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(String(chatTitle).slice(0, 120));
  }
  scheduleNeonSync('set_media_archive_chat');
  return true;
}

function getArchiveInfo() {
  const chatId = getArchiveChatId();
  let title = '';
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'media_archive_chat_title'").get();
    if (row?.value) title = String(row.value);
  } catch (e) {}
  return {
    configured: Boolean(chatId),
    chatId: chatId || null,
    chatTitle: title || null
  };
}

function unlinkSafely(p) {
  try {
    if (p && fs.existsSync(p)) fs.unlinkSync(p);
  } catch (e) {}
}

/**
 * Upload a local file (video or photo) to the configured Telegram Group/Channel archive.
 * On success, deletes the temporary local file (0 MB disk used) and returns `/api/media/<file_id>`.
 * On fallback (no archive chat configured or upload error), keeps `fallbackUrl` intact.
 */
async function archiveMediaToTelegram(localPath, { type = 'photo', caption = '', fallbackUrl = '' } = {}) {
  const chatId = getArchiveChatId();
  const bot = getBotInstance();

  if (!chatId || !bot || !localPath || !fs.existsSync(localPath)) {
    return {
      url: fallbackUrl,
      storedInTelegram: false,
      fileId: null
    };
  }

  try {
    let fileId = null;
    if (type === 'video') {
      const msg = await bot.telegram.sendVideo(
        chatId,
        { source: localPath, filename: path.basename(localPath) },
        {
          caption: caption ? String(caption).slice(0, 950) : undefined,
          parse_mode: caption ? 'HTML' : undefined,
          supports_streaming: true
        }
      );
      fileId = msg?.video?.file_id || msg?.document?.file_id || null;
    } else {
      const msg = await bot.telegram.sendPhoto(
        chatId,
        { source: localPath, filename: path.basename(localPath) },
        {
          caption: caption ? String(caption).slice(0, 950) : undefined,
          parse_mode: caption ? 'HTML' : undefined
        }
      );
      const photos = Array.isArray(msg?.photo) ? msg.photo : [];
      fileId = photos.length > 0 ? photos[photos.length - 1].file_id : (msg?.document?.file_id || null);
    }

    if (fileId && FILE_ID_RE.test(fileId)) {
      unlinkSafely(localPath);
      return {
        url: `/api/media/${fileId}`,
        storedInTelegram: true,
        fileId
      };
    }
  } catch (err) {
    console.warn(`[TelegramMedia] Archive upload failed (using local fallback): ${err.message}`);
  }

  return {
    url: fallbackUrl,
    storedInTelegram: false,
    fileId: null
  };
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

/**
 * Resolve Telegram `file_path` for a `file_id` (cached for 30 minutes).
 */
async function resolveTelegramFilePath(fileId) {
  if (!FILE_ID_RE.test(String(fileId || ''))) return null;

  const cached = FILE_PATH_CACHE.get(fileId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.filePath;
  }

  const token = config.botToken;
  if (!token) return null;

  const data = await fetchJson(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
  if (!data || !data.ok || !data.result?.file_path) {
    return null;
  }

  const filePath = data.result.file_path;
  FILE_PATH_CACHE.set(fileId, {
    filePath,
    expiresAt: Date.now() + FILE_PATH_TTL_MS
  });

  // Prevent unbounded cache growth
  if (FILE_PATH_CACHE.size > 500) {
    const firstKey = FILE_PATH_CACHE.keys().next().value;
    if (firstKey) FILE_PATH_CACHE.delete(firstKey);
  }

  return filePath;
}

function guessContentType(filePath, upstreamContentType) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const map = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp'
  };
  if (map[ext]) return map[ext];
  if (upstreamContentType && upstreamContentType !== 'application/octet-stream') {
    return upstreamContentType;
  }
  return 'application/octet-stream';
}

module.exports = {
  FILE_ID_RE,
  getArchiveChatId,
  setArchiveChatId,
  getArchiveInfo,
  archiveMediaToTelegram,
  resolveTelegramFilePath,
  guessContentType
};
