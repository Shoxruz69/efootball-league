const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { resolveClub } = require('../data/clubs');

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(dataDir, 'efootball_league.db');
const db = new Database(dbPath);

// Enable WAL mode for better concurrency and performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const DEFAULT_LEAGUE_RULES = `EFOOTBALL SUPERLIGA — RASMIY REGLAMENT

1. LIGA FORMATI VA TIZIMI
• A Liga: 14 ta jamoa, uy-safar tizimida (2 davra, 26 tur).
• B, C, D Ligalar: har birida 10 tadan jamoa, 1 davra (9 tur).
• Har bir tur uchun 24 soat (1 kun) vaqt beriladi.
• Mavsum yakunida har bir ligada 1–4-o'rinlar Chempionlar Ligasiga, 5–8-o'rinlar esa Chellenj Ligaga yo'l oladi.

2. O'YIN SOZLAMALARI
• O'yin vaqti: 10 minut
• Extra time / Penalti: Yo'q
• Kayfiyat (Condition): Yuqori
• Zamen (Almashtirish): 6 ta

3. UCHRASHUVLARNI O'TKAZISH VA NATIJA KIRITISH
• Har ikki ishtirokchi o'zaro kelishib, 24 soat ichida uchrashuvni o'tkazishi shart.
• O'yin yakunlangach natija skrinshoti bilan botga kiritiladi va raqib tasdiqlagach jadvalga yoziladi.

4. MUHIM DEADLINE QOIDALARI
• Deadline tugashiga 1 soat qolganda birinchi bo'lib "Go" deb, raqib kirmasa texnik g'alaba (win) berilmaydi — ikkala tomon deadline tugashidan kamida 1 soat oldin kelishib olgan bo'lishi shart.
• Kun davomida o'yinga chaqirib, raqib kirmasa yoki kechga surib baribir o'ynamasa, chaqirgan tomonga 3:0 texnik g'alaba yoziladi.
• Agar kun davomida chaqirilgan o'yinni raqib kechga surib, deadline tugashiga oz qolganda "Go" desa va ikkinchi tomon kira olmasa — "ikkala tomon kelisha olmagan" hisoblanadi va o'yin bekor qilinadi.

5. TEXNIK MAG'LUBIYAT VA CHETLATISH
• Belgilangan muddatda o'yinga kirmagan ishtirokchiga 0:3 texnik mag'lubiyat yoziladi.
• 3 ta texnik mag'lubiyat olgan ishtirokchi ligadan chetlatiladi.

6. OCHKO TIZIMI, JARIMA, KO'CHMA NISHONLAR VA VIP MUKOFOTLAR
• G'alaba — 3 ochko | Durang — 1 ochko | Mag'lubiyat — 0 ochko.
• Yutqazgan o'yinni 2 marta qasddan tasdiqlamagan o'yinchidan jadvalda -3 ochko ayiriladi.
• Chempionlar Ligasi (ChL) g'olibi: 1 mavsum bepul VIP + 🏆 Amaldagi ChL Chempioni ko'chma nishoni.
• Liga chempioni (A, B, C, D): Yarim mavsum bepul VIP + 🥇 Amaldagi Liga Chempioni ko'chma nishoni.
• Chellenj Liga g'olibi: Yarim mavsum bepul VIP + 🥈 Amaldagi Chellenj G'olibi ko'chma nishoni + keyingi mavsum Chempionlar Ligasiga to'g'ridan-to'g'ri yo'llanma.
• Ko'chma nishon qoidasi: Barcha chempionlik nishonlari umrbod berilmaydi — faqat amaldagi g'olibda turadi va keyingi mavsum yangi chempion aniqlangach unga o'tadi.
• VIP imkoniyatlari: kelajak turlarni oldindan ko'rish (skrinshot bloklangan), o'yinni ko'chirish so'rovi (yarim mavsumda 2 marta / 1 mavsumda 4 marta), mavsumlararo liga va klubni birinchi bo'lib tanlash, profilda va jadvalda oltin 👑 VIP ramkasi.
• Barcha ishtirokchilar reglamentga amal qilishi shart. Bahsli vaziyatlarda yakuniy qarorni admin qabul qiladi.`;

const DEFAULT_LEAGUE_RULES_PT = `EFOOTBALL SUPERLIGA — REGULAMENTO OFICIAL

1. FORMATO E SISTEMA DAS LIGAS
• Liga A: 14 clubes em turno e returno (2 turnos, 26 rodadas).
• Ligas B, C e D: 10 clubes em cada liga, turno único (9 rodadas).
• Cada rodada tem prazo oficial de 24 horas (1 dia).
• Ao final da temporada, em cada liga, os 1º–4º colocados avançam para a Liga dos Campeões (ChL) e os 5º–8º colocados disputam a Liga Challenge.

2. CONFIGURAÇÕES DA PARTIDA
• Tempo de jogo: 10 minutos
• Prorrogação / Pênaltis: Não
• Condição dos jogadores: Alta
• Substituições: 6

3. REALIZAÇÃO DAS PARTIDAS E ENVIO DE PLACAR
• Os dois jogadores devem combinar o horário e disputar a partida dentro do prazo de 24 horas.
• Após o apito final, o placar deve ser enviado com print no app/bot e será registrado na tabela após a confirmação do adversário.

4. REGRAS IMPORTANTES DE PRAZO (DEADLINE)
• Chamar o adversário pela primeira vez ("Go") com menos de 1 hora para o fim do prazo não dá direito a vitória por W.O. — os dois lados devem combinar o jogo com pelo menos 1 hora de antecedência.
• Se um jogador chamar durante o dia e o adversário não entrar ou adiar para a noite e mesmo assim não jogar, quem chamou vence por W.O. (3:0).
• Se o adversário adiar o jogo durante o dia e só chamar perto do fim do prazo quando o outro não puder mais entrar, a partida é considerada sem acordo e cancelada.

5. DERROTA POR W.O. E ELIMINAÇÃO
• Quem não comparecer à partida dentro do prazo recebe derrota técnica por W.O. (0:3).
• O participante que acumular 3 derrotas por W.O. é eliminado da liga.

6. PONTUAÇÃO, PENALIDADES, INSÍGNIAS ROTATIVAS E RECOMPENSAS VIP
• Vitória — 3 pontos | Empate — 1 ponto | Derrota — 0 pontos.
• Quem se recusar intencionalmente a confirmar uma derrota 2 vezes perde -3 pontos na tabela.
• Campeão da Liga dos Campeões (ChL): 1 temporada de VIP grátis + 🏆 insígnia rotativa de Campeão Atual da ChL.
• Campeão da Liga (A, B, C, D): Meia temporada de VIP grátis + 🥇 insígnia rotativa de Campeão Atual da Liga.
• Campeão da Liga Challenge: Meia temporada de VIP grátis + 🥈 insígnia rotativa de Campeão Atual da Challenge + vaga direta na Liga dos Campeões da próxima temporada.
• Regra das insígnias rotativas: nenhuma insígnia de campeão é vitalícia — ela permanece apenas com o atual detentor e passa automaticamente para o novo campeão na temporada seguinte.
• Recursos VIP: visualização antecipada das próximas rodadas (com bloqueio de print), solicitação de adiamento de partida (2 vezes por meia temporada / 4 vezes por temporada completa), prioridade na escolha de liga e clube entre temporadas e moldura dourada 👑 VIP no perfil, tabela e cartão de estatísticas.
• Todos os participantes devem cumprir o regulamento. Em casos de disputa, a decisão final cabe ao admin.`;

const DEFAULT_LEAGUE_RULES_EN = `EFOOTBALL SUPERLIGA — OFFICIAL REGULATIONS

1. LEAGUE FORMAT & SYSTEM
• League A: 14 clubs, home-and-away round-robin format (2 halves, 26 rounds).
• Leagues B, C, and D: 10 clubs in each division, single round-robin (9 rounds).
• Each round has an official 24-hour (1-day) deadline.
• At the end of the season, in each league, 1st–4th place qualify for the Champions League (UCL), and 5th–8th place qualify for the Challenge League.

2. MATCH SETTINGS
• Match time: 10 minutes
• Extra time / Penalties: No
• Player Condition: High
• Substitutions: 6

3. PLAYING MATCHES & SUBMITTING RESULTS
• Both participants must agree on a time and complete their match within the 24-hour deadline.
• After full time, the result must be submitted with a match screenshot in the app/bot and will appear in the standings once the opponent confirms.

4. IMPORTANT DEADLINE RULES
• Messaging "Go" for the first time with less than 1 hour left before the deadline does not grant a technical win (W.O.) — both sides must coordinate at least 1 hour before the deadline.
• If a player calls for the match during the day and the opponent never responds or delays until night and still fails to play, the player who reached out receives a 3:0 technical win.
• If an opponent delays during the day and only says "Go" right before the deadline when the other player can no longer enter, the match is ruled as no agreement and cancelled.

5. TECHNICAL LOSSES (W.O.) & ELIMINATION
• A player who fails to play within the deadline receives a 0:3 technical loss.
• Accumulating 3 technical losses results in elimination from the league.

6. POINTS, PENALTIES, ROTATING BADGES & VIP REWARDS
• Win — 3 points | Draw — 1 point | Loss — 0 points.
• Intentionally refusing to confirm a lost match twice results in a -3 point deduction in the standings.
• Champions League (UCL) Winner: 1 season of free VIP + 🏆 Reigning UCL Champion rotating badge.
• League Champion (A, B, C, D): Half-season of free VIP + 🥇 Reigning League Champion rotating badge.
• Challenge League Winner: Half-season of free VIP + 🥈 Reigning Challenge Winner rotating badge + direct qualification to next season's Champions League.
• Rotating badge rule: No champion badge is permanent — it stays only with the reigning title holder and automatically transfers to the new champion next season.
• VIP perks: preview upcoming rounds (screenshot-protected), match postpone requests (2 per half-season / 4 per full season), first-pick priority for league and club between seasons, and a golden 👑 VIP frame on your profile, standings, and stats card.
• All participants must follow these regulations. In disputed cases, the admin's decision is final.`;

const DEFAULT_DIVISIONS = [
  { code: 'A', name: 'A Liga', limit: 14, status: 'active' },
  { code: 'B', name: 'B Liga', limit: 10, status: 'registration' },
  { code: 'C', name: 'C Liga', limit: 10, status: 'registration' },
  { code: 'D', name: 'D Liga', limit: 10, status: 'registration' }
];

function addColumnIfMissing(table, colName, colDef) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(colName)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef}`);
  }
}

// Initialize database schema
function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS leagues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT DEFAULT 'A',
      name TEXT NOT NULL,
      season TEXT NOT NULL,
      participant_limit INTEGER NOT NULL DEFAULT 14,
      unique_clubs INTEGER NOT NULL DEFAULT 1,
      rules TEXT,
      status TEXT NOT NULL DEFAULT 'registration', -- 'registration', 'active', 'completed'
      current_round INTEGER NOT NULL DEFAULT 1,
      total_rounds INTEGER NOT NULL DEFAULT 1,
      registration_open INTEGER NOT NULL DEFAULT 1,
      paid_entry_enabled INTEGER NOT NULL DEFAULT 0,
      match_duration INTEGER NOT NULL DEFAULT 10,
      round_deadline_at TEXT DEFAULT NULL,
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
      club_id TEXT DEFAULT NULL,
      club_name TEXT NOT NULL DEFAULT '',
      club_badge_color TEXT DEFAULT '#19c9ff',
      avatar_url TEXT,
      vip_type TEXT NOT NULL DEFAULT 'none', -- 'none', 'tournament', 'permanent'
      vip_expires_at DATETIME DEFAULT NULL,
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
      vacated_at DATETIME DEFAULT NULL,
      ucl_direct_qualified INTEGER NOT NULL DEFAULT 0,
      trust_score INTEGER NOT NULL DEFAULT 100,
      missed_rounds_streak INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active', -- 'active', 'waitlist', 'removed', 'withdrawn', 'vacant'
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
      stats_json TEXT DEFAULT NULL,
      ai_summary TEXT DEFAULT NULL,
      home_confirmed INTEGER NOT NULL DEFAULT 0,
      away_confirmed INTEGER NOT NULL DEFAULT 0,
      dispute_reason TEXT DEFAULT NULL,
      live_state_json TEXT DEFAULT NULL,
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
      club_id TEXT DEFAULT NULL,
      request_type TEXT NOT NULL DEFAULT 'entry', -- 'entry', 'vip_tournament', 'vip_permanent'
      currency TEXT NOT NULL CHECK (currency IN ('UZS', 'KGS')),
      amount INTEGER NOT NULL,
      receipt_url TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
      reject_reason TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME DEFAULT NULL,
      FOREIGN KEY (league_id) REFERENCES leagues(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cup_tournaments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK (type IN ('ucl', 'challenge')),
      name TEXT NOT NULL,
      season TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', -- 'active', 'completed'
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS cup_matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cup_id INTEGER NOT NULL,
      stage TEXT NOT NULL DEFAULT 'group', -- 'group', 'quarter', 'semi', 'final'
      group_name TEXT DEFAULT NULL,
      match_order INTEGER NOT NULL DEFAULT 1,
      home_participant_id INTEGER NOT NULL,
      away_participant_id INTEGER NOT NULL,
      home_score INTEGER DEFAULT NULL,
      away_score INTEGER DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled', -- 'scheduled', 'finished'
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (cup_id) REFERENCES cup_tournaments(id) ON DELETE CASCADE,
      FOREIGN KEY (home_participant_id) REFERENCES participants(id) ON DELETE CASCADE,
      FOREIGN KEY (away_participant_id) REFERENCES participants(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS postpone_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      match_id INTEGER NOT NULL,
      participant_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      proposed_time TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
      admin_note TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME DEFAULT NULL,
      FOREIGN KEY (league_id) REFERENCES leagues(id) ON DELETE CASCADE,
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (participant_id) REFERENCES participants(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS puskas_goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER DEFAULT NULL,
      participant_id INTEGER DEFAULT NULL,
      telegram_id TEXT NOT NULL,
      player_name TEXT NOT NULL,
      club_id TEXT DEFAULT NULL,
      club_name TEXT DEFAULT '',
      title TEXT NOT NULL,
      video_url TEXT NOT NULL,
      duration_sec INTEGER DEFAULT 15,
      status TEXT NOT NULL DEFAULT 'pending', -- 'pending', 'approved', 'rejected'
      votes_count INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reviewed_at DATETIME DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS puskas_votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      goal_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (goal_id) REFERENCES puskas_goals(id) ON DELETE CASCADE,
      UNIQUE (goal_id, telegram_id)
    );

    CREATE TABLE IF NOT EXISTS reminder_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      round INTEGER NOT NULL,
      match_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      reminder_type TEXT NOT NULL, -- 'round_open', 'deadline_6h', 'deadline_1h'
      sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (league_id, round, match_id, telegram_id, reminder_type)
    );

    CREATE TABLE IF NOT EXISTS playoff_brackets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL UNIQUE, -- 'UCL' | 'CHALLENGE'
      season TEXT DEFAULT '1-Mavsum (2026)',
      status TEXT DEFAULT 'active', -- 'active' | 'completed'
      bracket_json TEXT NOT NULL,
      champion_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS bot_users (
      telegram_id TEXT PRIMARY KEY,
      username TEXT DEFAULT NULL,
      first_name TEXT DEFAULT NULL,
      language TEXT NOT NULL DEFAULT 'uz',
      is_blocked INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS waiting_room (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL UNIQUE,
      username TEXT DEFAULT NULL,
      first_name TEXT DEFAULT NULL,
      favorite_club TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'waiting', -- 'waiting', 'assigned', 'removed'
      assigned_league_code TEXT DEFAULT NULL,
      assigned_club_id TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS reigning_titles (
      title_key TEXT PRIMARY KEY, -- 'ucl', 'challenge', 'league_A', 'league_B', 'league_C', 'league_D'
      telegram_id TEXT NOT NULL,
      participant_id INTEGER DEFAULT NULL,
      club_name TEXT DEFAULT '',
      player_name TEXT DEFAULT '',
      season_label TEXT DEFAULT '',
      awarded_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS support_usage (
      telegram_id TEXT NOT NULL,
      date_key TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (telegram_id, date_key)
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL,
      username TEXT DEFAULT NULL,
      player_name TEXT DEFAULT '',
      club_name TEXT DEFAULT '',
      league_code TEXT DEFAULT '',
      user_message TEXT NOT NULL,
      ai_summary TEXT DEFAULT '',
      admin_msg_id INTEGER DEFAULT NULL,
      admin_msg_ids_json TEXT DEFAULT '[]',
      media_file_id TEXT DEFAULT '',
      media_type TEXT DEFAULT '',
      detected_lang TEXT DEFAULT 'uz',
      translated_uz TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open', -- 'open' | 'answered' | 'closed'
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS support_chat_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL,
      username TEXT DEFAULT '',
      player_name TEXT DEFAULT '',
      role TEXT NOT NULL, -- 'user' | 'assistant'
      message_type TEXT DEFAULT 'text', -- 'text' | 'voice' | 'photo'
      text TEXT DEFAULT '',
      translated_uz TEXT DEFAULT '',
      media_file_id TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_support_chat_logs_tg_created
    ON support_chat_logs(telegram_id, created_at);

    CREATE TABLE IF NOT EXISTS system_error_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL DEFAULT 'backend', -- 'frontend' | 'backend' | 'bot'
      route_or_view TEXT DEFAULT '',
      message TEXT NOT NULL,
      stack_preview TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS community_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      chat_type TEXT NOT NULL DEFAULT 'group', -- 'channel' | 'group'
      chat_title TEXT DEFAULT '',
      sender_name TEXT DEFAULT '',
      text TEXT NOT NULL,
      date_key TEXT NOT NULL, -- Asia/Tashkent YYYY-MM-DD
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ai_knowledge_base (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL DEFAULT 'general', -- 'announcement' | 'rule' | 'faq' | 'issue' | 'general'
      fact_text TEXT NOT NULL,
      source TEXT DEFAULT 'channel', -- 'channel' | 'group' | 'support'
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ai_daily_reports (
      date_key TEXT PRIMARY KEY,
      messages_count INTEGER NOT NULL DEFAULT 0,
      learned_json TEXT DEFAULT '[]',
      issues_json TEXT DEFAULT '[]',
      report_text TEXT DEFAULT '',
      admin_msg_ids_json TEXT DEFAULT '[]',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ai_skills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      trigger_hint TEXT DEFAULT '',
      instructions TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS playoff_sent_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      playoff_type TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS screenshot_hashes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id INTEGER NOT NULL,
      participant_id INTEGER DEFAULT NULL,
      sha256 TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_screenshot_hashes_sha256
    ON screenshot_hashes(sha256);

    CREATE TABLE IF NOT EXISTS group_moderation_warnings (
      telegram_id TEXT PRIMARY KEY,
      username TEXT DEFAULT NULL,
      first_name TEXT DEFAULT '',
      warn_count INTEGER NOT NULL DEFAULT 0,
      last_reason TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ai_channel_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      draft_type TEXT NOT NULL, -- 'motw' | 'round_recap' | 'press_conference'
      league_id INTEGER DEFAULT NULL,
      round INTEGER DEFAULT NULL,
      title TEXT DEFAULT '',
      post_html TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'published' | 'cancelled'
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      published_at DATETIME DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS season_passes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT DEFAULT NULL,
      username TEXT DEFAULT NULL,
      season_key TEXT NOT NULL DEFAULT '2-mavsum',
      source TEXT NOT NULL DEFAULT 'paid', -- 'paid' | 'champion_free' | 'admin_grant'
      amount INTEGER NOT NULL DEFAULT 25000,
      used_league_id INTEGER DEFAULT NULL,
      used_participant_id INTEGER DEFAULT NULL,
      granted_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS pending_celebrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL,
      tournament_type TEXT NOT NULL, -- 'UCL' | 'CHALLENGE'
      season TEXT NOT NULL,
      club_name TEXT NOT NULL,
      club_code TEXT DEFAULT '',
      username TEXT DEFAULT '',
      seen_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(telegram_id, tournament_type, season)
    );

    CREATE TABLE IF NOT EXISTS playoff_rounds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tournament_type TEXT NOT NULL, -- 'UCL' | 'CHALLENGE'
      season TEXT NOT NULL,
      round_key TEXT NOT NULL, -- 'R16' | 'QF' | 'SF' | 'F'
      status TEXT NOT NULL DEFAULT 'locked', -- 'locked' | 'open' | 'completed'
      deadline_at DATETIME DEFAULT NULL,
      started_at DATETIME DEFAULT NULL,
      completed_at DATETIME DEFAULT NULL,
      UNIQUE(tournament_type, season, round_key)
    );
  `);

  // Safe additive column migrations for existing databases
  try {
    addColumnIfMissing('leagues', 'code', "TEXT DEFAULT 'A'");
    addColumnIfMissing('leagues', 'registration_open', 'INTEGER NOT NULL DEFAULT 1');
    addColumnIfMissing('leagues', 'paid_entry_enabled', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('leagues', 'match_duration', 'INTEGER NOT NULL DEFAULT 10');
    addColumnIfMissing('leagues', 'round_deadline_at', 'TEXT DEFAULT NULL');
    addColumnIfMissing('leagues', 'round_locks_json', "TEXT DEFAULT '{}'");
    addColumnIfMissing('leagues', 'round_completed', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('leagues', 'entry_fee_uzs', 'INTEGER NOT NULL DEFAULT 20000');
    addColumnIfMissing('leagues', 'entry_fee_kgs', 'INTEGER NOT NULL DEFAULT 150');
    addColumnIfMissing('leagues', 'uzs_card_number', "TEXT DEFAULT ''");
    addColumnIfMissing('leagues', 'uzs_card_owner', "TEXT DEFAULT ''");
    addColumnIfMissing('leagues', 'kgs_card_number', "TEXT DEFAULT ''");
    addColumnIfMissing('leagues', 'kgs_card_owner', "TEXT DEFAULT ''");

    addColumnIfMissing('participants', 'club_id', 'TEXT DEFAULT NULL');
    addColumnIfMissing('participants', 'vip_type', "TEXT NOT NULL DEFAULT 'none'");
    addColumnIfMissing('participants', 'vip_expires_at', 'DATETIME DEFAULT NULL');
    addColumnIfMissing('participants', 'tech_losses', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'base_played', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'base_won', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'base_drawn', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'base_lost', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'base_gf', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'base_ga', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'base_points', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'penalty_points', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'language', "TEXT NOT NULL DEFAULT 'uz'");
    addColumnIfMissing('participants', 'club_locked', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'vacated_at', 'DATETIME DEFAULT NULL');
    addColumnIfMissing('participants', 'ucl_direct_qualified', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('participants', 'trust_score', 'INTEGER NOT NULL DEFAULT 100');
    addColumnIfMissing('participants', 'missed_rounds_streak', 'INTEGER NOT NULL DEFAULT 0');

    addColumnIfMissing('bot_users', 'language', "TEXT NOT NULL DEFAULT 'uz'");

    addColumnIfMissing('payment_requests', 'club_id', 'TEXT DEFAULT NULL');
    addColumnIfMissing('payment_requests', 'request_type', "TEXT NOT NULL DEFAULT 'entry'");

    addColumnIfMissing('matches', 'home_postpone_req', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('matches', 'away_postpone_req', 'INTEGER NOT NULL DEFAULT 0');
    addColumnIfMissing('ai_daily_reports', 'admin_msg_ids_json', "TEXT DEFAULT '[]'");
    addColumnIfMissing('matches', 'reminded16_at', 'TEXT DEFAULT NULL');
    addColumnIfMissing('matches', 'reminded18_at', 'TEXT DEFAULT NULL');
    addColumnIfMissing('matches', 'reminded21_at', 'TEXT DEFAULT NULL');
    addColumnIfMissing('matches', 'proposed_time', 'TEXT DEFAULT NULL');
    addColumnIfMissing('matches', 'proposed_by_participant_id', 'INTEGER DEFAULT NULL');
    addColumnIfMissing('matches', 'agreed_time', 'TEXT DEFAULT NULL');
    addColumnIfMissing('matches', 'agreed_at', 'DATETIME DEFAULT NULL');
    addColumnIfMissing('matches', 'reminded_agreed_at', 'TEXT DEFAULT NULL');
    addColumnIfMissing('puskas_goals', 'ai_rating', 'TEXT DEFAULT NULL');
    addColumnIfMissing('puskas_goals', 'ai_comment', 'TEXT DEFAULT NULL');
    addColumnIfMissing('puskas_goals', 'ai_is_valid', 'INTEGER DEFAULT NULL');
    addColumnIfMissing('support_tickets', 'admin_msg_ids_json', "TEXT DEFAULT '[]'");
    addColumnIfMissing('support_tickets', 'media_file_id', "TEXT DEFAULT ''");
    addColumnIfMissing('support_tickets', 'media_type', "TEXT DEFAULT ''");
    addColumnIfMissing('support_tickets', 'detected_lang', "TEXT DEFAULT 'uz'");
    addColumnIfMissing('support_tickets', 'translated_uz', "TEXT DEFAULT ''");
    addColumnIfMissing('playoff_sent_messages', 'match_key', "TEXT DEFAULT ''");
  } catch (err) {
    console.warn('Database column migration warning:', err.message);
  }

  // Backfill club_id for any existing participants whose club_name matches catalog
  try {
    const missingClubIds = db.prepare(
      "SELECT id, league_id, club_name FROM participants WHERE status = 'active' AND (club_id IS NULL OR club_id = '') AND club_name IS NOT NULL AND club_name != ''"
    ).all();
    const updClub = db.prepare('UPDATE participants SET club_id = ?, club_badge_color = ? WHERE id = ?');
    for (const row of missingClubIds) {
      const matched = resolveClub(null, row.club_name);
      if (matched) {
        const conflict = db.prepare(`
          SELECT p.id FROM participants p
          JOIN leagues l ON p.league_id = l.id
          WHERE p.status = 'active' AND l.status != 'completed' AND p.club_id = ? AND p.id != ?
        `).get(matched.id, row.id);
        if (!conflict) {
          updClub.run(matched.id, matched.color, row.id);
        }
      }
    }
  } catch (err) {
    console.warn('Club backfill warning:', err.message);
  }

  // Enforce GLOBAL unique active club across all leagues (withdrawn & removed do NOT lock clubs)
  try {
    db.exec(`
      DROP INDEX IF EXISTS idx_unique_league_club;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_global_active_club
      ON participants(club_id)
      WHERE status = 'active' AND club_id IS NOT NULL AND club_id != '';
    `);
  } catch (err) {
    console.warn('Global unique club index warning:', err.message);
  }

  // Ensure all 4 divisions (A, B, C, D) exist as active/registration leagues
  ensureFourLeagues();
}

function ensureFourLeagues() {
  // Normalize first existing active league to code 'A' if missing code
  const existingLeagues = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id ASC").all();

  if (existingLeagues.length > 0) {
    const first = existingLeagues[0];
    if (!first.code || !['A', 'B', 'C', 'D'].includes(String(first.code).toUpperCase())) {
      db.prepare("UPDATE leagues SET code = 'A', unique_clubs = 1, participant_limit = CASE WHEN participant_limit < 14 THEN 14 ELSE participant_limit END WHERE id = ?").run(first.id);
    }
  }

  const seasonRef = existingLeagues[0]?.season || '1-Mavsum (2026)';
  const baseDeadline = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  for (const div of DEFAULT_DIVISIONS) {
    // Check ANY existing league for this division code (including 'completed') so a finished league
    // like B Liga never accidentally spawns an empty 0/10 duplicate row on restart!
    const found = db.prepare(
      "SELECT id FROM leagues WHERE UPPER(COALESCE(code, '')) = ? ORDER BY id DESC LIMIT 1"
    ).get(div.code);

    if (!found) {
      db.prepare(`
        INSERT INTO leagues (
          code, name, season, participant_limit, unique_clubs, rules,
          status, current_round, total_rounds, registration_open, paid_entry_enabled,
          match_duration, round_deadline_at
        ) VALUES (?, ?, ?, ?, 1, ?, ?, 1, 1, 1, 0, 10, ?)
      `).run(
        div.code,
        `eFootball ${div.name}`,
        seasonRef,
        div.limit,
        DEFAULT_LEAGUE_RULES,
        div.status,
        div.code === 'A' ? baseDeadline : null
      );
    }
  }
  // Seed global rules_text in system_settings if missing/blank or still on an older unmodified default
  let rulesUpgraded = false;
  const existingRulesRow = db.prepare("SELECT value FROM system_settings WHERE key = 'rules_text'").get();
  const existingRulesStr = String(existingRulesRow?.value || '').trim();
  const isLegacyUnmodifiedDefault = (
    !existingRulesStr.includes("Ko'chma nishon qoidasi") && (
      existingRulesStr.includes("Chempionlar Ligasi g'olibiga — 1 mavsum bepul VIP, Chellenj Liga g'olibiga — Yarim mavsum bepul VIP beriladi.") ||
      (existingRulesStr.includes("EFOOTBALL SUPERLIGA — RASMIY REGLAMENT") && existingRulesStr.includes("6. OCHKO TIZIMI VA YAKUNIY QOIDALAR"))
    )
  ) || existingRulesStr.includes("VIP imkoniyatlari (10 000 so'm / yarim mavsum");
  if (!existingRulesStr || isLegacyUnmodifiedDefault) {
    db.prepare(`
      INSERT INTO system_settings (key, value) VALUES ('rules_text', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(DEFAULT_LEAGUE_RULES);
    if (isLegacyUnmodifiedDefault) {
      db.prepare("UPDATE leagues SET rules = ?, updated_at = CURRENT_TIMESTAMP WHERE status != 'completed'").run(DEFAULT_LEAGUE_RULES);
      rulesUpgraded = true;
    }
  }
  const activeRulesVal = getRulesText();
  db.prepare("UPDATE leagues SET rules = ? WHERE status != 'completed' AND (rules IS NULL OR TRIM(rules) = '')").run(activeRulesVal);
  return { rulesUpgraded };
}

function normalizeDbLang(lang) {
  const s = String(lang || '').trim().toLowerCase();
  if (s === 'pt' || s.startsWith('pt-') || s.startsWith('pt_')) return 'pt';
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  return 'uz';
}

function getRulesText(lang = 'uz') {
  const norm = normalizeDbLang(lang);
  try {
    if (norm === 'pt') {
      const rowPt = db.prepare("SELECT value FROM system_settings WHERE key = 'rules_text_pt'").get();
      if (rowPt && String(rowPt.value || '').trim()) {
        return String(rowPt.value);
      }
      return DEFAULT_LEAGUE_RULES_PT;
    }
    if (norm === 'en') {
      const rowEn = db.prepare("SELECT value FROM system_settings WHERE key = 'rules_text_en'").get();
      if (rowEn && String(rowEn.value || '').trim()) {
        return String(rowEn.value);
      }
      return DEFAULT_LEAGUE_RULES_EN;
    }
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'rules_text'").get();
    if (row && String(row.value || '').trim()) {
      return String(row.value);
    }
    const leagueA = db.prepare(
      "SELECT rules FROM leagues WHERE UPPER(COALESCE(code, 'A')) = 'A' AND rules IS NOT NULL AND TRIM(rules) != '' ORDER BY id DESC LIMIT 1"
    ).get();
    if (leagueA && String(leagueA.rules || '').trim()) {
      return String(leagueA.rules);
    }
  } catch (e) { }
  if (norm === 'pt') return DEFAULT_LEAGUE_RULES_PT;
  if (norm === 'en') return DEFAULT_LEAGUE_RULES_EN;
  return DEFAULT_LEAGUE_RULES;
}

function setRulesText(rawText) {
  const cleanText = String(rawText ?? '').trim() || DEFAULT_LEAGUE_RULES;
  const saveTx = db.transaction(() => {
    db.prepare(`
      INSERT INTO system_settings (key, value) VALUES ('rules_text', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(cleanText);
    db.prepare(`
      UPDATE leagues
      SET rules = ?, updated_at = CURRENT_TIMESTAMP
      WHERE status != 'completed'
    `).run(cleanText);
  });
  saveTx();
  return cleanText;
}

function upsertBotUser(tgUser) {
  if (!tgUser || tgUser.id === undefined || tgUser.id === null) return false;
  const tgId = String(tgUser.id).trim();
  if (!/^\d+$/.test(tgId)) return false;

  const cleanUsername = tgUser.username ? String(tgUser.username).trim().replace(/^@+/, '') : null;
  const cleanFirstName = tgUser.first_name ? String(tgUser.first_name).trim().slice(0, 64) : null;

  db.prepare(`
    INSERT INTO bot_users (telegram_id, username, first_name, is_blocked, created_at, last_seen_at)
    VALUES (?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username = COALESCE(excluded.username, bot_users.username),
      first_name = COALESCE(NULLIF(excluded.first_name, ''), bot_users.first_name),
      is_blocked = 0,
      last_seen_at = CURRENT_TIMESTAMP
  `).run(tgId, cleanUsername, cleanFirstName);
  return true;
}

function markBotUserBlocked(telegramId) {
  const tgId = String(telegramId || '').trim();
  if (!/^\d+$/.test(tgId)) return false;
  db.prepare(`
    INSERT INTO bot_users (telegram_id, is_blocked, created_at, last_seen_at)
    VALUES (?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(telegram_id) DO UPDATE SET
      is_blocked = 1
  `).run(tgId);
  return true;
}

function backfillBotUsersFromParticipants() {
  try {
    const rows = db.prepare(`
      SELECT telegram_id, username, first_name, registered_at
      FROM participants
      WHERE telegram_id IS NOT NULL AND TRIM(telegram_id) != ''
      ORDER BY id DESC
    `).all();

    let inserted = 0;
    const insertStmt = db.prepare(`
      INSERT OR IGNORE INTO bot_users (telegram_id, username, first_name, is_blocked, created_at, last_seen_at)
      VALUES (?, ?, ?, 0, COALESCE(?, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP)
    `);

    const tx = db.transaction(() => {
      const seen = new Set();
      for (const r of rows) {
        const tgId = String(r.telegram_id || '').trim();
        if (!/^\d+$/.test(tgId) || seen.has(tgId)) continue;
        seen.add(tgId);
        const cleanU = r.username ? String(r.username).trim().replace(/^@+/, '') : null;
        const cleanFn = r.first_name ? String(r.first_name).trim().slice(0, 64) : null;
        const info = insertStmt.run(tgId, cleanU, cleanFn, r.registered_at || null);
        if (info.changes > 0) inserted += 1;
      }
    });
    tx();
    return inserted;
  } catch (err) {
    console.warn('bot_users backfill xatoligi:', err.message);
    return 0;
  }
}

function hasBotUser(telegramId) {
  const tgId = String(telegramId || '').trim();
  if (!/^\d+$/.test(tgId)) return false;
  try {
    const row = db.prepare('SELECT telegram_id FROM bot_users WHERE telegram_id = ? LIMIT 1').get(tgId);
    return Boolean(row);
  } catch (e) {
    return false;
  }
}

function getUserLanguage(telegramId) {
  const tgId = String(telegramId || '').trim();
  if (!/^\d+$/.test(tgId)) return 'uz';
  try {
    const bu = db.prepare('SELECT language FROM bot_users WHERE telegram_id = ? LIMIT 1').get(tgId);
    if (bu && bu.language) {
      return normalizeDbLang(bu.language);
    }
    const p = db.prepare("SELECT language FROM participants WHERE telegram_id = ? AND status != 'removed' ORDER BY id DESC LIMIT 1").get(tgId);
    if (p && p.language) {
      return normalizeDbLang(p.language);
    }
  } catch (e) { }
  return 'uz';
}

function setUserLanguage(telegramId, lang) {
  const tgId = String(telegramId || '').trim();
  const safeLang = normalizeDbLang(lang);
  if (!/^\d+$/.test(tgId)) return safeLang;
  try {
    const tx = db.transaction(() => {
      db.prepare(`
        INSERT INTO bot_users (telegram_id, language, is_blocked, created_at, last_seen_at)
        VALUES (?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ON CONFLICT(telegram_id) DO UPDATE SET
          language = excluded.language,
          last_seen_at = CURRENT_TIMESTAMP
      `).run(tgId, safeLang);
      db.prepare('UPDATE participants SET language = ? WHERE telegram_id = ?').run(safeLang, tgId);
    });
    tx();
  } catch (e) {
    console.warn('setUserLanguage warning:', e.message);
  }
  return safeLang;
}

function getSystemSetting(key, fallback = null) {
  try {
    const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key);
    return row !== undefined ? row.value : fallback;
  } catch (e) {
    return fallback;
  }
}

function setSystemSetting(key, value) {
  db.prepare(`
    INSERT INTO system_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(String(key), value === null || value === undefined ? '' : String(value));
}

function getWaitingRoomLimit() {
  const envDefault = parseInt(process.env.WAITING_ROOM_LIMIT, 10) || 50;
  const raw = getSystemSetting('waiting_room_limit', null);
  const parsed = parseInt(raw, 10);
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000) return parsed;
  return envDefault;
}

function setWaitingRoomLimit(limitVal) {
  const parsed = Math.min(Math.max(parseInt(limitVal, 10) || 50, 1), 1000);
  setSystemSetting('waiting_room_limit', String(parsed));
  return parsed;
}

function getNotificationSettings() {
  try {
    const r1 = db.prepare("SELECT value FROM system_settings WHERE key = 'notif_reminders_enabled'").get();
    const r2 = db.prepare("SELECT value FROM system_settings WHERE key = 'notif_events_enabled'").get();
    const r3 = db.prepare("SELECT value FROM system_settings WHERE key = 'group_moderation_enabled'").get();
    return {
      reminders_enabled: r1 ? String(r1.value) !== '0' : true,
      events_enabled: r2 ? String(r2.value) !== '0' : true,
      group_moderation_enabled: r3 ? String(r3.value) !== '0' : true
    };
  } catch (e) {
    return { reminders_enabled: true, events_enabled: true, group_moderation_enabled: true };
  }
}

function setNotificationSettings({ reminders_enabled, events_enabled, group_moderation_enabled } = {}) {
  const cur = getNotificationSettings();
  const nextRem = typeof reminders_enabled === 'boolean' ? reminders_enabled : cur.reminders_enabled;
  const nextEvt = typeof events_enabled === 'boolean' ? events_enabled : cur.events_enabled;
  const nextMod = typeof group_moderation_enabled === 'boolean' ? group_moderation_enabled : cur.group_moderation_enabled;

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO system_settings (key, value) VALUES ('notif_reminders_enabled', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(nextRem ? '1' : '0');
    db.prepare(`
      INSERT INTO system_settings (key, value) VALUES ('notif_events_enabled', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(nextEvt ? '1' : '0');
    db.prepare(`
      INSERT INTO system_settings (key, value) VALUES ('group_moderation_enabled', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(nextMod ? '1' : '0');
  });
  tx();
  return { reminders_enabled: nextRem, events_enabled: nextEvt, group_moderation_enabled: nextMod };
}

function getSnowEnabled(dbRef = null) {
  const database = dbRef || db;
  try {
    const row = database.prepare("SELECT value FROM system_settings WHERE key = 'snow_enabled'").get();
    if (!row || row.value === null || row.value === undefined || String(row.value).trim() === '') {
      return true; // Default ON ('1')
    }
    const val = String(row.value).trim().toLowerCase();
    return !(val === '0' || val === 'false' || val === 'off');
  } catch (e) {
    return true;
  }
}

function setSnowEnabled(enabled, dbRef = null) {
  const database = dbRef || db;
  const val = enabled ? '1' : '0';
  database.prepare(`
    INSERT INTO system_settings (key, value) VALUES ('snow_enabled', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(val);
  return Boolean(enabled);
}

function getGroupModerationEnabled() {
  return getNotificationSettings().group_moderation_enabled;
}

function setGroupModerationEnabled(enabled) {
  return setNotificationSettings({ group_moderation_enabled: Boolean(enabled) }).group_moderation_enabled;
}

function logSystemError(source = 'backend', routeOrView = '', message = '', stackPreview = '') {
  try {
    const cleanSource = ['frontend', 'backend', 'bot'].includes(String(source)) ? String(source) : 'backend';
    const cleanRoute = String(routeOrView || '').trim().slice(0, 180);
    const cleanMsg = String(message || 'Unknown error').trim().slice(0, 600);
    const cleanStack = String(stackPreview || '').trim().slice(0, 1200);
    if (!cleanMsg) return false;

    db.prepare(`
      INSERT INTO system_error_logs (source, route_or_view, message, stack_preview, created_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    `).run(cleanSource, cleanRoute, cleanMsg, cleanStack);

    // Keep table compact (cap to 500 newest rows)
    db.prepare(`
      DELETE FROM system_error_logs
      WHERE id NOT IN (SELECT id FROM system_error_logs ORDER BY id DESC LIMIT 500)
    `).run();
    return true;
  } catch (e) {
    return false;
  }
}

function getTashkentDateKeyDb(now = new Date()) {
  const shifted = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function pruneOldCommunityMessages(daysToKeep = 14) {
  try {
    const cutoff = getTashkentDateKeyDb(new Date(Date.now() - daysToKeep * 24 * 60 * 60 * 1000));
    db.prepare('DELETE FROM community_messages WHERE date_key < ?').run(cutoff);
    // Hard safety cap of 2000 rows so Neon/SQLite never bloat
    db.prepare(`
      DELETE FROM community_messages
      WHERE id NOT IN (SELECT id FROM community_messages ORDER BY id DESC LIMIT 2000)
    `).run();
    return true;
  } catch (e) {
    return false;
  }
}

function logCommunityMessage({ chatId, chatType = 'group', chatTitle = '', senderName = '', text = '', dateKey = null }) {
  try {
    const cleanText = String(text || '').trim().slice(0, 2000);
    if (!cleanText || !chatId) return false;
    const safeType = chatType === 'channel' ? 'channel' : 'group';
    const dKey = dateKey || getTashkentDateKeyDb();
    db.prepare(`
      INSERT INTO community_messages (chat_id, chat_type, chat_title, sender_name, text, date_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `).run(
      String(chatId).trim(),
      safeType,
      String(chatTitle || '').trim().slice(0, 120),
      String(senderName || '').trim().slice(0, 100),
      cleanText,
      dKey
    );
    pruneOldCommunityMessages(14);
    return true;
  } catch (e) {
    return false;
  }
}

function stripVipPricesForStorage(text = '') {
  return String(text || '')
    .replace(/(10[\s\u00A0,.]?000|20[\s\u00A0,.]?000|29[\s\u00A0,.]?000|49[\s\u00A0,.]?000)\s*(so['’`]?m|som|uzs|kgs|руб)/gi, '(admin orqali)')
    .trim();
}

function listAiSkills({ activeOnly = false, dbRef = null } = {}) {
  const database = dbRef || db;
  try {
    const sql = activeOnly
      ? 'SELECT * FROM ai_skills WHERE is_active = 1 ORDER BY id ASC'
      : 'SELECT * FROM ai_skills ORDER BY id DESC';
    return database.prepare(sql).all();
  } catch (e) {
    return [];
  }
}

function addAiSkill({ name = '', triggerHint = '', instructions = '', createdBy = '', dbRef = null } = {}) {
  const database = dbRef || db;
  const cleanName = stripVipPricesForStorage(name).slice(0, 100);
  const cleanTrigger = stripVipPricesForStorage(triggerHint).slice(0, 200);
  const cleanInst = stripVipPricesForStorage(instructions).slice(0, 2000);
  if (cleanName.length < 2 || cleanInst.length < 6) {
    throw new Error("Skill nomi (kamida 2 belgi) va ko'rsatmasi (kamida 6 belgi) kiritilishi shart.");
  }
  const info = database.prepare(`
    INSERT INTO ai_skills (name, trigger_hint, instructions, is_active, created_by, created_at)
    VALUES (?, ?, ?, 1, ?, CURRENT_TIMESTAMP)
  `).run(cleanName, cleanTrigger, cleanInst, String(createdBy || '').trim().slice(0, 60));
  return database.prepare('SELECT * FROM ai_skills WHERE id = ?').get(info.lastInsertRowid);
}

function toggleAiSkill(skillId, isActive, dbRef = null) {
  const database = dbRef || db;
  const id = parseInt(skillId, 10);
  if (!Number.isFinite(id) || id <= 0) return null;
  const val = isActive ? 1 : 0;
  const info = database.prepare('UPDATE ai_skills SET is_active = ? WHERE id = ?').run(val, id);
  if (info.changes === 0) return null;
  return database.prepare('SELECT * FROM ai_skills WHERE id = ?').get(id);
}

function deleteAiSkill(skillId, dbRef = null) {
  const database = dbRef || db;
  const id = parseInt(skillId, 10);
  if (!Number.isFinite(id) || id <= 0) return false;
  const info = database.prepare('DELETE FROM ai_skills WHERE id = ?').run(id);
  return info.changes > 0;
}

function getChannelStyleProfile(dbRef = null) {
  const database = dbRef || db;
  try {
    const row = database.prepare("SELECT value FROM system_settings WHERE key = 'ai_channel_style_profile'").get();
    return row && row.value ? String(row.value).trim() : '';
  } catch (e) {
    return '';
  }
}

function saveChannelStyleProfile(profileText = '', dbRef = null) {
  const database = dbRef || db;
  const clean = stripVipPricesForStorage(profileText).slice(0, 1200);
  if (!clean) return '';
  database.prepare(`
    INSERT INTO system_settings (key, value) VALUES ('ai_channel_style_profile', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(clean);
  return clean;
}

function restoreCompletedLeagueParticipants(dbRef = null) {
  const database = dbRef || db;
  let restoredParticipants = 0;
  let removedEmptyDuplicates = 0;
  const restoredLeagues = [];

  try {
    // 1. Clean any accidentally auto-spawned empty duplicate rows for divisions that already have a completed same-season league
    const codes = ['A', 'B', 'C', 'D'];
    const fallbackLeagueA = database.prepare("SELECT id FROM leagues WHERE UPPER(COALESCE(code, 'A')) = 'A' ORDER BY id DESC LIMIT 1").get();
    for (const code of codes) {
      const rows = database.prepare(
        "SELECT * FROM leagues WHERE UPPER(COALESCE(code, 'A')) = ? ORDER BY id DESC"
      ).all(code);
      if (rows.length < 2) continue;

      const latest = rows[0];
      const completedWithData = rows.find(r => {
        if (r.id === latest.id || r.status !== 'completed') return false;
        const pCnt = database.prepare('SELECT COUNT(*) as c FROM participants WHERE league_id = ?').get(r.id).c;
        return pCnt > 0;
      });

      if (latest.status !== 'completed' && completedWithData && String(latest.season || '') === String(completedWithData.season || '')) {
        const mCnt = database.prepare('SELECT COUNT(*) as c FROM matches WHERE league_id = ?').get(latest.id).c;
        const completedMatchesCnt = database.prepare('SELECT COUNT(*) as c FROM matches WHERE league_id = ?').get(completedWithData.id).c;
        if (mCnt === 0 && completedMatchesCnt > 0) {
          const dupParts = database.prepare('SELECT id, telegram_id FROM participants WHERE league_id = ?').all(latest.id);
          const allExistInCompleted = dupParts.every(dp => {
            const found = database.prepare(
              'SELECT id FROM participants WHERE league_id = ? AND telegram_id = ? LIMIT 1'
            ).get(completedWithData.id, dp.telegram_id);
            return Boolean(found);
          });
          if (dupParts.length === 0 || allExistInCompleted) {
            if (fallbackLeagueA && fallbackLeagueA.id !== latest.id) {
              try { database.prepare('UPDATE payment_requests SET league_id = ? WHERE league_id = ?').run(fallbackLeagueA.id, latest.id); } catch (e) {}
            }
            // Remove duplicate participant rows first so club_id unlocks cleanly for restoring the completed league's real rows
            database.prepare('DELETE FROM participants WHERE league_id = ?').run(latest.id);
            database.prepare('DELETE FROM leagues WHERE id = ?').run(latest.id);
            removedEmptyDuplicates += 1;
          }
        }
      }
    }

    // 2. Restore `status = 'archived'` participants -> `status = 'active'` ONLY on latest completed divisions (e.g. B Liga 10 players)
    const latestCompleted = database.prepare(`
      SELECT l.*
      FROM leagues l
      WHERE l.status = 'completed'
        AND l.id IN (SELECT MAX(id) FROM leagues GROUP BY UPPER(COALESCE(code, 'A')))
    `).all();

    const updExact = database.prepare("UPDATE participants SET status = 'active' WHERE id = ?");

    for (const lg of latestCompleted) {
      const archivedRows = database.prepare(
        "SELECT id, player_name FROM participants WHERE league_id = ? AND status = 'archived'"
      ).all(lg.id);
      if (archivedRows.length === 0) continue;

      let leagueRestored = 0;
      for (const p of archivedRows) {
        try {
          updExact.run(p.id);
          leagueRestored += 1;
        } catch (err) {
          if (String(err.message || '').includes('UNIQUE constraint failed')) {
            try {
              database.prepare("UPDATE participants SET status = 'active', club_id = NULL WHERE id = ?").run(p.id);
              leagueRestored += 1;
            } catch (e2) {}
          }
        }
      }

      if (leagueRestored > 0) {
        restoredParticipants += leagueRestored;
        restoredLeagues.push(`${String(lg.code || 'A').toUpperCase()} Liga (${leagueRestored})`);
      }
    }
  } catch (err) {
    console.warn('[DB] restoreCompletedLeagueParticipants warning:', err.message);
  }

  return {
    restoredParticipants,
    removedEmptyDuplicates,
    restoredLeagues,
    changed: restoredParticipants > 0 || removedEmptyDuplicates > 0
  };
}

function pruneOldSupportChatLogs(days = 14, dbRef = null) {
  const database = dbRef || db;
  try {
    const safeDays = Math.max(1, Math.min(90, Number(days) || 14));
    database.prepare(`
      DELETE FROM support_chat_logs
      WHERE created_at < datetime('now', '-' || ? || ' days')
    `).run(safeDays);
    database.prepare(`
      DELETE FROM support_chat_logs
      WHERE id NOT IN (SELECT id FROM support_chat_logs ORDER BY id DESC LIMIT 3000)
    `).run();
    return true;
  } catch (e) {
    return false;
  }
}

function logSupportChatMessage({
  telegramId,
  username = '',
  playerName = '',
  role = 'user',
  messageType = 'text',
  text = '',
  translatedUz = '',
  mediaFileId = '',
  dbRef = null
} = {}) {
  const database = dbRef || db;
  try {
    const tgId = String(telegramId || '').trim();
    if (!tgId) return null;
    const safeRole = role === 'assistant' ? 'assistant' : 'user';
    const safeType = ['voice', 'photo'].includes(String(messageType || '').toLowerCase())
      ? String(messageType).toLowerCase()
      : 'text';
    const cleanUsername = String(username || '').trim().replace(/^@+/, '').slice(0, 80);
    const cleanPlayer = String(playerName || '').trim().slice(0, 100);
    const cleanText = stripVipPricesForStorage(String(text || '')).slice(0, 2000);
    const cleanTrans = stripVipPricesForStorage(String(translatedUz || '')).slice(0, 2000);
    const cleanMedia = String(mediaFileId || '').trim().slice(0, 300);

    if (!cleanText && !cleanTrans && !cleanMedia) return null;

    const info = database.prepare(`
      INSERT INTO support_chat_logs (
        telegram_id, username, player_name, role, message_type,
        text, translated_uz, media_file_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `).run(
      tgId,
      cleanUsername,
      cleanPlayer,
      safeRole,
      safeType,
      cleanText,
      cleanTrans,
      cleanMedia
    );
    return database.prepare('SELECT * FROM support_chat_logs WHERE id = ?').get(info.lastInsertRowid) || null;
  } catch (e) {
    return null;
  }
}

function updateSupportChatLogTranslation(logId, { text = null, translatedUz = null, dbRef = null } = {}) {
  const database = dbRef || db;
  try {
    const id = parseInt(logId, 10);
    if (!Number.isFinite(id) || id <= 0) return null;
    const existing = database.prepare('SELECT * FROM support_chat_logs WHERE id = ?').get(id);
    if (!existing) return null;
    const nextText = text !== null && text !== undefined
      ? stripVipPricesForStorage(String(text)).slice(0, 2000)
      : existing.text;
    const nextTrans = translatedUz !== null && translatedUz !== undefined
      ? stripVipPricesForStorage(String(translatedUz)).slice(0, 2000)
      : existing.translated_uz;
    database.prepare('UPDATE support_chat_logs SET text = ?, translated_uz = ? WHERE id = ?')
      .run(nextText, nextTrans, id);
    return database.prepare('SELECT * FROM support_chat_logs WHERE id = ?').get(id) || null;
  } catch (e) {
    return null;
  }
}

function getSupportChatHistory({ telegramId = null, username = null, limit = 20, newestFirst = false, dbRef = null } = {}) {
  const database = dbRef || db;
  try {
    const lim = Math.max(1, Math.min(100, parseInt(limit, 10) || 20));
    let rows = [];
    if (telegramId) {
      rows = database.prepare(`
        SELECT * FROM support_chat_logs
        WHERE telegram_id = ?
        ORDER BY id DESC
        LIMIT ?
      `).all(String(telegramId).trim(), lim);
    } else if (username) {
      const cleanU = String(username).trim().replace(/^@+/, '').toLowerCase();
      rows = database.prepare(`
        SELECT * FROM support_chat_logs
        WHERE LOWER(REPLACE(COALESCE(username, ''), '@', '')) = ?
        ORDER BY id DESC
        LIMIT ?
      `).all(cleanU, lim);
    } else {
      rows = database.prepare(`
        SELECT * FROM support_chat_logs
        ORDER BY id DESC
        LIMIT ?
      `).all(lim);
    }
    return newestFirst ? rows : rows.reverse();
  } catch (e) {
    return [];
  }
}

initSchema();
backfillBotUsersFromParticipants();
pruneOldCommunityMessages(14);
pruneOldSupportChatLogs(14);

db.DEFAULT_LEAGUE_RULES = DEFAULT_LEAGUE_RULES;
db.DEFAULT_LEAGUE_RULES_EN = DEFAULT_LEAGUE_RULES_EN;
db.DEFAULT_LEAGUE_RULES_PT = DEFAULT_LEAGUE_RULES_PT;
db.DEFAULT_DIVISIONS = DEFAULT_DIVISIONS;
db.ensureFourLeagues = ensureFourLeagues;
db.getRulesText = getRulesText;
db.setRulesText = setRulesText;
db.upsertBotUser = upsertBotUser;
db.hasBotUser = hasBotUser;
db.markBotUserBlocked = markBotUserBlocked;
db.backfillBotUsersFromParticipants = backfillBotUsersFromParticipants;
db.getUserLanguage = getUserLanguage;
db.setUserLanguage = setUserLanguage;
db.getSystemSetting = getSystemSetting;
db.setSystemSetting = setSystemSetting;
db.getWaitingRoomLimit = getWaitingRoomLimit;
db.setWaitingRoomLimit = setWaitingRoomLimit;
db.getNotificationSettings = getNotificationSettings;
db.setNotificationSettings = setNotificationSettings;
db.getGroupModerationEnabled = getGroupModerationEnabled;
db.setGroupModerationEnabled = setGroupModerationEnabled;
db.getSnowEnabled = getSnowEnabled;
db.setSnowEnabled = setSnowEnabled;
db.logSystemError = logSystemError;
db.logCommunityMessage = logCommunityMessage;
db.pruneOldCommunityMessages = pruneOldCommunityMessages;
db.logSupportChatMessage = logSupportChatMessage;
db.updateSupportChatLogTranslation = updateSupportChatLogTranslation;
db.getSupportChatHistory = getSupportChatHistory;
db.pruneOldSupportChatLogs = pruneOldSupportChatLogs;
db.listAiSkills = listAiSkills;
db.addAiSkill = addAiSkill;
db.toggleAiSkill = toggleAiSkill;
db.deleteAiSkill = deleteAiSkill;
db.getChannelStyleProfile = getChannelStyleProfile;
db.saveChannelStyleProfile = saveChannelStyleProfile;
const KNOWN_CLUB_CODES = {
  'real madrid': 'RM',
  'borussia dortmund': 'BVB',
  'paris saint-germain': 'PSG',
  'psg': 'PSG',
  'bayern munich': 'BAY',
  'manchester united': 'MU',
  'manchester city': 'MC',
  'ac milan': 'ACM',
  'inter milan': 'INT',
  'atletico madrid': 'ATM',
  'barcelona': 'BAR',
  'fc barcelona': 'BAR',
  'juventus': 'JUV',
  'liverpool': 'LIV',
  'arsenal': 'ARS',
  'chelsea': 'CHE',
  'tottenham hotspur': 'TOT',
  'tottenham': 'TOT',
  'real betis': 'BET',
  'al hilal': 'HIL',
  'al hilol': 'HIL',
  'al nassr': 'NAS',
  'al-nassr': 'NAS',
  'al ittihad': 'ITT',
  'al-ittihad': 'ITT',
  'fc porto': 'POR',
  'sporting cp': 'SCP',
  'psv eindhoven': 'PSV',
  'inter miami': 'MIA',
  'la galaxy': 'LAG',
  'club brugge': 'BRU',
  'okmk': 'OKMK',
  'neftchi': 'NEF',
  'paxtakor': 'PAX',
  'navbahor': 'NAV',
  'nasaf': 'NAS',
  'galatasaray': 'GAL',
  'fenerbahce': 'FEN',
  'besiktas': 'BES',
  'santos': 'SAN'
};

function deriveClubCode(clubName, fallbackId = '') {
  const raw = String(clubName || '').trim();
  if (!raw) {
    return String(fallbackId || 'EFL').replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'EFL';
  }
  const lower = raw.toLowerCase();
  if (KNOWN_CLUB_CODES[lower]) return KNOWN_CLUB_CODES[lower];
  const words = raw
    .replace(/['’`-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
    .filter((w) => w.length > 0 && !['fc', 'ac', 'cf', 'sc', 'fk', 'sk', 'cd', 'as', 'ss'].includes(w.toLowerCase()));
  if (words.length >= 2) {
    return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 3).toUpperCase();
  }
  return raw.replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'EFL';
}

function enqueuePendingCelebration({ telegram_id, tournament_type, season, club_name, club_code, username }, database = db) {
  const tg = String(telegram_id || '').trim();
  const type = String(tournament_type || '').trim().toUpperCase();
  const seasonVal = String(season || '1-Mavsum (2026)').trim();
  const clubVal = String(club_name || '').trim();
  if (!tg || !['UCL', 'CHALLENGE'].includes(type) || !clubVal) return null;

  const codeVal = String(club_code || '').trim().toUpperCase() || deriveClubCode(clubVal);
  const userVal = String(username || '').trim().replace(/^@+/, '');

  try {
    database.prepare(`
      INSERT OR IGNORE INTO pending_celebrations
        (telegram_id, tournament_type, season, club_name, club_code, username)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tg, type, seasonVal, clubVal, codeVal, userVal);

    return database.prepare(`
      SELECT id, telegram_id, tournament_type, season, club_name, club_code, username, seen_at, created_at
      FROM pending_celebrations
      WHERE telegram_id = ? AND tournament_type = ? AND season = ?
      LIMIT 1
    `).get(tg, type, seasonVal) || null;
  } catch (err) {
    console.warn('[DB] enqueuePendingCelebration warning:', err.message);
    return null;
  }
}

function getPendingCelebrations(telegramId, database = db) {
  const tg = String(telegramId || '').trim();
  if (!tg) return [];
  try {
    return database.prepare(`
      SELECT id, tournament_type, season, club_name, club_code, username, created_at
      FROM pending_celebrations
      WHERE telegram_id = ? AND seen_at IS NULL
      ORDER BY id DESC
    `).all(tg);
  } catch (err) {
    return [];
  }
}

function ackPendingCelebration(id, telegramId, database = db) {
  const numId = parseInt(id, 10);
  const tg = String(telegramId || '').trim();
  if (!Number.isFinite(numId) || numId <= 0 || !tg) return { updated: false };
  try {
    const info = database.prepare(`
      UPDATE pending_celebrations
      SET seen_at = CURRENT_TIMESTAMP
      WHERE id = ? AND telegram_id = ? AND seen_at IS NULL
    `).run(numId, tg);
    return { updated: info.changes > 0 };
  } catch (err) {
    return { updated: false };
  }
}

function ensurePlayoffRoundsForActiveBrackets(database = db) {
  let created = 0;
  try {
    const brackets = database.prepare('SELECT type, season, status, bracket_json FROM playoff_brackets').all();
    const roundKeys = ['R16', 'QF', 'SF', 'F'];
    const checkCountStmt = database.prepare(
      'SELECT COUNT(*) AS cnt FROM playoff_rounds WHERE tournament_type = ? AND season = ?'
    );
    const insertStmt = database.prepare(`
      INSERT OR IGNORE INTO playoff_rounds
        (tournament_type, season, round_key, status, deadline_at, started_at, completed_at)
      VALUES (?, ?, ?, 'open', NULL, CURRENT_TIMESTAMP, NULL)
    `);

    for (const b of brackets) {
      const type = String(b.type || '').toUpperCase();
      if (type !== 'UCL' && type !== 'CHALLENGE') continue;
      const season = String(b.season || '1-Mavsum (2026)').trim();
      const existingCount = Number(checkCountStmt.get(type, season)?.cnt || 0);
      if (existingCount >= 4) continue;

      // Current active season brackets already have pairings up to Final: keep all 4 stages OPEN on migration!
      let hasPairings = false;
      try {
        const parsed = JSON.parse(b.bracket_json || '{}');
        const matches = Object.values(parsed.matches || {});
        hasPairings = matches.some((m) => m && ((m.home && !m.home.is_tbd) || (m.away && !m.away.is_tbd)));
      } catch (e) {}

      if (hasPairings || existingCount > 0) {
        for (const rk of roundKeys) {
          const info = insertStmt.run(type, season, rk);
          if (info.changes > 0) created += 1;
        }
      }
    }
  } catch (err) {
    console.warn('[DB] ensurePlayoffRoundsForActiveBrackets warning:', err.message);
  }
  return created;
}

// Run safe non-locking migration for existing active playoff brackets on startup
ensurePlayoffRoundsForActiveBrackets(db);

db.restoreCompletedLeagueParticipants = restoreCompletedLeagueParticipants;
db.deriveClubCode = deriveClubCode;
db.enqueuePendingCelebration = enqueuePendingCelebration;
db.getPendingCelebrations = getPendingCelebrations;
db.ackPendingCelebration = ackPendingCelebration;
db.ensurePlayoffRoundsForActiveBrackets = ensurePlayoffRoundsForActiveBrackets;

module.exports = db;
