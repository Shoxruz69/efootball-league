/**
 * Neon Lakebase Postgres Persistent Storage & Write-Through Sync Service
 *
 * Architecture:
 * - On Render Free Tier, local SQLite disk is ephemeral (wiped on redeploy/restart).
 * - When DATABASE_URL is configured (Neon Lakebase Postgres), this module:
 *   1. On startup (BEFORE Express starts listening): creates all 15 relational tables in Neon
 *      and hydrates local SQLite from Neon Postgres (or seeds Neon if brand-new).
 *   2. On every mutating write (HTTP POST/PUT/PATCH/DELETE, Telegram bot actions, reminders):
 *      serializes an atomic Postgres transaction (BEGIN ... COMMIT) syncing all tables to Neon.
 *   3. All GET reads, keep-alive pings, and idle reminder checks hit local SQLite (<1ms)
 *      with ZERO Postgres queries -> Neon automatically scales to zero after 5 min idle,
 *      keeping monthly usage well within Neon's Free Plan (100 CU-hours, 1 GB storage, 5 GB egress).
 *   4. On SIGTERM/SIGINT graceful shutdown: flushes any pending write to Neon before exiting.
 */
const { Pool } = require('pg');

const TABLES_CONFIG = [
  {
    name: 'leagues',
    pk: 'id',
    cols: [
      'id', 'code', 'name', 'season', 'participant_limit', 'unique_clubs', 'rules',
      'status', 'current_round', 'total_rounds', 'registration_open', 'paid_entry_enabled',
      'match_duration', 'round_deadline_at', 'round_locks_json', 'round_completed',
      'entry_fee_uzs', 'entry_fee_kgs', 'uzs_card_number', 'uzs_card_owner',
      'kgs_card_number', 'kgs_card_owner', 'created_at', 'updated_at'
    ]
  },
  {
    name: 'participants',
    pk: 'id',
    cols: [
      'id', 'league_id', 'telegram_id', 'username', 'first_name', 'player_name',
      'club_id', 'club_name', 'club_badge_color', 'avatar_url',
      'vip_type', 'vip_expires_at', 'tech_losses',
      'base_played', 'base_won', 'base_drawn', 'base_lost', 'base_gf', 'base_ga', 'base_points',
      'penalty_points', 'language', 'club_locked', 'vacated_at', 'ucl_direct_qualified',
      'trust_score', 'missed_rounds_streak',
      'status', 'waitlist_order', 'registered_at'
    ]
  },
  {
    name: 'matches',
    pk: 'id',
    cols: [
      'id', 'league_id', 'round', 'home_participant_id', 'away_participant_id',
      'home_score', 'away_score', 'status', 'scheduled_date', 'uploader_participant_id',
      'screenshot_url', 'stats_json', 'ai_summary', 'home_confirmed', 'away_confirmed',
      'home_postpone_req', 'away_postpone_req', 'reminded16_at', 'reminded18_at', 'reminded21_at',
      'proposed_time', 'proposed_by_participant_id', 'agreed_time', 'agreed_at', 'reminded_agreed_at',
      'dispute_reason', 'live_state_json', 'created_at', 'updated_at'
    ]
  },
  {
    name: 'predictions',
    pk: 'id',
    cols: ['id', 'match_id', 'telegram_id', 'predictor_name', 'predicted_home', 'predicted_away', 'points_earned', 'created_at']
  },
  {
    name: 'motw_votes',
    pk: 'id',
    cols: ['id', 'league_id', 'round', 'match_id', 'telegram_id', 'created_at']
  },
  {
    name: 'system_settings',
    pk: 'key',
    cols: ['key', 'value']
  },
  {
    name: 'season_archives',
    pk: 'id',
    cols: ['id', 'league_id', 'league_name', 'season', 'total_rounds', 'winner_name', 'winner_club', 'standings_json', 'matches_json', 'awards_json', 'completed_at']
  },
  {
    name: 'payment_requests',
    pk: 'id',
    cols: ['id', 'league_id', 'telegram_id', 'username', 'nickname', 'club_id', 'request_type', 'currency', 'amount', 'receipt_url', 'status', 'reject_reason', 'created_at', 'reviewed_at']
  },
  {
    name: 'cup_tournaments',
    pk: 'id',
    cols: ['id', 'type', 'name', 'season', 'status', 'created_at']
  },
  {
    name: 'cup_matches',
    pk: 'id',
    cols: ['id', 'cup_id', 'stage', 'group_name', 'match_order', 'home_participant_id', 'away_participant_id', 'home_score', 'away_score', 'status', 'updated_at']
  },
  {
    name: 'postpone_requests',
    pk: 'id',
    cols: ['id', 'league_id', 'match_id', 'participant_id', 'telegram_id', 'reason', 'proposed_time', 'status', 'admin_note', 'created_at', 'reviewed_at']
  },
  {
    name: 'puskas_goals',
    pk: 'id',
    cols: ['id', 'league_id', 'participant_id', 'telegram_id', 'player_name', 'club_id', 'club_name', 'title', 'video_url', 'duration_sec', 'status', 'votes_count', 'ai_rating', 'ai_comment', 'ai_is_valid', 'created_at', 'reviewed_at']
  },
  {
    name: 'puskas_votes',
    pk: 'id',
    cols: ['id', 'goal_id', 'telegram_id', 'created_at']
  },
  {
    name: 'reminder_logs',
    pk: 'id',
    cols: ['id', 'league_id', 'round', 'match_id', 'telegram_id', 'reminder_type', 'sent_at']
  },
  {
    name: 'playoff_brackets',
    pk: 'id',
    cols: ['id', 'type', 'season', 'status', 'bracket_json', 'champion_json', 'created_at', 'updated_at']
  },
  {
    name: 'playoff_sent_messages',
    pk: 'id',
    cols: ['id', 'playoff_type', 'match_key', 'chat_id', 'message_id', 'created_at']
  },
  {
    name: 'screenshot_hashes',
    pk: 'id',
    cols: ['id', 'match_id', 'participant_id', 'sha256', 'created_at']
  },
  {
    name: 'group_moderation_warnings',
    pk: 'telegram_id',
    cols: ['telegram_id', 'username', 'first_name', 'warn_count', 'last_reason', 'updated_at']
  },
  {
    name: 'ai_channel_drafts',
    pk: 'id',
    cols: ['id', 'draft_type', 'league_id', 'round', 'title', 'post_html', 'status', 'created_at', 'published_at']
  },
  {
    name: 'bot_users',
    pk: 'telegram_id',
    cols: ['telegram_id', 'username', 'first_name', 'language', 'is_blocked', 'created_at', 'last_seen_at']
  },
  {
    name: 'waiting_room',
    pk: 'id',
    cols: ['id', 'telegram_id', 'username', 'first_name', 'favorite_club', 'status', 'assigned_league_code', 'assigned_club_id', 'created_at', 'updated_at']
  },
  {
    name: 'reigning_titles',
    pk: 'title_key',
    cols: ['title_key', 'telegram_id', 'participant_id', 'club_name', 'player_name', 'season_label', 'awarded_at']
  },
  {
    name: 'support_usage',
    pk: 'telegram_id',
    cols: ['telegram_id', 'date_key', 'count']
  },
  {
    name: 'support_tickets',
    pk: 'id',
    cols: [
      'id', 'telegram_id', 'username', 'player_name', 'club_name', 'league_code',
      'user_message', 'ai_summary', 'admin_msg_id', 'admin_msg_ids_json',
      'media_file_id', 'media_type', 'detected_lang', 'translated_uz',
      'status', 'created_at'
    ]
  },
  {
    name: 'support_chat_logs',
    pk: 'id',
    cols: ['id', 'telegram_id', 'username', 'player_name', 'role', 'message_type', 'text', 'translated_uz', 'media_file_id', 'created_at']
  },
  {
    name: 'system_error_logs',
    pk: 'id',
    cols: ['id', 'source', 'route_or_view', 'message', 'stack_preview', 'created_at']
  },
  {
    name: 'community_messages',
    pk: 'id',
    cols: ['id', 'chat_id', 'chat_type', 'chat_title', 'sender_name', 'text', 'date_key', 'created_at']
  },
  {
    name: 'ai_knowledge_base',
    pk: 'id',
    cols: ['id', 'category', 'fact_text', 'source', 'is_active', 'created_at', 'updated_at']
  },
  {
    name: 'ai_daily_reports',
    pk: 'date_key',
    cols: ['date_key', 'messages_count', 'learned_json', 'issues_json', 'report_text', 'admin_msg_ids_json', 'created_at']
  },
  {
    name: 'ai_skills',
    pk: 'id',
    cols: ['id', 'name', 'trigger_hint', 'instructions', 'is_active', 'created_by', 'created_at']
  },
  {
    name: 'season_passes',
    pk: 'id',
    cols: ['id', 'telegram_id', 'username', 'season_key', 'source', 'amount', 'used_league_id', 'used_participant_id', 'granted_at']
  },
  {
    name: 'pending_celebrations',
    pk: 'id',
    cols: ['id', 'telegram_id', 'tournament_type', 'season', 'club_name', 'club_code', 'username', 'seen_at', 'created_at']
  },
  {
    name: 'playoff_rounds',
    pk: 'id',
    cols: ['id', 'tournament_type', 'season', 'round_key', 'status', 'deadline_at', 'started_at', 'completed_at']
  }
];

const PG_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS neon_sync_meta (
    id INTEGER PRIMARY KEY,
    last_synced_at TEXT NOT NULL,
    total_rows INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS leagues (
    id INTEGER PRIMARY KEY,
    code TEXT DEFAULT 'A',
    name TEXT NOT NULL,
    season TEXT NOT NULL,
    participant_limit INTEGER NOT NULL DEFAULT 14,
    unique_clubs INTEGER NOT NULL DEFAULT 1,
    rules TEXT,
    status TEXT NOT NULL DEFAULT 'registration',
    current_round INTEGER NOT NULL DEFAULT 1,
    total_rounds INTEGER NOT NULL DEFAULT 1,
    registration_open INTEGER NOT NULL DEFAULT 1,
    paid_entry_enabled INTEGER NOT NULL DEFAULT 0,
    match_duration INTEGER NOT NULL DEFAULT 10,
    round_deadline_at TEXT,
    round_locks_json TEXT DEFAULT '{}',
    round_completed INTEGER NOT NULL DEFAULT 0,
    entry_fee_uzs INTEGER NOT NULL DEFAULT 20000,
    entry_fee_kgs INTEGER NOT NULL DEFAULT 150,
    uzs_card_number TEXT DEFAULT '',
    uzs_card_owner TEXT DEFAULT '',
    kgs_card_number TEXT DEFAULT '',
    kgs_card_owner TEXT DEFAULT '',
    created_at TEXT,
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS participants (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
    telegram_id TEXT NOT NULL,
    username TEXT,
    first_name TEXT,
    player_name TEXT NOT NULL,
    club_id TEXT,
    club_name TEXT NOT NULL DEFAULT '',
    club_badge_color TEXT DEFAULT '#19c9ff',
    avatar_url TEXT,
    vip_type TEXT NOT NULL DEFAULT 'none',
    vip_expires_at TEXT,
    tech_losses INTEGER NOT NULL DEFAULT 0,
    base_played INTEGER NOT NULL DEFAULT 0,
    base_won INTEGER NOT NULL DEFAULT 0,
    base_drawn INTEGER NOT NULL DEFAULT 0,
    base_lost INTEGER NOT NULL DEFAULT 0,
    base_gf INTEGER NOT NULL DEFAULT 0,
    base_ga INTEGER NOT NULL DEFAULT 0,
    base_points INTEGER NOT NULL DEFAULT 0,
    penalty_points INTEGER NOT NULL DEFAULT 0,
    language TEXT NOT NULL DEFAULT 'uz',
    club_locked INTEGER NOT NULL DEFAULT 0,
    vacated_at TEXT,
    ucl_direct_qualified INTEGER NOT NULL DEFAULT 0,
    trust_score INTEGER NOT NULL DEFAULT 100,
    missed_rounds_streak INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    waitlist_order INTEGER DEFAULT 0,
    registered_at TEXT
  );

  CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
    round INTEGER NOT NULL,
    home_participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    away_participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    home_score INTEGER,
    away_score INTEGER,
    status TEXT NOT NULL DEFAULT 'scheduled',
    scheduled_date TEXT,
    uploader_participant_id INTEGER,
    screenshot_url TEXT,
    stats_json TEXT,
    ai_summary TEXT,
    home_confirmed INTEGER NOT NULL DEFAULT 0,
    away_confirmed INTEGER NOT NULL DEFAULT 0,
    home_postpone_req INTEGER NOT NULL DEFAULT 0,
    away_postpone_req INTEGER NOT NULL DEFAULT 0,
    reminded16_at TEXT,
    reminded18_at TEXT,
    reminded21_at TEXT,
    proposed_time TEXT,
    proposed_by_participant_id INTEGER,
    agreed_time TEXT,
    agreed_at TEXT,
    reminded_agreed_at TEXT,
    dispute_reason TEXT,
    live_state_json TEXT,
    created_at TEXT,
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS predictions (
    id INTEGER PRIMARY KEY,
    match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    telegram_id TEXT NOT NULL,
    predictor_name TEXT NOT NULL,
    predicted_home INTEGER NOT NULL,
    predicted_away INTEGER NOT NULL,
    points_earned INTEGER DEFAULT 0,
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS motw_votes (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL,
    round INTEGER NOT NULL,
    match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    telegram_id TEXT NOT NULL,
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS season_archives (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL,
    league_name TEXT NOT NULL,
    season TEXT NOT NULL,
    total_rounds INTEGER NOT NULL DEFAULT 1,
    winner_name TEXT,
    winner_club TEXT,
    standings_json TEXT NOT NULL,
    matches_json TEXT NOT NULL,
    awards_json TEXT,
    completed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS payment_requests (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
    telegram_id TEXT NOT NULL,
    username TEXT,
    nickname TEXT NOT NULL,
    club_id TEXT,
    request_type TEXT NOT NULL DEFAULT 'entry',
    currency TEXT NOT NULL,
    amount INTEGER NOT NULL,
    receipt_url TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    reject_reason TEXT,
    created_at TEXT,
    reviewed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS cup_tournaments (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    season TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS cup_matches (
    id INTEGER PRIMARY KEY,
    cup_id INTEGER NOT NULL REFERENCES cup_tournaments(id) ON DELETE CASCADE,
    stage TEXT NOT NULL DEFAULT 'group',
    group_name TEXT,
    match_order INTEGER NOT NULL DEFAULT 1,
    home_participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    away_participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    home_score INTEGER,
    away_score INTEGER,
    status TEXT NOT NULL DEFAULT 'scheduled',
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS postpone_requests (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
    match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    telegram_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    proposed_time TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    admin_note TEXT,
    created_at TEXT,
    reviewed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS puskas_goals (
    id INTEGER PRIMARY KEY,
    league_id INTEGER,
    participant_id INTEGER,
    telegram_id TEXT NOT NULL,
    player_name TEXT NOT NULL,
    club_id TEXT,
    club_name TEXT DEFAULT '',
    title TEXT NOT NULL,
    video_url TEXT NOT NULL,
    duration_sec INTEGER DEFAULT 15,
    status TEXT NOT NULL DEFAULT 'pending',
    votes_count INTEGER NOT NULL DEFAULT 0,
    ai_rating TEXT,
    ai_comment TEXT,
    ai_is_valid INTEGER,
    created_at TEXT,
    reviewed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS puskas_votes (
    id INTEGER PRIMARY KEY,
    goal_id INTEGER NOT NULL REFERENCES puskas_goals(id) ON DELETE CASCADE,
    telegram_id TEXT NOT NULL,
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS reminder_logs (
    id INTEGER PRIMARY KEY,
    league_id INTEGER NOT NULL,
    round INTEGER NOT NULL,
    match_id INTEGER NOT NULL,
    telegram_id TEXT NOT NULL,
    reminder_type TEXT NOT NULL,
    sent_at TEXT
  );

  CREATE TABLE IF NOT EXISTS playoff_brackets (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL UNIQUE,
    season TEXT DEFAULT '1-Mavsum (2026)',
    status TEXT DEFAULT 'active',
    bracket_json TEXT NOT NULL,
    champion_json TEXT,
    created_at TEXT,
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS playoff_sent_messages (
    id INTEGER PRIMARY KEY,
    playoff_type TEXT NOT NULL,
    match_key TEXT DEFAULT '',
    chat_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS screenshot_hashes (
    id INTEGER PRIMARY KEY,
    match_id INTEGER NOT NULL,
    participant_id INTEGER,
    sha256 TEXT NOT NULL,
    created_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_screenshot_hashes_sha256 ON screenshot_hashes(sha256);

  CREATE TABLE IF NOT EXISTS group_moderation_warnings (
    telegram_id TEXT PRIMARY KEY,
    username TEXT,
    first_name TEXT DEFAULT '',
    warn_count INTEGER NOT NULL DEFAULT 0,
    last_reason TEXT DEFAULT '',
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS ai_channel_drafts (
    id INTEGER PRIMARY KEY,
    draft_type TEXT NOT NULL,
    league_id INTEGER,
    round INTEGER,
    title TEXT DEFAULT '',
    post_html TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT,
    published_at TEXT
  );

  CREATE TABLE IF NOT EXISTS bot_users (
    telegram_id TEXT PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    language TEXT NOT NULL DEFAULT 'uz',
    is_blocked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    last_seen_at TEXT
  );

  CREATE TABLE IF NOT EXISTS waiting_room (
    id INTEGER PRIMARY KEY,
    telegram_id TEXT NOT NULL UNIQUE,
    username TEXT,
    first_name TEXT,
    favorite_club TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'waiting',
    assigned_league_code TEXT,
    assigned_club_id TEXT,
    created_at TEXT,
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS reigning_titles (
    title_key TEXT PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    participant_id INTEGER,
    club_name TEXT DEFAULT '',
    player_name TEXT DEFAULT '',
    season_label TEXT DEFAULT '',
    awarded_at TEXT
  );

  CREATE TABLE IF NOT EXISTS support_usage (
    telegram_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (telegram_id, date_key)
  );

  CREATE TABLE IF NOT EXISTS support_tickets (
    id INTEGER PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    username TEXT,
    player_name TEXT DEFAULT '',
    club_name TEXT DEFAULT '',
    league_code TEXT DEFAULT '',
    user_message TEXT NOT NULL,
    ai_summary TEXT DEFAULT '',
    admin_msg_id INTEGER,
    admin_msg_ids_json TEXT DEFAULT '[]',
    media_file_id TEXT DEFAULT '',
    media_type TEXT DEFAULT '',
    detected_lang TEXT DEFAULT 'uz',
    translated_uz TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS support_chat_logs (
    id INTEGER PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    username TEXT DEFAULT '',
    player_name TEXT DEFAULT '',
    role TEXT NOT NULL,
    message_type TEXT DEFAULT 'text',
    text TEXT DEFAULT '',
    translated_uz TEXT DEFAULT '',
    media_file_id TEXT DEFAULT '',
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS system_error_logs (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL DEFAULT 'backend',
    route_or_view TEXT DEFAULT '',
    message TEXT NOT NULL,
    stack_preview TEXT DEFAULT '',
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS community_messages (
    id INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL,
    chat_type TEXT NOT NULL DEFAULT 'group',
    chat_title TEXT DEFAULT '',
    sender_name TEXT DEFAULT '',
    text TEXT NOT NULL,
    date_key TEXT NOT NULL,
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS ai_knowledge_base (
    id INTEGER PRIMARY KEY,
    category TEXT NOT NULL DEFAULT 'general',
    fact_text TEXT NOT NULL,
    source TEXT DEFAULT 'channel',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT,
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS ai_daily_reports (
    date_key TEXT PRIMARY KEY,
    messages_count INTEGER NOT NULL DEFAULT 0,
    learned_json TEXT DEFAULT '[]',
    issues_json TEXT DEFAULT '[]',
    report_text TEXT DEFAULT '',
    admin_msg_ids_json TEXT DEFAULT '[]',
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS ai_skills (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    trigger_hint TEXT DEFAULT '',
    instructions TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT DEFAULT '',
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS season_passes (
    id INTEGER PRIMARY KEY,
    telegram_id TEXT,
    username TEXT,
    season_key TEXT NOT NULL DEFAULT '2-mavsum',
    source TEXT NOT NULL DEFAULT 'paid',
    amount INTEGER NOT NULL DEFAULT 25000,
    used_league_id INTEGER,
    used_participant_id INTEGER,
    granted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS pending_celebrations (
    id INTEGER PRIMARY KEY,
    telegram_id TEXT NOT NULL,
    tournament_type TEXT NOT NULL,
    season TEXT NOT NULL,
    club_name TEXT NOT NULL,
    club_code TEXT DEFAULT '',
    username TEXT DEFAULT '',
    seen_at TEXT,
    created_at TEXT,
    UNIQUE(telegram_id, tournament_type, season)
  );

  CREATE TABLE IF NOT EXISTS playoff_rounds (
    id INTEGER PRIMARY KEY,
    tournament_type TEXT NOT NULL,
    season TEXT NOT NULL,
    round_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'locked',
    deadline_at TEXT,
    started_at TEXT,
    completed_at TEXT,
    UNIQUE(tournament_type, season, round_key)
  );

  ALTER TABLE playoff_sent_messages ADD COLUMN IF NOT EXISTS match_key TEXT DEFAULT '';
  ALTER TABLE ai_daily_reports ADD COLUMN IF NOT EXISTS admin_msg_ids_json TEXT DEFAULT '[]';
  ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS admin_msg_ids_json TEXT DEFAULT '[]';
  ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS media_file_id TEXT DEFAULT '';
  ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS media_type TEXT DEFAULT '';
  ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS detected_lang TEXT DEFAULT 'uz';
  ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS translated_uz TEXT DEFAULT '';

  ALTER TABLE leagues ADD COLUMN IF NOT EXISTS round_completed INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE participants ADD COLUMN IF NOT EXISTS penalty_points INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE participants ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'uz';
  ALTER TABLE participants ADD COLUMN IF NOT EXISTS club_locked INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE participants ADD COLUMN IF NOT EXISTS vacated_at TEXT;
  ALTER TABLE participants ADD COLUMN IF NOT EXISTS ucl_direct_qualified INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE participants ADD COLUMN IF NOT EXISTS trust_score INTEGER NOT NULL DEFAULT 100;
  ALTER TABLE participants ADD COLUMN IF NOT EXISTS missed_rounds_streak INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE bot_users ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'uz';
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS home_postpone_req INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS away_postpone_req INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS reminded16_at TEXT;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS reminded18_at TEXT;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS reminded21_at TEXT;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS proposed_time TEXT;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS proposed_by_participant_id INTEGER;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS agreed_time TEXT;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS agreed_at TEXT;
  ALTER TABLE matches ADD COLUMN IF NOT EXISTS reminded_agreed_at TEXT;
  ALTER TABLE puskas_goals ADD COLUMN IF NOT EXISTS ai_rating TEXT;
  ALTER TABLE puskas_goals ADD COLUMN IF NOT EXISTS ai_comment TEXT;
  ALTER TABLE puskas_goals ADD COLUMN IF NOT EXISTS ai_is_valid INTEGER;
`;

const PG_GLOBAL_CLUB_INDEX_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_global_active_club
  ON participants(club_id)
  WHERE status = 'active' AND club_id IS NOT NULL AND club_id != '';
`;

let pool = null;
let sqliteRef = null;
let initialized = false;
let syncTimer = null;
let syncInFlight = Promise.resolve();
let dirty = false;

const statusState = {
  enabled: false,
  connected: false,
  hydratedFromNeon: false,
  lastSyncedAt: null,
  syncCount: 0,
  lastError: null
};

function getConnectionString(preferDirect = false) {
  const direct = (process.env.DATABASE_URL_UNPOOLED || '').trim();
  const pooled = (process.env.DATABASE_URL || '').trim();
  if (preferDirect && direct) return direct;
  return pooled || direct || '';
}

function buildPoolConfig(connStr) {
  const isLocal = /localhost|127\.0\.0\.1/i.test(connStr);
  // Upgrade sslmode=require to verify-full to avoid pg v9 SSL deprecation warning on Neon
  const normalizedUrl = isLocal
    ? connStr
    : connStr.replace(/sslmode=require\b/i, 'sslmode=verify-full');
  return {
    connectionString: normalizedUrl,
    max: 3,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 20000,
    ssl: isLocal ? false : { rejectUnauthorized: true }
  };
}

function getPool() {
  if (pool) return pool;
  const connStr = getConnectionString(false);
  if (!connStr) return null;
  pool = new Pool(buildPoolConfig(connStr));
  pool.on('error', (err) => {
    statusState.lastError = err.message;
    console.error('[NeonSync] Pool error:', err.message);
  });
  return pool;
}

async function ensurePostgresSchema() {
  const directStr = getConnectionString(true);
  const pooledStr = getConnectionString(false);
  if (!directStr && !pooledStr) return;

  // Use direct (unpooled) connection for DDL when provided, per Neon best practices
  if (directStr && directStr !== pooledStr) {
    const ddlPool = new Pool(buildPoolConfig(directStr));
    try {
      await ddlPool.query(PG_SCHEMA_SQL);
      try {
        await ddlPool.query(PG_GLOBAL_CLUB_INDEX_SQL);
      } catch (idxErr) {
        console.warn('[NeonSync] Global unique club index deferred:', idxErr.message);
      }
    } finally {
      await ddlPool.end().catch(() => {});
    }
  } else {
    const p = getPool();
    await p.query(PG_SCHEMA_SQL);
    try {
      await p.query(PG_GLOBAL_CLUB_INDEX_SQL);
    } catch (idxErr) {
      console.warn('[NeonSync] Global unique club index deferred:', idxErr.message);
    }
  }
}

/**
 * Hydrate local SQLite from Neon Lakebase Postgres on startup.
 * If Neon is brand-new (empty), pushes initial 4-division schema to Neon.
 */
async function initNeonSync(sqliteDb) {
  sqliteRef = sqliteDb;
  const connStr = getConnectionString(false);
  if (!connStr) {
    statusState.enabled = false;
    statusState.connected = false;
    return statusState;
  }

  statusState.enabled = true;
  try {
    await ensurePostgresSchema();
    const p = getPool();
    const metaRes = await p.query('SELECT last_synced_at, total_rows FROM neon_sync_meta WHERE id = 1');
    const leaguesCountRes = await p.query('SELECT COUNT(*)::int AS cnt FROM leagues');
    const pgHasData = (metaRes.rows.length > 0) || ((leaguesCountRes.rows[0]?.cnt || 0) > 0);

    if (pgHasData) {
      // Load every table from Neon into local SQLite atomically
      const loaded = {};
      for (const tbl of TABLES_CONFIG) {
        const q = await p.query(`SELECT ${tbl.cols.join(', ')} FROM ${tbl.name}`);
        loaded[tbl.name] = q.rows || [];
      }

      const hydrateTx = sqliteDb.transaction(() => {
        // Delete child-to-parent
        for (let i = TABLES_CONFIG.length - 1; i >= 0; i--) {
          sqliteDb.prepare(`DELETE FROM ${TABLES_CONFIG[i].name}`).run();
        }
        // Insert parent-to-child
        for (const tbl of TABLES_CONFIG) {
          const rows = loaded[tbl.name] || [];
          if (!rows.length) continue;
          const placeholders = tbl.cols.map(() => '?').join(', ');
          const stmt = sqliteDb.prepare(
            `INSERT INTO ${tbl.name} (${tbl.cols.join(', ')}) VALUES (${placeholders})`
          );
          for (const row of rows) {
            stmt.run(...tbl.cols.map(c => (row[c] === undefined ? null : row[c])));
          }
          // Reset sqlite_sequence for integer PK tables
          if (tbl.pk === 'id') {
            const maxId = rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
            try {
              sqliteDb.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(tbl.name);
              if (maxId > 0) {
                sqliteDb.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(tbl.name, maxId);
              }
            } catch (e) {}
          }
        }
      });

      sqliteDb.pragma('foreign_keys = OFF');
      try {
        hydrateTx();
      } finally {
        sqliteDb.pragma('foreign_keys = ON');
      }

      let rulesUpgraded = false;
      if (typeof sqliteDb.ensureFourLeagues === 'function') {
        const resEnsure = sqliteDb.ensureFourLeagues();
        rulesUpgraded = Boolean(resEnsure && resEnsure.rulesUpgraded);
      }
      let backfilledBotUsers = 0;
      if (typeof sqliteDb.backfillBotUsersFromParticipants === 'function') {
        backfilledBotUsers = sqliteDb.backfillBotUsersFromParticipants();
      }
      let createdPlayoffRounds = 0;
      if (typeof sqliteDb.ensurePlayoffRoundsForActiveBrackets === 'function') {
        createdPlayoffRounds = sqliteDb.ensurePlayoffRoundsForActiveBrackets(sqliteDb);
      }

      statusState.connected = true;
      statusState.hydratedFromNeon = true;
      statusState.lastSyncedAt = metaRes.rows[0]?.last_synced_at || new Date().toISOString();
      statusState.lastError = null;
      initialized = true;
      console.log(
        `[NeonSync] Hydrated SQLite from Neon Lakebase Postgres: ` +
        `${loaded.leagues.length} leagues, ${loaded.participants.length} participants, ${loaded.matches.length} matches, ${loaded.puskas_goals.length} puskas, ${(loaded.bot_users || []).length} bot_users (+${backfilledBotUsers} migrated, +${createdPlayoffRounds} playoff_rounds).`
      );
      if (backfilledBotUsers > 0 || rulesUpgraded || createdPlayoffRounds > 0) {
        scheduleNeonSync(rulesUpgraded ? 'upgrade_default_rules' : (createdPlayoffRounds > 0 ? 'migrate_playoff_rounds' : 'backfill_bot_users'));
      }
    } else {
      // Brand-new Neon database -> seed initial local divisions into Neon
      initialized = true;
      statusState.connected = true;
      await performSyncToNeon(sqliteDb);
      console.log('[NeonSync] Brand-new Neon Lakebase Postgres initialized and seeded.');
    }
  } catch (err) {
    statusState.connected = false;
    statusState.lastError = err.message;
    console.error('[NeonSync] Startup error (falling back to local SQLite until Neon recovers):', err.message);
  }

  return statusState;
}

/**
 * Push current SQLite state into Neon Lakebase Postgres in one atomic transaction.
 */
async function performSyncToNeon(sqliteDb) {
  const db = sqliteDb || sqliteRef;
  if (!db || !statusState.enabled) return false;
  const p = getPool();
  if (!p) return false;

  // Snapshot all tables synchronously from SQLite first (takes <2ms)
  const snapshot = {};
  let totalRows = 0;
  for (const tbl of TABLES_CONFIG) {
    const rows = db.prepare(`SELECT ${tbl.cols.join(', ')} FROM ${tbl.name}`).all();
    snapshot[tbl.name] = rows;
    totalRows += rows.length;
  }

  const client = await p.connect();
  try {
    await client.query('BEGIN');

    // Clear all 15 tables in ONE single round-trip (25x faster over WAN than 15 DELETEs)
    const allTablesCsv = TABLES_CONFIG.map(t => t.name).reverse().join(', ');
    await client.query(`TRUNCATE TABLE ${allTablesCsv} CASCADE`);

    // Batch-insert parent-to-child (chunked to stay well under PG 65535 parameter limit)
    for (const tbl of TABLES_CONFIG) {
      const rows = snapshot[tbl.name];
      if (!rows.length) continue;
      const colsCount = tbl.cols.length;
      const chunkSize = Math.max(1, Math.floor(3000 / colsCount));

      for (let start = 0; start < rows.length; start += chunkSize) {
        const chunk = rows.slice(start, start + chunkSize);
        const values = [];
        const tuples = chunk.map((row, rIdx) => {
          const base = rIdx * colsCount;
          const ph = tbl.cols.map((col, cIdx) => {
            const v = row[col];
            values.push(v === undefined ? null : v);
            return `$${base + cIdx + 1}`;
          });
          return `(${ph.join(', ')})`;
        });

        await client.query(
          `INSERT INTO ${tbl.name} (${tbl.cols.join(', ')}) VALUES ${tuples.join(', ')}`,
          values
        );
      }
    }

    const nowIso = new Date().toISOString();
    await client.query(
      `INSERT INTO neon_sync_meta (id, last_synced_at, total_rows)
       VALUES (1, $1, $2)
       ON CONFLICT (id) DO UPDATE SET last_synced_at = EXCLUDED.last_synced_at, total_rows = EXCLUDED.total_rows`,
      [nowIso, totalRows]
    );

    await client.query('COMMIT');
    statusState.connected = true;
    statusState.lastSyncedAt = nowIso;
    statusState.syncCount += 1;
    statusState.lastError = null;
    return true;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    statusState.lastError = err.message;
    console.error('[NeonSync] Sync transaction failed:', err.message);
    return false;
  } finally {
    client.release();
  }
}

/**
 * Coalesced, serialized write-through sync (150ms debounce).
 * Safe to call after any DB mutation without blocking the event loop.
 */
function scheduleNeonSync(reason = 'mutation') {
  if (!statusState.enabled || !initialized) return;
  dirty = true;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    if (!dirty) return;
    dirty = false;
    syncInFlight = syncInFlight
      .then(() => performSyncToNeon(sqliteRef))
      .catch((err) => {
        statusState.lastError = err.message;
        console.error(`[NeonSync] Background sync (${reason}) error:`, err.message);
      });
  }, 150);
}

/**
 * Immediately flush pending changes to Neon (for shutdown or explicit await).
 */
async function flushNeonSync(onlyIfDirty = false) {
  if (!statusState.enabled) return false;
  const hadPending = Boolean(dirty || syncTimer);
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  dirty = false;
  if (onlyIfDirty && !hadPending) {
    return syncInFlight;
  }
  syncInFlight = syncInFlight.then(() => performSyncToNeon(sqliteRef));
  return syncInFlight;
}

async function closeNeonPool() {
  try {
    if (statusState.enabled && initialized) {
      await flushNeonSync(true);
    }
  } catch (e) {}
  if (pool) {
    await pool.end().catch(() => {});
    pool = null;
  }
}

function getNeonStatus() {
  return {
    engine: statusState.enabled ? 'neon-postgres' : 'sqlite-local',
    enabled: statusState.enabled,
    connected: statusState.connected,
    hydratedFromNeon: statusState.hydratedFromNeon,
    lastSyncedAt: statusState.lastSyncedAt,
    syncCount: statusState.syncCount,
    lastError: statusState.lastError
  };
}

module.exports = {
  initNeonSync,
  scheduleNeonSync,
  flushNeonSync,
  closeNeonPool,
  getNeonStatus,
  TABLES_CONFIG
};
