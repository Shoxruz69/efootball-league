const express = require('express');
const compression = require('compression');
const http = require('http');
const path = require('path');
const cors = require('cors');
const fs = require('fs');
const config = require('./config');
const db = require('./db');
const { authMiddleware } = require('./middleware/auth');
const { initWebSocket } = require('./services/websocket');
const { initBot, getBot } = require('./bot');
const { startPublicTunnel } = require('./services/tunnelService');
const { startKeepAlive, getKeepAliveStatus, pingTarget } = require('./services/keepAlive');
const { startReminderScheduler } = require('./services/reminderService');
const { startHealthMonitorScheduler } = require('./services/healthMonitorService');
const { startAiLearningScheduler } = require('./services/aiLearningService');
const { startPremiereWatcher } = require('./services/premiereService');
const { backfillSeasonPasses } = require('./services/seasonPassService');
const { initNeonSync, scheduleNeonSync, closeNeonPool, getNeonStatus } = require('./services/neonSync');
const { getArchiveInfo } = require('./services/telegramMedia');

// Create logs directory if it doesn't exist
const logsDir = path.join(__dirname, '..', 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

// 24/7 Crash-Proof Watchdog Handlers
process.on('uncaughtException', (err) => {
  const timestamp = new Date().toISOString();
  const logMessage = `[${timestamp}] [UNCAUGHT_EXCEPTION] ${err.stack || err.message}\n`;
  console.error('⚠️ [24/7 Watchdog] Uncaught Exception:', err.message);
  try {
    fs.appendFileSync(path.join(logsDir, 'error.log'), logMessage);
  } catch (e) {}
  try {
    if (typeof db.logSystemError === 'function') {
      db.logSystemError('backend', 'process:uncaughtException', err.message, err.stack || '');
    }
  } catch (e) {}
});

process.on('unhandledRejection', (reason, promise) => {
  const timestamp = new Date().toISOString();
  const logMessage = `[${timestamp}] [UNHANDLED_REJECTION] ${reason instanceof Error ? reason.stack : reason}\n`;
  console.error('⚠️ [24/7 Watchdog] Unhandled Rejection:', reason);
  try {
    fs.appendFileSync(path.join(logsDir, 'error.log'), logMessage);
  } catch (e) {}
  try {
    if (typeof db.logSystemError === 'function') {
      const msg = reason instanceof Error ? reason.message : String(reason);
      const stack = reason instanceof Error ? (reason.stack || '') : '';
      db.logSystemError('backend', 'process:unhandledRejection', msg, stack);
    }
  } catch (e) {}
});

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);

// Initialize WebSockets for real-time live match score updates
initWebSocket(server);

// Ensure uploads folder exists
const uploadsPath = config.uploadDir;
if (!fs.existsSync(uploadsPath)) {
  fs.mkdirSync(uploadsPath, { recursive: true });
}

// Build strict CORS allowlist (own domain + configured origins + localhost)
const allowedOrigins = new Set();
const addOriginSafely = (rawUrl) => {
  if (!rawUrl || typeof rawUrl !== 'string') return;
  try {
    allowedOrigins.add(new URL(rawUrl.trim()).origin);
  } catch (e) {}
};
addOriginSafely(config.miniAppUrl);
addOriginSafely(process.env.RENDER_EXTERNAL_URL);
if (process.env.ALLOWED_ORIGINS) {
  process.env.ALLOWED_ORIGINS.split(',').forEach(addOriginSafely);
}

const localhostOriginRe = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

const corsOptionsDelegate = (req, callback) => {
  const origin = req.headers.origin;
  if (!origin) {
    return callback(null, { origin: false });
  }

  const host = req.headers.host;
  const isSameHost = Boolean(
    host && (origin === `https://${host}` || origin === `http://${host}`)
  );
  const isAllowed =
    allowedOrigins.has(origin) ||
    localhostOriginRe.test(origin) ||
    isSameHost;

  callback(null, {
    origin: isAllowed,
    credentials: true
  });
};

// Middleware (gzip compression >= 1KB, strict CORS, tight 1mb JSON limit for normal routes)
app.use(compression({ threshold: 1024 }));
app.use(cors(corsOptionsDelegate));
const defaultJsonParser = express.json({ limit: '1mb' });
app.use((req, res, next) => {
  if (
    req.path === '/api/admin/restore-upload' ||
    req.path === '/api/admin/import-backup' ||
    req.path === '/api/admin/send-poster' ||
    req.path === '/api/admin/poster/send-to-me'
  ) {
    return next();
  }
  return defaultJsonParser(req, res, next);
});
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Strong 7-day browser cache for static club logos & image assets (0ms repeat load)
app.use('/assets', express.static(path.join(__dirname, '..', 'public', 'assets'), {
  maxAge: '7d',
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (/\.(png|jpg|jpeg|webp|svg|gif|ico|woff2?)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
    }
  }
}));

// Serve static frontend Mini App (no-cache for HTML/CSS/JS so Telegram WebView updates immediately)
app.use(express.static(path.join(__dirname, '..', 'public'), {
  maxAge: 0,
  etag: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.css') || filePath.endsWith('.js')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (/\.(png|jpg|jpeg|webp|svg|gif|ico)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
    }
  }
}));

// Serve i18n JSON locale dictionaries (/locales/uz.json, /locales/pt.json)
app.use('/locales', express.static(path.join(__dirname, '..', 'locales'), {
  maxAge: 0,
  etag: true,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
}));

// Serve uploaded screenshots
app.use('/uploads', express.static(uploadsPath, {
  maxAge: '7d'
}));

// Fallback: Also serve from server/uploads legacy folder if files exist
const legacyUploadsPath = path.resolve(__dirname, 'uploads');
if (fs.existsSync(legacyUploadsPath)) {
  app.use('/uploads', express.static(legacyUploadsPath, {
    maxAge: '7d'
  }));
}

// Telegram Group/Channel Media Streaming Proxy (public media URLs for <img> & <video> with Range support)
app.use('/api/media', require('./routes/media'));

// CORS-safe Club Logo Proxy for HTML5 Canvas Poster Generator (allowlisted domains + local club PNGs)
app.use('/api/logo-proxy', require('./routes/logoProxy'));

// Auth Middleware for all API routes
app.use('/api', authMiddleware);

// Automatic Neon Lakebase Postgres write-through sync after every successful mutating API request
app.use('/api', (req, res, next) => {
  if (
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
    !req.path.startsWith('/keep-alive') &&
    req.path !== '/admin/send-poster' &&
    req.path !== '/admin/poster/send-to-me' &&
    req.path !== '/matches/ping-opponent' &&
    !/^\/players\/\d+\/ping$/.test(req.path)
  ) {
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 400) {
        scheduleNeonSync(`${req.method} ${req.path}`);
      }
    });
  }
  next();
});

// API Routes
app.use('/api/league', require('./routes/league'));
app.use('/api/leagues', require('./routes/leagues'));
app.use('/api/participants', require('./routes/participants'));
app.use('/api/players', require('./routes/players'));
app.use('/api/matches', require('./routes/matches'));
app.use('/api/results', require('./routes/results'));
app.use('/api/live', require('./routes/live'));
app.use('/api/taxmin', require('./routes/taxmin'));
app.use('/api/stats', require('./routes/stats'));
app.use('/api/hall-of-champions', require('./routes/hallOfChampions'));
app.use('/api/celebrations', require('./routes/celebrations'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/cups', require('./routes/cups'));
app.use('/api/playoffs', require('./routes/playoffs'));
app.use('/api/brackets', require('./routes/brackets'));
app.use('/api/vip', require('./routes/vip'));
app.use('/api/puskas', require('./routes/puskas'));
app.use('/api/subscription', require('./routes/subscription'));
app.use('/api/waitlist', require('./routes/waitlist'));
app.use('/api/premiere', require('./routes/premiere'));
app.use('/api/user', require('./routes/user'));
app.use('/api/admin', require('./routes/admin'));

// Client-side JS error telemetry (rate-limited: max 10 reports/min per caller)
const clientErrorBuckets = new Map();
app.post('/api/client-error', (req, res) => {
  try {
    const key = String(req.telegramUser?.id || req.ip || 'anon');
    const now = Date.now();
    const recent = (clientErrorBuckets.get(key) || []).filter(ts => now - ts < 60000);
    if (recent.length >= 10) {
      return res.status(429).json({ success: false, message: 'Rate limit exceeded' });
    }
    recent.push(now);
    clientErrorBuckets.set(key, recent);
    if (clientErrorBuckets.size > 500) {
      clientErrorBuckets.clear();
    }

    const message = String(req.body?.message || '').trim().slice(0, 600);
    const routeOrView = String(req.body?.route_or_view || 'frontend').trim().slice(0, 180);
    const stackPreview = String(req.body?.stack_preview || '').trim().slice(0, 1200);
    if (!message) {
      return res.status(400).json({ success: false, message: 'Missing error message' });
    }

    if (typeof db.logSystemError === 'function') {
      db.logSystemError('frontend', routeOrView, message, stackPreview);
    }
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ success: false });
  }
});

// Route Aliases
app.get('/api/standings', (req, res, next) => {
  req.url = '/table/standings';
  return require('./routes/matches')(req, res, next);
});
app.get('/api/leagues/active', (req, res, next) => {
  req.url = '/current';
  return require('./routes/league')(req, res, next);
});

// Helper: format uptime
function formatUptime(seconds) {
  const d = Math.floor(seconds / (3600 * 24));
  const h = Math.floor((seconds % (3600 * 24)) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const parts = [];
  if (d > 0) parts.push(`${d} kun`);
  if (h > 0) parts.push(`${h} soat`);
  if (m > 0) parts.push(`${m} daqiqa`);
  parts.push(`${s} soniya`);
  return parts.join(', ');
}

// Production Health Check & Uptime Monitoring
app.get('/api/health', (req, res) => {
  try {
    // Test SQLite database connection
    const dbCheck = db.prepare('SELECT 1 as test').get();
    const isDbConnected = dbCheck && dbCheck.test === 1;

    // Participant and match counts
    const counts = db.prepare(`
      SELECT 
        (SELECT COUNT(*) FROM participants WHERE status = 'active') as active_participants,
        (SELECT COUNT(*) FROM matches) as total_matches,
        (SELECT COUNT(*) FROM matches WHERE status = 'finished') as finished_matches
    `).get();

    const mem = process.memoryUsage();
    const bot = getBot();
    const { getTunnelStatus } = require('./services/tunnelService');

    res.json({
      status: 'ok',
      uptime_seconds: Math.round(process.uptime()),
      uptime_human: formatUptime(process.uptime()),
      timestamp: new Date().toISOString(),
      node_version: process.version,
      memory: {
        rss_mb: Math.round(mem.rss / (1024 * 1024)),
        heap_used_mb: Math.round(mem.heapUsed / (1024 * 1024)),
        heap_total_mb: Math.round(mem.heapTotal / (1024 * 1024))
      },
      database: {
        status: isDbConnected ? 'connected' : 'error',
        type: getNeonStatus().enabled ? 'Neon Lakebase Postgres (SQLite read-cache)' : 'SQLite (WAL mode)',
        neon: getNeonStatus(),
        active_participants: counts?.active_participants || 0,
        total_matches: counts?.total_matches || 0,
        finished_matches: counts?.finished_matches || 0
      },
      mediaArchive: {
        provider: getArchiveInfo().configured ? 'telegram-group' : 'local-uploads',
        configured: getArchiveInfo().configured,
        chatTitle: getArchiveInfo().chatTitle
      },
      telegramBot: {
        enabled: Boolean(config.botToken),
        connected: Boolean(bot && bot.botInfo),
        username: bot?.botInfo?.username || null
      },
      miniApp: {
        url: config.miniAppUrl,
        isHttps: config.miniAppUrl.startsWith('https://')
      },
      keepAlive: getKeepAliveStatus(),
      tunnel: getTunnelStatus()
    });
  } catch (err) {
    res.status(500).json({
      status: 'error',
      message: err.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Direct root health & keep-alive endpoints (Fast, lightweight JSON for Uptime monitors & Render)
app.get(['/health', '/ping'], (req, res) => {
  const { getTunnelStatus } = require('./services/tunnelService');
  res.status(200).json({
    status: 'ok',
    pong: true,
    message: 'Render 24/7 Keep-Alive Active',
    uptime_seconds: Math.round(process.uptime()),
    uptime_human: formatUptime(process.uptime()),
    timestamp: new Date().toISOString(),
    keepAlive: getKeepAliveStatus(),
    tunnel: getTunnelStatus()
  });
});

// Dedicated Keep-Alive info endpoint
app.get('/api/keep-alive', (req, res) => {
  res.json({
    success: true,
    keepAlive: getKeepAliveStatus()
  });
});

// Trigger a manual keep-alive ping on demand
app.post('/api/keep-alive/ping', async (req, res) => {
  const status = getKeepAliveStatus();
  const target = req.body?.url || status.pingUrl;
  const result = await pingTarget(target);
  res.json({
    success: result.success,
    result,
    keepAlive: getKeepAliveStatus()
  });
});

// Dedicated Web Admin Panel page
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'admin.html'));
});

// 404 for missing static uploads or API routes (prevents returning HTML for missing images)
app.use(['/uploads', '/api'], (req, res) => {
  res.status(404).json({ success: false, error: 'Fayl yoki endpoint topilmadi' });
});

// Fallback route for SPA
app.use((req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Global Express Error Handler -> logs uncaught route errors into system_error_logs
app.use((err, req, res, next) => {
  const routeLabel = `${req.method || 'GET'} ${req.originalUrl || req.path || '/'}`;
  console.error(`⚠️ [Express Error] ${routeLabel}:`, err?.message || err);
  try {
    if (typeof db.logSystemError === 'function') {
      db.logSystemError('backend', routeLabel, err?.message || String(err), err?.stack || '');
      scheduleNeonSync('backend_error_log');
    }
  } catch (e) {}
  if (res.headersSent) return next(err);
  const status = err?.status || err?.statusCode || 500;
  return res.status(status).json({
    success: false,
    error: status >= 500 ? 'Ichki server xatoligi yuz berdi.' : (err?.message || 'Xatolik')
  });
});

// Start server (hydrates from Neon Lakebase Postgres FIRST before accepting traffic!)
async function startServer() {
  await initNeonSync(db);

  // 1-time safe startup recovery: restore archived players on completed current-season leagues (e.g. B Liga 10/10)
  try {
    const restoreRes = db.restoreCompletedLeagueParticipants();
    if (restoreRes.changed) {
      console.log(`✅ [StartupRestore] Yakunlangan ligalar tiklandi: ${restoreRes.restoredLeagues.join(', ') || 'bo‘sh dublikat tozalandi'}`);
      scheduleNeonSync('restore_completed_participants');
    }
  } catch (e) {
    console.warn('⚠️ [StartupRestore] ogohlantirish:', e.message);
  }

  // 1-time safe startup backfill: 2-mavsum season_passes (approved payments + @Asadbee3333)
  try {
    const passRes = backfillSeasonPasses();
    if (passRes.changed) {
      console.log(`🎟️ [SeasonPass] Backfill bajarildi: +${passRes.insertedCount} yangi, ${passRes.updatedCount} yangilandi`);
    }
  } catch (e) {
    console.warn('⚠️ [SeasonPass] backfill ogohlantirish:', e.message);
  }

  server.listen(config.port, '0.0.0.0', () => {
    const neonInfo = getNeonStatus();
    console.log(`\n======================================================`);
    console.log(`⚽ eFootball League & Telegram Mini App Production Server`);
    console.log(`🚀 Port:         ${config.port}`);
    console.log(`🗄️  Database:     ${neonInfo.enabled ? (neonInfo.connected ? 'Neon Lakebase Postgres (Connected)' : 'Neon (Fallback SQLite)') : 'Local SQLite (WAL)'}`);
    console.log(`🌐 Local Web:    http://localhost:${config.port}`);
    console.log(`📱 Mini App URL: ${config.miniAppUrl}`);
    console.log(`======================================================\n`);

    // Start 24/7 Keep-Alive watchdog, private DM deadline reminder scheduler, 2x daily AI Health Monitor, and 22:00 AI Daily Learning
    startKeepAlive();
    startReminderScheduler();
    startHealthMonitorScheduler();
    startAiLearningScheduler();
    startPremiereWatcher(getBot);

    // Start Telegram Bot
    const bot = initBot();

    // If a production HTTPS URL is configured, use it directly; otherwise launch zero-warning SSH HTTPS tunnel
    if (config.miniAppUrl && config.miniAppUrl.startsWith('https://')) {
      if (bot) {
        bot.telegram.setChatMenuButton({
          menu_button: {
            type: 'web_app',
            text: '🏆 Turnirni ochish',
            web_app: { url: config.miniAppUrl }
          }
        }).then(() => {
          console.log(`✅ Telegram Bot chat menu buttoniga rasmiy HTTPS Mini App ulandi:`);
          console.log(`👉 ${config.miniAppUrl}`);
        }).catch((err) => {
          console.warn('Telegram chat menu button o\'rnatishda xatolik:', err.message);
        });
      }
    } else {
      // Start automated zero-warning HTTPS tunnel
      startPublicTunnel(config.port, bot);
    }
  });
}

// Graceful shutdown: flush any pending writes to Neon Lakebase Postgres
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[Shutdown] ${signal} received — flushing database to Neon...`);
  try {
    await closeNeonPool();
  } catch (e) {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});

module.exports = { app, server };
