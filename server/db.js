const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(dataDir, 'efootball_league.db');
const db = new Database(dbPath);

// Enable WAL mode for better concurrency and performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Initialize database schema
function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS leagues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      season TEXT NOT NULL,
      participant_limit INTEGER NOT NULL DEFAULT 12,
      unique_clubs INTEGER NOT NULL DEFAULT 0,
      rules TEXT,
      status TEXT NOT NULL DEFAULT 'registration', -- 'registration', 'active', 'completed'
      current_round INTEGER NOT NULL DEFAULT 1,
      total_rounds INTEGER NOT NULL DEFAULT 1,
      registration_open INTEGER NOT NULL DEFAULT 1,
      round_locks_json TEXT DEFAULT '{}',
      entry_fee_uzs INTEGER NOT NULL DEFAULT 20000,
      entry_fee_kgs INTEGER NOT NULL DEFAULT 150,
      uzs_card_number TEXT DEFAULT '',
      uzs_card_owner TEXT DEFAULT '',
      kgs_card_number TEXT DEFAULT '',
      kgs_card_owner TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      username TEXT,
      first_name TEXT,
      player_name TEXT NOT NULL,
      club_name TEXT NOT NULL,
      club_badge_color TEXT DEFAULT '#00e5ff',
      avatar_url TEXT,
      status TEXT NOT NULL DEFAULT 'active', -- 'active', 'waitlist', 'removed'
      waitlist_order INTEGER DEFAULT 0,
      registered_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (league_id) REFERENCES leagues(id) ON DELETE CASCADE,
      UNIQUE (league_id, telegram_id)
    );

    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      round INTEGER NOT NULL,
      home_participant_id INTEGER NOT NULL,
      away_participant_id INTEGER NOT NULL,
      home_score INTEGER DEFAULT NULL,
      away_score INTEGER DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled', -- 'scheduled', 'live', 'submitted', 'disputed', 'finished'
      scheduled_date TEXT,
      uploader_participant_id INTEGER DEFAULT NULL,
      screenshot_url TEXT DEFAULT NULL,
      stats_json TEXT DEFAULT NULL, -- possession, shots, on_target, corners, fouls
      ai_summary TEXT DEFAULT NULL,
      home_confirmed INTEGER NOT NULL DEFAULT 0,
      away_confirmed INTEGER NOT NULL DEFAULT 0,
      dispute_reason TEXT DEFAULT NULL,
      live_state_json TEXT DEFAULT NULL, -- live score events, authors, minutes
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (league_id) REFERENCES leagues(id) ON DELETE CASCADE,
      FOREIGN KEY (home_participant_id) REFERENCES participants(id) ON DELETE CASCADE,
      FOREIGN KEY (away_participant_id) REFERENCES participants(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      predictor_name TEXT NOT NULL,
      predicted_home INTEGER NOT NULL,
      predicted_away INTEGER NOT NULL,
      points_earned INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      UNIQUE (match_id, telegram_id)
    );

    CREATE TABLE IF NOT EXISTS motw_votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      round INTEGER NOT NULL,
      match_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      UNIQUE (league_id, round, telegram_id)
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS season_archives (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL UNIQUE,
      league_name TEXT NOT NULL,
      season TEXT NOT NULL,
      total_rounds INTEGER NOT NULL DEFAULT 1,
      winner_name TEXT,
      winner_club TEXT,
      standings_json TEXT NOT NULL,
      matches_json TEXT NOT NULL,
      awards_json TEXT,
      completed_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS payment_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      username TEXT,
      nickname TEXT NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('UZS', 'KGS')),
      amount INTEGER NOT NULL,
      receipt_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
      reject_reason TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME DEFAULT NULL,
      FOREIGN KEY (league_id) REFERENCES leagues(id) ON DELETE CASCADE
    );
  `);

  // Safe additive column migrations for existing databases
  try {
    const leagueCols = db.prepare("PRAGMA table_info(leagues)").all().map(c => c.name);
    if (!leagueCols.includes('registration_open')) {
      db.exec("ALTER TABLE leagues ADD COLUMN registration_open INTEGER NOT NULL DEFAULT 1");
    }
    if (!leagueCols.includes('round_locks_json')) {
      db.exec("ALTER TABLE leagues ADD COLUMN round_locks_json TEXT DEFAULT '{}'");
    }
    if (!leagueCols.includes('entry_fee_uzs')) {
      db.exec("ALTER TABLE leagues ADD COLUMN entry_fee_uzs INTEGER NOT NULL DEFAULT 20000");
    }
    if (!leagueCols.includes('entry_fee_kgs')) {
      db.exec("ALTER TABLE leagues ADD COLUMN entry_fee_kgs INTEGER NOT NULL DEFAULT 150");
    }
    if (!leagueCols.includes('uzs_card_number')) {
      db.exec("ALTER TABLE leagues ADD COLUMN uzs_card_number TEXT DEFAULT ''");
    }
    if (!leagueCols.includes('uzs_card_owner')) {
      db.exec("ALTER TABLE leagues ADD COLUMN uzs_card_owner TEXT DEFAULT ''");
    }
    if (!leagueCols.includes('kgs_card_number')) {
      db.exec("ALTER TABLE leagues ADD COLUMN kgs_card_number TEXT DEFAULT ''");
    }
    if (!leagueCols.includes('kgs_card_owner')) {
      db.exec("ALTER TABLE leagues ADD COLUMN kgs_card_owner TEXT DEFAULT ''");
    }
  } catch (err) {
    console.warn('League migration warning:', err.message);
  }

  // Create default active league if none exists
  const existingLeague = db.prepare('SELECT id FROM leagues LIMIT 1').get();
  if (!existingLeague) {
    const defaultRules = `1. O‘yinlar eFootball do‘stlik o‘yini (Friend Match) rejimida o‘tkaziladi.
2. Har bir o‘yin vaqti: 10 daqiqa, qo‘shimcha vaqt va penaltilar yo‘q (durang bo‘lishi mumkin).
3. Internet uzilib qolsa yoki o‘yin to‘xtasa, ikkala o‘yinchi qolgan daqiqani qaytadan o‘ynab hisobni qo‘shib hisoblaydi.
4. O‘yin yakunlangach, statistika ekrani skrinshoti majburiy yuklanadi va raqib tomonidan tasdiqlanadi.
5. Soxta natija yoki nizo yuzaga kelsa, yakuniy qarorni Admin qabul qiladi.
6. Halol va sportcha hurmat bilan o‘ynang!`;

    const insertLeague = db.prepare(`
      INSERT INTO leagues (name, season, participant_limit, unique_clubs, rules, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertLeague.run(
      'eFootball Uzbekistan Masters',
      '1-Mavsum (2026)',
      12,
      0, // duplicate clubs allowed by default
      defaultRules,
      'registration'
    );
  }
}

initSchema();

module.exports = db;
