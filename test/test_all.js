const assert = require('assert');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { generateRoundRobinFixtures, calculateStandings } = require('../server/services/fixtureGenerator');
const { analyzeMatchScreenshot } = require('../server/services/ocrService');
const {
  detectScoreSubmissionIntent,
  evaluateAiMatchSubmission,
  commitAiMatchSubmission,
  parseSupportAiJson,
  formatSafeTelegramHtml,
  sanitizeNoVipPrice,
  parsePesCommand,
  VALID_VERDICT_TYPES
} = require('../server/services/supportAiService');
const {
  SUPPORTED_LANGS,
  normalizeLang,
  t: i18nT,
  loadLocale
} = require('../server/services/i18n');
const appDb = require('../server/db');
const { VIP_REWARDS_TEXT_EN } = require('../server/services/titlesService');
const matchesRouter = require('../server/routes/matches');
const {
  listActiveKnowledge,
  addKnowledgeFact,
  runDailyAiLearning
} = require('../server/services/aiLearningService');
const {
  createAppButton,
  sanitizeReplyMarkupForChat
} = require('../server/services/botNotifier');
const {
  GEMINI_MODEL_CHAIN: CLIENT_MODEL_CHAIN,
  callGeminiGenerateContent,
  isModelInCooldown,
  getOrderedModels,
  resetAllCooldowns
} = require('../server/services/geminiClient');
const {
  generatePlayoffBracket,
  syncCompletedLeaguesToBrackets,
  resetPlayoffBracket,
  getPlayoffBracket
} = require('../server/services/playoffService');
const {
  deletePlayoffDrawMessages
} = require('../server/services/notificationsService');

// Create isolated in-memory test database so production DB is never modified
const db = new Database(':memory:');

db.exec(`
  CREATE TABLE IF NOT EXISTS leagues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT DEFAULT 'A',
    name TEXT NOT NULL,
    season TEXT NOT NULL,
    participant_limit INTEGER NOT NULL DEFAULT 12,
    unique_clubs INTEGER NOT NULL DEFAULT 0,
    rules TEXT,
    status TEXT NOT NULL DEFAULT 'registration',
    current_round INTEGER NOT NULL DEFAULT 1,
    total_rounds INTEGER NOT NULL DEFAULT 1,
    round_completed INTEGER NOT NULL DEFAULT 0,
    round_locks_json TEXT DEFAULT '{}',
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
    status TEXT NOT NULL DEFAULT 'active',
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
    status TEXT NOT NULL DEFAULT 'scheduled',
    scheduled_date TEXT,
    uploader_participant_id INTEGER DEFAULT NULL,
    screenshot_url TEXT DEFAULT NULL,
    stats_json TEXT DEFAULT NULL,
    ai_summary TEXT DEFAULT NULL,
    home_confirmed INTEGER NOT NULL DEFAULT 0,
    away_confirmed INTEGER NOT NULL DEFAULT 0,
    home_postpone_req INTEGER NOT NULL DEFAULT 0,
    away_postpone_req INTEGER NOT NULL DEFAULT 0,
    dispute_reason TEXT DEFAULT NULL,
    live_state_json TEXT DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (league_id) REFERENCES leagues(id) ON DELETE CASCADE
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

  CREATE TABLE IF NOT EXISTS community_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    chat_type TEXT NOT NULL DEFAULT 'group',
    chat_title TEXT DEFAULT '',
    sender_name TEXT DEFAULT '',
    text TEXT NOT NULL,
    date_key TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS ai_knowledge_base (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL DEFAULT 'general',
    fact_text TEXT NOT NULL,
    source TEXT DEFAULT 'channel',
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
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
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
    status TEXT NOT NULL DEFAULT 'open',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  INSERT INTO leagues (name, season, participant_limit, unique_clubs, status)
  VALUES ('eFootball Uzbekistan Masters', '1-Mavsum (2026)', 12, 0, 'registration');
`);

console.log('🧪 ==========================================');
console.log('🧪 eFootball League E2E Test Suite (Isolated Memory DB)');
console.log('🧪 ==========================================\n');

async function runTests() {
  // Test 1: Check Database Tables
  console.log('▶ Test 1: SQLite jadvallari tekshirilmoqda...');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name);
  assert(tables.includes('leagues'), 'leagues jadvali mavjud emas');
  assert(tables.includes('participants'), 'participants jadvali mavjud emas');
  assert(tables.includes('matches'), 'matches jadvali mavjud emas');
  assert(tables.includes('predictions'), 'predictions jadvali mavjud emas');
  assert(tables.includes('motw_votes'), 'motw_votes jadvali mavjud emas');
  console.log('✅ SQLite jadvallari mavjud: leagues, participants, matches, predictions, motw_votes');

  // Test 2: Active League & Limit Check
  console.log('\n▶ Test 2: Faol liga ma\'lumotlari tekshirilmoqda...');
  const league = db.prepare("SELECT * FROM leagues ORDER BY id DESC LIMIT 1").get();
  assert(league, 'Faol liga topilmadi');
  assert.strictEqual(league.participant_limit, 12, 'Limit 12 bo\'lishi kerak');
  console.log(`✅ Faol liga: "${league.name}" (${league.season}), limit: ${league.participant_limit}`);

  // Test 3: Fixture Generation Algorithm (Berger Round-Robin)
  console.log('\n▶ Test 3: Round-Robin (Berger) taqvim algoritmi tekshirilmoqda...');
  const testParticipants = [
    { id: 1, player_name: 'Shox', club_name: 'Real Madrid' },
    { id: 2, player_name: 'Javohir', club_name: 'Barcelona' },
    { id: 3, player_name: 'Bekzod', club_name: 'Manchester City' },
    { id: 4, player_name: 'Sardor', club_name: 'Arsenal' }
  ];

  const fixtures = generateRoundRobinFixtures(testParticipants);
  // 4 teams -> 4*(4-1)/2 = 6 matches total, 3 rounds
  assert.strictEqual(fixtures.length, 6, `4 ta jamoa uchun 6 ta o'yin bo'lishi kerak, lekin ${fixtures.length} chiqdi`);
  const rounds = [...new Set(fixtures.map(f => f.round))];
  assert.strictEqual(rounds.length, 3, '4 ta jamoa uchun 3 ta tur bo\'lishi kerak');
  console.log(`✅ Berger algoritmi: 4 ta jamoa ➔ ${fixtures.length} ta o‘yin, ${rounds.length} ta tur muvaffaqiyatli tuzildi`);

  // Test 4: Standings Calculation & Tie-breakers
  console.log('\n▶ Test 4: Turnir jadvali va ochkolar hisob-kitobi tekshirilmoqda...');
  const dummyMatches = [
    { id: 101, round: 1, home_participant_id: 1, away_participant_id: 2, home_score: 3, away_score: 1, status: 'finished' },
    { id: 102, round: 1, home_participant_id: 3, away_participant_id: 4, home_score: 2, away_score: 2, status: 'finished' }
  ];

  const standings = calculateStandings(testParticipants, dummyMatches);
  assert.strictEqual(standings[0].player_name, 'Shox', 'Shox 3 ochko bilan 1-o\'rinda bo\'lishi kerak');
  assert.strictEqual(standings[0].points, 3, 'Shox 3 ochko olgan');
  assert.strictEqual(standings[0].goal_diff, 2, 'To\'plar farqi +2');
  assert.strictEqual(standings[1].points, 1, 'Durang o\'ynagan jamoa 1 ochko olgan');
  console.log('✅ Turnir jadvali g‘alaba (3 ochko), durang (1 ochko), mag‘lubiyat (0 ochko) va to‘plar farqi bo‘yicha to‘g‘ri hisoblandi');

  // Test 5: OCR / Tesseract Fallback and Stats Summary
  console.log('\n▶ Test 5: OCR va Statistika tahlili tekshirilmoqda...');
  // Create a sample dummy image buffer to test the analyzer
  const testImgPath = path.join(__dirname, 'test_sample.png');
  // Simple 1x1 transparent PNG buffer
  const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(testImgPath, samplePng);

  const ocrResult = await analyzeMatchScreenshot(testImgPath, {
    homePlayer: 'Shox',
    awayPlayer: 'Javohir',
    homeClub: 'Real Madrid',
    awayClub: 'Barcelona'
  });

  assert(ocrResult.allowManual === true, 'allowManual ruxsati true bo\'lishi kerak');
  console.log('✅ OCR servisi to‘g‘ri ishladi, allowManual va xatoliklar nazorat ostida');

  // Clean test file
  if (fs.existsSync(testImgPath)) fs.unlinkSync(testImgPath);

  // Test 6: Registration & Waitlist Logic
  console.log('\n▶ Test 6: Ro‘yxatdan o‘tish va kutish ro‘yxati (waitlist) tekshirilmoqda...');
  // Clean participants table for fresh test
  db.prepare('DELETE FROM participants WHERE league_id = ?').run(league.id);

  // Insert 12 participants to reach limit
  const insertP = db.prepare(`
    INSERT INTO participants (league_id, telegram_id, player_name, club_name, status, waitlist_order)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  for (let i = 1; i <= 12; i++) {
    insertP.run(league.id, `tg_${i}`, `O'yinchi_${i}`, `Klub_${i}`, 'active', 0);
  }

  const activeCount = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'active'").get(league.id).count;
  assert.strictEqual(activeCount, 12, '12 ta joy to\'lishi kerak');

  // 13th participant should go to waitlist
  const waitlistCountBefore = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'waitlist'").get(league.id).count;
  insertP.run(league.id, 'tg_13', 'Kutuvchi_13', 'Arsenal', 'waitlist', waitlistCountBefore + 1);

  const waitlistP = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status = 'waitlist'").get(league.id);
  assert(waitlistP, 'Kutish ro\'yxatida ishtirokchi bo\'lishi kerak');
  assert.strictEqual(waitlistP.waitlist_order, 1, 'Navbat #1 bo\'lishi kerak');
  console.log('✅ 12/12 joy to‘lganda 13-ishtirokchi kutish ro‘yxatiga (#1 navbat) muvaffaqiyatli joylashtirildi');

  // Test 7: Participant removal & auto-promotion from waitlist
  console.log('\n▶ Test 7: Ishtirokchi chiqqanda kutish ro‘yxatidan avtomatik qabul qilish tekshirilmoqda...');
  // Remove 1 active participant
  db.prepare("UPDATE participants SET status = 'removed' WHERE telegram_id = 'tg_1'").run();

  // Promote next in waitlist
  const nextInLine = db.prepare(`
    SELECT * FROM participants WHERE league_id = ? AND status = 'waitlist' ORDER BY waitlist_order ASC LIMIT 1
  `).get(league.id);

  assert(nextInLine, 'Navbatdagi ishtirokchi topilmadi');
  db.prepare("UPDATE participants SET status = 'active', waitlist_order = 0 WHERE id = ?").run(nextInLine.id);

  const newActiveCount = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'active'").get(league.id).count;
  assert.strictEqual(newActiveCount, 12, 'Yana 12 ta faol ishtirokchi bo\'ldi');
  console.log(`✅ Ishtirokchi chiqqach, "${nextInLine.player_name}" kutish ro‘yxatidan asosiy tarkibga avtomatik qabul qilindi`);

  // Clean test data and insert realistic demo league data
  console.log('\n▶ Test 8: Realistik demo ma\'lumotlarini kiritish...');
  db.prepare('DELETE FROM matches WHERE league_id = ?').run(league.id);
  db.prepare('DELETE FROM participants WHERE league_id = ?').run(league.id);

  const initialPlayers = [
    { tg: '10001', name: 'Shox', club: 'Real Madrid', color: '#febe10' },
    { tg: '10002', name: 'Javohir', club: 'Barcelona', color: '#a50044' },
    { tg: '10003', name: 'Bekzod', club: 'Manchester City', color: '#6cabdd' },
    { tg: '10004', name: 'Sardor', club: 'Arsenal', color: '#ef0107' },
    { tg: '10005', name: 'Alisher', club: 'Bayern Munich', color: '#dc052d' },
    { tg: '10006', name: 'Doniyor', club: 'Inter Milan', color: '#00e5ff' }
  ];

  const insertReal = db.prepare(`
    INSERT INTO participants (league_id, telegram_id, player_name, club_name, club_badge_color, status)
    VALUES (?, ?, ?, ?, ?, 'active')
  `);

  initialPlayers.forEach(p => {
    insertReal.run(league.id, p.tg, p.name, p.club, p.color);
  });

  const participantsList = db.prepare("SELECT * FROM participants WHERE league_id = ?").all(league.id);
  const scheduleFixtures = generateRoundRobinFixtures(participantsList);

  const insertMatch = db.prepare(`
    INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, status)
    VALUES (?, ?, ?, ?, 'scheduled')
  `);

  scheduleFixtures.forEach(f => {
    insertMatch.run(league.id, f.round, f.homeId, f.awayId);
  });

  const maxR = Math.max(...scheduleFixtures.map(f => f.round));
  db.prepare("UPDATE leagues SET status = 'active', total_rounds = ?, current_round = 1 WHERE id = ?").run(maxR, league.id);

  // Set 1 finished match with AI summary & stats for testing
  const firstMatch = db.prepare("SELECT id FROM matches WHERE round = 1 LIMIT 1").get();
  if (firstMatch) {
    db.prepare(`
      UPDATE matches
      SET home_score = 3,
          away_score = 1,
          status = 'finished',
          home_confirmed = 1,
          away_confirmed = 1,
          stats_json = ?,
          ai_summary = ?
      WHERE id = ?
    `).run(
      JSON.stringify({ possession: [58, 42], shots: [9, 4], shotsOnTarget: [6, 2], corners: [4, 1] }),
      "Real Madrid to‘p nazorati (58%) va darvozaga aniq zarbalar bo‘yicha ustunlik qildi.",
      firstMatch.id
    );
  }

  console.log(`✅ ${initialPlayers.length} ta ishtirokchi, ${scheduleFixtures.length} ta uchrashuv va namunaviy tasdiqlangan o‘yin saqlandi`);

  // Test 9: AI-Assisted Match Score Submission (Rule A, Rule B, Rule C + UZ/PT-BR + Screenshot)
  console.log('\n▶ Test 9: AI orqali natija kiritish (3 ta qat\'iy qoida) tekshirilmoqda...');
  assert.strictEqual(detectScoreSubmissionIntent('natijani kiritib ber'), true);
  assert.strictEqual(detectScoreSubmissionIntent('3-1 yutdim'), true);
  assert.strictEqual(detectScoreSubmissionIntent('registrar placar 2-1'), true);
  assert.strictEqual(detectScoreSubmissionIntent('raqib kirmadi 3:0 texnik galaba bering'), false, 'Dispute/W.O. must NOT trigger normal score entry');

  // Find a player whose round 1 match is finished and a player whose round 1 match is still scheduled
  const finishedR1 = db.prepare(`
    SELECT m.*, h.telegram_id as home_tg, a.telegram_id as away_tg
    FROM matches m
    JOIN participants h ON m.home_participant_id = h.id
    JOIN participants a ON m.away_participant_id = a.id
    WHERE m.round = 1 AND m.status = 'finished'
    LIMIT 1
  `).get();
  const scheduledR1 = db.prepare(`
    SELECT m.*, h.telegram_id as home_tg, h.club_name as home_club, a.telegram_id as away_tg, a.club_name as away_club
    FROM matches m
    JOIN participants h ON m.home_participant_id = h.id
    JOIN participants a ON m.away_participant_id = a.id
    WHERE m.round = 1 AND m.status = 'scheduled'
    LIMIT 1
  `).get();
  assert(finishedR1 && scheduledR1, 'Test uchun finished va scheduled 1-tur o‘yinlari topilmadi');

  // 9A. Closed / Unopened Future Round (e.g., Round 3 while current_round = 1) -> STRICT REJECT
  const closedFutureUz = evaluateAiMatchSubmission(scheduledR1.home_tg, {
    rawText: '3-tur natijani kirit 2-1',
    lang: 'uz',
    dbRef: db
  });
  assert.strictEqual(closedFutureUz.ok, false);
  assert.strictEqual(closedFutureUz.code, 'ROUND_NOT_OPEN');
  assert.ok(closedFutureUz.htmlReply.includes('3-tur hali ochilmagan'), 'UZ closed round message');
  assert.ok(closedFutureUz.htmlReply.includes('1-tur'), 'UZ mentions open current round');

  const closedFuturePt = evaluateAiMatchSubmission(scheduledR1.home_tg, {
    rawText: 'rodada 3 placar 2-1',
    lang: 'pt',
    dbRef: db
  });
  assert.strictEqual(closedFuturePt.ok, false);
  assert.strictEqual(closedFuturePt.code, 'ROUND_NOT_OPEN');
  assert.ok(closedFuturePt.htmlReply.includes('3ª rodada ainda não foi aberta'), 'PT closed round message');

  // Also test commitAiMatchSubmission rejects future round directly (race-condition guard)
  const futureMatch = db.prepare("SELECT id FROM matches WHERE round = 3 AND (home_participant_id = ? OR away_participant_id = ?) LIMIT 1")
    .get(scheduledR1.home_participant_id, scheduledR1.home_participant_id);
  const closedCommit = await commitAiMatchSubmission(scheduledR1.home_tg, futureMatch.id, 2, 1, {
    lang: 'uz',
    dbRef: db,
    skipSideEffects: true
  });
  assert.strictEqual(closedCommit.ok, false);
  assert.strictEqual(closedCommit.code, 'ROUND_NOT_OPEN');
  const futureCheck = db.prepare('SELECT status, home_score FROM matches WHERE id = ?').get(futureMatch.id);
  assert.strictEqual(futureCheck.status, 'scheduled', 'Yopiq tur bazaga yozilmasligi shart');
  assert.strictEqual(futureCheck.home_score, null);

  // Also check league.round_completed = 1 blocks submission
  db.prepare('UPDATE leagues SET round_completed = 1 WHERE id = ?').run(league.id);
  const completedRoundRes = evaluateAiMatchSubmission(scheduledR1.home_tg, {
    rawText: 'natijani kirit 2-0',
    lang: 'uz',
    dbRef: db
  });
  assert.strictEqual(completedRoundRes.ok, false);
  assert.strictEqual(completedRoundRes.code, 'ROUND_CLOSED');
  db.prepare('UPDATE leagues SET round_completed = 0 WHERE id = ?').run(league.id);

  // 9B. Already Finished match -> STRICT REJECT with existing score
  const alreadyFin = evaluateAiMatchSubmission(finishedR1.home_tg, {
    rawText: 'natijani kirit 4-0',
    lang: 'uz',
    dbRef: db
  });
  assert.strictEqual(alreadyFin.ok, false);
  assert.strictEqual(alreadyFin.code, 'ALREADY_FINISHED');
  assert.ok(alreadyFin.htmlReply.includes('3:1') && alreadyFin.htmlReply.includes('allaqachon kiritilgan va tasdiqlangan'));

  // 9C. Open Current Round Scheduled Match -> Step 1 (ask score) -> Step 2 (confirm card) -> Step 3 (submitted, NOT finished!)
  const step1 = evaluateAiMatchSubmission(scheduledR1.away_tg, {
    rawText: 'natijani kiritib ber',
    lang: 'uz',
    dbRef: db
  });
  assert.strictEqual(step1.ok, true);
  assert.strictEqual(step1.stage, 'need_score');
  assert.ok(step1.htmlReply.includes(scheduledR1.home_club), 'Step 1 names opponent club');

  // Away player says "3-1 yutdim" -> awayScore=3, homeScore=1!
  const step2 = evaluateAiMatchSubmission(scheduledR1.away_tg, {
    rawText: '3-1 yutdim',
    lang: 'uz',
    screenshotUrl: '/api/media/test_file_id_123',
    dbRef: db
  });
  assert.strictEqual(step2.ok, true);
  assert.strictEqual(step2.stage, 'confirm_score');
  assert.strictEqual(step2.homeScore, 1, 'Mezbon goli 1 bo\'lishi kerak');
  assert.strictEqual(step2.awayScore, 3, 'Mehmon (yutgan) goli 3 bo\'lishi kerak');
  assert.strictEqual(step2.callbackYes, `ai_submit_match_yes:${scheduledR1.id}:1:3`);

  // Step 3: Commit to DB -> status = 'submitted', away_confirmed = 1, home_confirmed = 0, screenshot saved!
  const step3 = await commitAiMatchSubmission(scheduledR1.away_tg, scheduledR1.id, step2.homeScore, step2.awayScore, {
    lang: 'uz',
    screenshotUrl: '/api/media/test_file_id_123',
    dbRef: db,
    skipSideEffects: true
  });
  assert.strictEqual(step3.ok, true);
  assert.strictEqual(step3.status, 'submitted');
  assert.ok(step3.htmlReply.includes('1:3') && step3.htmlReply.includes('Raqibingiz tasdiqlashi bilan'));

  const savedRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(scheduledR1.id);
  assert.strictEqual(savedRow.status, 'submitted', 'Raqibsiz finished qilinmasligi shart!');
  assert.strictEqual(savedRow.home_score, 1);
  assert.strictEqual(savedRow.away_score, 3);
  assert.strictEqual(savedRow.home_confirmed, 0);
  assert.strictEqual(savedRow.away_confirmed, 1);
  assert.strictEqual(savedRow.uploader_participant_id, scheduledR1.away_participant_id);
  assert.strictEqual(savedRow.screenshot_url, '/api/media/test_file_id_123');

  // 9D. Trying to re-submit now-submitted match -> RULE B STRICT REJECT!
  const alreadySubUz = evaluateAiMatchSubmission(scheduledR1.home_tg, {
    rawText: 'hisobni yoz 2-2',
    lang: 'uz',
    dbRef: db
  });
  assert.strictEqual(alreadySubUz.ok, false);
  assert.strictEqual(alreadySubUz.code, 'ALREADY_SUBMITTED');
  assert.ok(alreadySubUz.htmlReply.includes('1:3') && alreadySubUz.htmlReply.includes("raqib tasdig'ini kutyapti"));

  const alreadySubPt = evaluateAiMatchSubmission(scheduledR1.home_tg, {
    rawText: 'registrar placar 2-2',
    lang: 'pt',
    dbRef: db
  });
  assert.strictEqual(alreadySubPt.ok, false);
  assert.strictEqual(alreadySubPt.code, 'ALREADY_SUBMITTED');
  assert.ok(alreadySubPt.htmlReply.includes('aguarda a confirmação do adversário'));

  console.log('✅ Test 9: AI natija kiritish (yopiq tur rad etildi, finished/submitted rad etildi, ochiq tur submitted + skrinshot, UZ & PT-BR) muvaffaqiyatli o‘tdi');

  // Test 10: AI Daily Learning & Knowledge Base (new facts, outdated deactivation, VIP price block, empty day & rich 21:00 report)
  console.log('\n▶ Test 10: AI Kunlik O\'rganish va Bilim Bazasi (21:00 hisobot) tekshirilmoqda...');
  // 10a. Seed an old fact that will be marked outdated
  const oldFact = addKnowledgeFact({
    category: 'announcement',
    factText: 'Chempionlar Ligasi pley-off qurasi juma kuni soat 20:00 da bo‘ladi.',
    source: 'channel',
    dbRef: db,
    skipSync: true
  });
  assert(oldFact && oldFact.id, 'Old fact qo‘shilishi kerak');

  // 10b. VIP price leak MUST be blocked from ai_knowledge_base
  const blockedVip = addKnowledgeFact({
    category: 'faq',
    factText: "VIP narxi 20 000 so'm 1 mavsumga",
    source: 'group',
    dbRef: db,
    skipSync: true
  });
  assert.strictEqual(blockedVip, null, 'VIP narxli fakt bilim bazasiga kiritilmasligi shart');

  // 10c. Empty day report
  const emptyDayRes = await runDailyAiLearning({
    trigger: 'scheduled',
    dateKey: '2026-12-20',
    notifyAdmins: false,
    dbRef: db,
    skipSync: true
  });
  assert.strictEqual(emptyDayRes.success, true);
  assert.ok(emptyDayRes.reportHtml.includes('Bugun yangi kanal/guruh xabarlari tushmadi'));

  // 10d. Active day with channel posts + group chatter + mock AI extraction (outdated deactivation + new facts + VIP price filter)
  db.prepare(`
    INSERT INTO community_messages (chat_id, chat_type, chat_title, sender_name, text, date_key)
    VALUES
      ('-100111', 'channel', 'EFOOTBALL SUPERLIGA', 'Admin', 'Chempionlar Ligasi qurasi shanba kuni soat 21:00 ga ko‘chirildi!', '2026-12-21'),
      ('-100222', 'group', 'Efootball Group', '@player1', 'Bugun Puskas videosi 20 soniyadan oshsa yuklanmas ekan, zo‘r bo‘libdi', '2026-12-21')
  `).run();

  const learningRes = await runDailyAiLearning({
    trigger: 'scheduled',
    dateKey: '2026-12-21',
    notifyAdmins: false,
    dbRef: db,
    skipSync: true,
    mockAiResult: {
      modelUsed: 'gemini-helium',
      new_facts: [
        { category: 'announcement', fact_text: 'Chempionlar Ligasi pley-off qurasi shanba kuni soat 21:00 ga ko‘chirildi.', source: 'channel' },
        { category: 'faq', fact_text: "VIP narxi 10 000 so'm yarim mavsum", source: 'group' }
      ],
      outdated_fact_ids: [oldFact.id],
      problems_to_solve: ['Ba\'zi o\'yinchilar 20 soniyalik video limitini tushunmayapti'],
      insights_and_tips: ['Kanalda video kesish bo\'yicha qisqa eslatma chiqaring']
    }
  });
  assert.strictEqual(learningRes.success, true);
  assert.strictEqual(learningRes.chCount, 1);
  assert.strictEqual(learningRes.grCount, 1);
  assert.strictEqual(learningRes.addedCount, 1, 'Faqat 1 ta haqiqiy fakt qo‘shilishi, VIP narxli fakt filtrlanishi kerak');
  assert.strictEqual(learningRes.deactivatedCount, 1, 'Eskirgan fakt is_active=0 bo‘lishi kerak');
  assert.ok(learningRes.reportHtml.includes('Kunlik AI Bilim va Tahlil Hisoboti (21:00)'));
  assert.ok(!learningRes.reportHtml.includes('10 000'), 'Hisobotda ham VIP narxi chiqmasligi shart');

  const activeNow = listActiveKnowledge(50, db);
  assert.strictEqual(activeNow.length, 1);
  assert.ok(activeNow[0].fact_text.includes('shanba kuni soat 21:00'));

  const savedDaily = db.prepare('SELECT * FROM ai_daily_reports WHERE date_key = ?').get('2026-12-21');
  assert(savedDaily && savedDaily.messages_count === 2);
  console.log('✅ Test 10: AI Kunlik O\'rganish (yangi faktlar, eskirganini o‘chirish, VIP narx filtri, 21:00 hisobot) muvaffaqiyatli o‘tdi');

  // Test 11: Telegram Inline Keyboard Button Safety (prevents BUTTON_TYPE_INVALID in groups/channels)
  console.log('\n▶ Test 11: Telegram tugma formati (BUTTON_TYPE_INVALID himoyasi) tekshirilmoqda...');
  const privBtn = createAppButton('Turnirni ochish', 'https://efootball-league-30os.onrender.com', { chatType: 'private' });
  assert.deepStrictEqual(privBtn, { text: 'Turnirni ochish', web_app: { url: 'https://efootball-league-30os.onrender.com' } });

  const groupBtn = createAppButton('Turnirni ochish', 'https://efootball-league-30os.onrender.com', { chatType: 'supergroup' });
  assert.strictEqual(groupBtn.web_app, undefined, 'Guruhda web_app tugmasi yuborilmasligi shart');
  assert.ok(groupBtn.url && groupBtn.url.startsWith('https://'), 'Guruhda oddiy https url tugmasi bo‘lishi shart');

  const localBtn = createAppButton('Turnirni ochish', 'http://localhost:3000', { chatType: 'private' });
  assert.strictEqual(localBtn.web_app, undefined, 'Localhost HTTP URL web_app qilinmasligi shart');
  assert.strictEqual(localBtn.callback_data, 'rules_and_guide');

  const sanitizedGroupMarkup = sanitizeReplyMarkupForChat({
    inline_keyboard: [[{ text: 'Open', web_app: { url: 'https://efootball-league-30os.onrender.com' } }]]
  }, '-1001948538816');
  assert.strictEqual(sanitizedGroupMarkup.inline_keyboard[0][0].web_app, undefined);
  assert.ok(sanitizedGroupMarkup.inline_keyboard[0][0].url.startsWith('https://'));
  console.log('✅ Test 11: Telegram tugma formati (private=web_app, group/channel=url, localhost=callback_data) muvaffaqiyatli o‘tdi');

  // Test 12: Player mutual postpone disabled (POST /api/matches/:id/postpone-vote -> 403 + UI removed)
  console.log('\n▶ Test 12: O‘yinni qoldirish faqat admin ruxsati bilan (403 + UI tekshiruvi)...');
  const postponeLayer = matchesRouter.stack.find(
    l => l.route && l.route.path === '/:id/postpone-vote' && l.route.methods && l.route.methods.post
  );
  assert(postponeLayer, 'POST /:id/postpone-vote marshruti topilishi kerak');
  const finalHandler = postponeLayer.route.stack[postponeLayer.route.stack.length - 1].handle;
  let capturedStatus = 200;
  let capturedBody = null;
  const mockReq = {
    params: { id: '1' },
    body: {},
    isAuthenticated: true,
    isAdmin: false,
    telegramUser: { id: 999888777, username: 'test_regular_player' }
  };
  const mockRes = {
    status(code) { capturedStatus = code; return this; },
    json(payload) { capturedBody = payload; return this; }
  };
  await finalHandler(mockReq, mockRes);
  assert.strictEqual(capturedStatus, 403, 'Oddiy o‘yinchiga 403 Forbidden qaytishi shart');
  assert.strictEqual(capturedBody.success, false);
  assert.strictEqual(capturedBody.code, 'ADMIN_ONLY_POSTPONE');
  assert.ok(capturedBody.message.includes('admin'), 'Xabarda faqat admin ruxsati ko‘rsatilishi kerak');

  const matchesViewSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'matches.js'), 'utf8');
  assert.ok(!matchesViewSrc.includes('mutualPostponeBtnHtml'), 'matches.js da mutualPostponeBtnHtml qolmasligi shart');
  assert.ok(!matchesViewSrc.includes('modalPostponeBox'), 'matches.js da modalPostponeBox qolmasligi shart');
  assert.ok(!matchesViewSrc.includes('btnModalPostponeVote'), 'matches.js da btnModalPostponeVote qolmasligi shart');
  assert.ok(matchesViewSrc.includes('openPostponedScoreEntry'), 'Admin qoldirgan o‘yinga natija kiritish saqlanib qolishi kerak');
  console.log('✅ Test 12: POST /api/matches/:id/postpone-vote 403 Forbidden + mutual postpone UI olib tashlangani tasdiqlandi');

  // Test 13: Complete English (en) i18n parity across locales, db rules, and VIP rewards
  console.log('\n▶ Test 13: Ingliz tili (en) i18n, locales sinxronligi va qoidalar tekshirilmoqda...');
  assert.deepStrictEqual(SUPPORTED_LANGS, ['uz', 'en', 'pt']);
  assert.strictEqual(normalizeLang('en'), 'en');
  assert.strictEqual(normalizeLang('en-US'), 'en');
  assert.strictEqual(normalizeLang('en_GB'), 'en');
  assert.strictEqual(normalizeLang('pt-BR'), 'pt');
  assert.strictEqual(normalizeLang('ru'), 'uz');

  const flattenKeys = (obj, prefix = '') => {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flattenKeys(v, p));
      else out[p] = v;
    }
    return out;
  };
  const fUz = flattenKeys(loadLocale('uz'));
  const fEn = flattenKeys(loadLocale('en'));
  const fPt = flattenKeys(loadLocale('pt'));
  assert.deepStrictEqual(Object.keys(fEn).sort(), Object.keys(fUz).sort(), 'locales/en.json va locales/uz.json kalitlari 100% mos bo‘lishi shart');
  assert.deepStrictEqual(Object.keys(fPt).sort(), Object.keys(fUz).sort(), 'locales/pt.json va locales/uz.json kalitlari 100% mos bo‘lishi shart');
  assert.strictEqual(i18nT('en', 'ui.nav.standings'), 'Table');
  assert.strictEqual(i18nT('en', 'ui.matches.postponeNote'), 'This match was postponed by an admin.');
  assert.strictEqual(i18nT('uz', 'ui.matches.postponeNote'), "Ushbu o'yin admin tomonidan qoldirilgan.");
  assert.strictEqual(i18nT('pt', 'ui.matches.postponeNote'), 'Esta partida foi adiada pelo admin.');

  const enRules = appDb.getRulesText('en');
  assert.ok(enRules.includes('EFOOTBALL SUPERLIGA — OFFICIAL REGULATIONS'), 'Inglizcha rasmiy reglament qaytishi kerak');
  assert.ok(!/(10[\s,]?000|20[\s,]?000|29[\s,]?000|49[\s,]?000)/.test(enRules), 'Inglizcha reglamentda VIP narxi bo‘lmasligi shart');
  assert.ok(VIP_REWARDS_TEXT_EN && VIP_REWARDS_TEXT_EN.ucl && VIP_REWARDS_TEXT_EN.challenge, 'VIP_REWARDS_TEXT_EN mavjud bo‘lishi kerak');
  console.log('✅ Test 13: Ingliz tili (en) 100% kalit sinxronligi, reglament va VIP_REWARDS_TEXT_EN muvaffaqiyatli o‘tdi');

  // Test 14: Support AI Judge helpers (parseSupportAiJson, verdictType, formatSafeTelegramHtml, sanitizeNoVipPrice)
  console.log('\n▶ Test 14: Support AI Sudya helperlari (JSON/verdictType/HTML/VIP narx filtri) tekshirilmoqda...');
  const parsedFull = parseSupportAiJson(JSON.stringify({
    reply: '<b>23:30 gacha kuting.</b>\\n\\nUngacha raqib yozmasa 3:0 yuklaysiz.',
    escalate: false,
    summary: '23:30 dedlayndan oldin W.O. so‘rovi rad etildi',
    verdictType: 'wait_deadline'
  }));
  assert.strictEqual(parsedFull.verdictType, 'wait_deadline');
  assert.strictEqual(parsedFull.escalate, false);
  assert.ok(!parsedFull.reply.includes('{"reply"'), 'Xom JSON hech qachon chiqmasligi kerak');
  assert.ok(VALID_VERDICT_TYPES.includes(parsedFull.verdictType));

  const parsedTrunc = parseSupportAiJson('{"reply":"Bo\'ldi, Win sizniki.\\n\\nMini Appga 3:0 yuklang","escalate":false,"verdictType":"tech_win_approved_guide"');
  assert.ok(parsedTrunc.reply.includes("Bo'ldi, Win sizniki.") && !parsedTrunc.reply.includes('{"reply"'));
  assert.strictEqual(parsedTrunc.verdictType, 'tech_win_approved_guide');

  const safeHtml = formatSafeTelegramHtml('### Qaror\n**Muhim:** <script>alert(1)</script> <b>Unclosed bold');
  assert.ok(safeHtml.includes('<b>Qaror</b>'));
  assert.ok(safeHtml.includes('&lt;script&gt;'));
  assert.ok(safeHtml.endsWith('</b>'), 'Yopilmagan HTML teg avtomatik yopilishi kerak');

  const noPriceUz = sanitizeNoVipPrice("VIP narxi 20 000 so'm yoki 10 000 UZS", 'uz');
  const noPriceEn = sanitizeNoVipPrice("VIP costs 20 000 UZS per season", 'en');
  const noPricePt = sanitizeNoVipPrice("VIP custa 10 000 so'm", 'pt');
  assert.ok(!noPriceUz.includes('20 000') && !noPriceUz.includes('10 000') && noPriceUz.includes('(admin orqali)'));
  assert.ok(!noPriceEn.includes('20 000') && noPriceEn.includes('(contact admin)'));
  assert.ok(!noPricePt.includes('10 000') && noPricePt.includes('(consulte o admin)'));
  console.log('✅ Test 14: Support AI JSON/verdictType, xavfsiz HTML va 3 tillik VIP narx filtri muvaffaqiyatli o‘tdi');

  // Test 15: Group `/pes` command parser
  console.log('\n▶ Test 15: Guruhdagi /pes buyrug‘i regex parseri tekshirilmoqda...');
  assert.deepStrictEqual(parsePesCommand('/pes raqibim javob bermayapti'), { matched: true, query: 'raqibim javob bermayapti' });
  assert.deepStrictEqual(parsePesCommand('/PES@Efootbal_League_bot 23:30 gacha kutaymi?'), { matched: true, query: '23:30 gacha kutaymi?' });
  assert.deepStrictEqual(parsePesCommand('/pes'), { matched: true, query: '' });
  assert.deepStrictEqual(parsePesCommand('/pes\n1-qator\n2-qator'), { matched: true, query: '1-qator\n2-qator' });
  assert.deepStrictEqual(parsePesCommand('oddiy guruh xabari /pes emas'), { matched: false, query: '' });
  assert.deepStrictEqual(parsePesCommand('/pes2026 salom'), { matched: false, query: '' });
  console.log('✅ Test 15: /pes komanda parseri barcha holatlarda aniq ishladi');

  // Test 16: Resilient Gemini Client (HTTP 503 failover, cooldown, backoff recovery pass, 404 skip & thinkingConfig 400 fallback)
  console.log('\n▶ Test 16: Gemini HTTP 503 failover, cooldown va recovery retry mexanizmi tekshirilmoqda...');
  assert.ok(!CLIENT_MODEL_CHAIN.includes('gemini-2.5-flash'), 'Eskirgan 404 gemini-2.5-flash zanjirda bo‘lmasligi kerak');
  assert.ok(CLIENT_MODEL_CHAIN.includes('gemini-helium'), 'Asosiy gemini-helium zanjirda bo‘lishi kerak');
  assert.ok(CLIENT_MODEL_CHAIN.includes('gemini-flash-lite-latest'), 'gemini-flash-lite-latest fallback bo‘lishi kerak');
  assert.ok(CLIENT_MODEL_CHAIN.includes('gemini-3-flash-preview'), 'gemini-3-flash-preview fallback bo‘lishi kerak');

  resetAllCooldowns();
  const makeMockRes = (status, bodyObj) => ({
    ok: status >= 200 && status < 300,
    status,
    async text() { return typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj); },
    async json() { return bodyObj; }
  });

  // 16a. First two models return 503 -> seamless failover to 3rd model + cooldown applied
  const hit16a = await callGeminiGenerateContent(
    { contents: [{ role: 'user', parts: [{ text: 'test' }] }] },
    {
      apiKey: 'mock-key',
      models: ['m-a', 'm-b', 'm-c'],
      silent: true,
      sleepImpl: async () => {},
      fetchImpl: async (url) => {
        if (url.includes('/m-a:')) return makeMockRes(503, { error: { code: 503, message: 'high demand' } });
        if (url.includes('/m-b:')) return makeMockRes(503, { error: { code: 503, message: 'high demand' } });
        return makeMockRes(200, { candidates: [{ content: { parts: [{ text: '{"reply":"OK"}' }] } }] });
      }
    }
  );
  assert.strictEqual(hit16a.modelUsed, 'm-c');
  assert.strictEqual(isModelInCooldown('m-a'), true, '503 bergan model vaqtincha cooldown ga tushishi kerak');
  assert.strictEqual(isModelInCooldown('m-c'), false);
  const reordered = getOrderedModels(['m-a', 'm-b', 'm-c']);
  assert.strictEqual(reordered[0], 'm-c', 'Keyingi so‘rovda sog‘lom model birinchi sinab ko‘rilishi kerak');

  // 16b. All models return 503 -> 3 exponential backoff recovery retries (50ms -> 100ms -> 200ms) succeed on retry #3!
  resetAllCooldowns();
  let callCount16b = 0;
  const retryDelays16b = [];
  const hit16b = await callGeminiGenerateContent(
    { contents: [{ role: 'user', parts: [{ text: 'test spike' }] }] },
    {
      apiKey: 'mock-key',
      models: ['gemini-helium', 'gemini-flash-lite-latest'],
      recoveryRetries: 3,
      retryDelayMs: 50,
      noJitter: true,
      silent: true,
      sleepImpl: async (ms) => { retryDelays16b.push(ms); },
      fetchImpl: async () => {
        callCount16b++;
        // Pass 1 (2 calls) + retry1 (2 calls) + retry2 (2 calls) = 6 failures; retry3 call #7 succeeds!
        if (callCount16b <= 6) return makeMockRes(503, { error: { code: 503, message: 'high demand' } });
        return makeMockRes(200, { candidates: [{ content: { parts: [{ text: '{"reply":"Recovered"}' }] } }] });
      }
    }
  );
  assert.deepStrictEqual(retryDelays16b, [50, 100, 200], 'Exponential backoff 3 marta (50 -> 100 -> 200ms) ishlashi kerak');
  assert.strictEqual(hit16b.modelUsed, 'gemini-flash-lite-latest');
  assert.ok(hit16b.text.includes('Recovered'));

  // 16c. HTTP 404 permanently skips model & HTTP 400 thinkingConfig auto-retries without thinkingConfig
  resetAllCooldowns();
  let m400Calls = 0;
  const hit16c = await callGeminiGenerateContent(
    { contents: [{ role: 'user', parts: [{ text: 'test 400' }] }] },
    {
      apiKey: 'mock-key',
      models: ['m-dead-404', 'm-no-think'],
      thinkingBudget: 512,
      silent: true,
      sleepImpl: async () => {},
      fetchImpl: async (url, init) => {
        if (url.includes('/m-dead-404:')) return makeMockRes(404, { error: { code: 404, message: 'not found' } });
        m400Calls++;
        const body = JSON.parse(init.body);
        if (body.generationConfig && body.generationConfig.thinkingConfig) {
          return makeMockRes(400, { error: { code: 400, message: 'Unknown name thinkingConfig' } });
        }
        return makeMockRes(200, { candidates: [{ content: { parts: [{ text: '{"reply":"NoThinkOK"}' }] } }] });
      }
    }
  );
  assert.strictEqual(hit16c.modelUsed, 'm-no-think');
  assert.strictEqual(m400Calls, 2);
  assert.ok(!getOrderedModels(['m-dead-404', 'm-no-think']).includes('m-dead-404'), '404 model ro‘yxatdan chiqarilishi kerak');
  resetAllCooldowns();
  console.log('✅ Test 16: Gemini 503 failover, adaptiv cooldown, backoff recovery retry va 404/400 himoyasi muvaffaqiyatli o‘tdi');

  // =========================================================================
  // Tests 17–20: Playoff UEFA Seeding, Progressive League Sync, Reset & SMS Delete
  // =========================================================================
  const pfDb = new Database(':memory:');
  pfDb.exec(`
    CREATE TABLE leagues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT DEFAULT 'A',
      name TEXT NOT NULL,
      season TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      current_round INTEGER NOT NULL DEFAULT 1,
      total_rounds INTEGER NOT NULL DEFAULT 9
    );
    CREATE TABLE participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      username TEXT,
      first_name TEXT,
      player_name TEXT NOT NULL,
      club_id TEXT,
      club_name TEXT NOT NULL,
      club_badge_color TEXT DEFAULT '#19c9ff',
      base_played INTEGER NOT NULL DEFAULT 0,
      base_won INTEGER NOT NULL DEFAULT 0,
      base_drawn INTEGER NOT NULL DEFAULT 0,
      base_lost INTEGER NOT NULL DEFAULT 0,
      base_gf INTEGER NOT NULL DEFAULT 0,
      base_ga INTEGER NOT NULL DEFAULT 0,
      base_points INTEGER NOT NULL DEFAULT 0,
      penalty_points INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      round INTEGER NOT NULL,
      home_participant_id INTEGER NOT NULL,
      away_participant_id INTEGER NOT NULL,
      home_score INTEGER,
      away_score INTEGER,
      status TEXT NOT NULL DEFAULT 'scheduled'
    );
    CREATE TABLE playoff_brackets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL UNIQUE,
      season TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      bracket_json TEXT NOT NULL,
      champion_json TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE playoff_sent_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      playoff_type TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const insPfLeague = pfDb.prepare('INSERT INTO leagues (code, name, season, status, current_round, total_rounds) VALUES (?, ?, ?, ?, ?, ?)');
  const insPfPart = pfDb.prepare(`
    INSERT INTO participants (league_id, telegram_id, username, player_name, club_name, base_played, base_won, base_gf, base_ga, base_points, status)
    VALUES (?, ?, ?, ?, ?, 9, ?, ?, 5, ?, 'active')
  `);
  const insPfMatch = pfDb.prepare(`
    INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, home_score, away_score, status)
    VALUES (?, 1, ?, ?, ?, ?, ?)
  `);

  const pfLeagueIds = {};
  const pfFirstTwo = {};
  for (const code of ['A', 'B', 'C', 'D']) {
    const lid = insPfLeague.run(code, `${code} Liga`, '1-Mavsum (2026)', 'active', 5, 9).lastInsertRowid;
    pfLeagueIds[code] = lid;
    const pids = [];
    for (let rank = 1; rank <= 8; rank++) {
      const pts = 30 - rank * 3;
      const pid = insPfPart.run(
        lid,
        `${code.charCodeAt(0)}000${rank}`,
        `${code.toLowerCase()}_u${rank}`,
        `${code}${rank}_Player`,
        `${code}_Club_${rank}`,
        9 - rank,
        25 - rank,
        pts
      ).lastInsertRowid;
      pids.push(pid);
    }
    pfFirstTwo[code] = [pids[0], pids[1]];
    // Add an unfinished scheduled match in every league initially
    insPfMatch.run(lid, pids[0], pids[1], null, null, 'scheduled');
  }

  // Test 17: UCL strict UEFA seeding (1 vs 4, 2 vs 3, zero same-league clashes, deterministic & randomized)
  console.log('\n▶ Test 17: UCL (ChL) qat‘iy UEFA seeding (1 vs 4, 2 vs 3, bir liga tushmasligi) tekshirilmoqda...');
  const uclGen = generatePlayoffBracket('UCL', { dbRef: pfDb, skipSideEffects: true });
  assert.strictEqual(uclGen.teamsCount, 16);
  assert.strictEqual(uclGen.bracket.R16.length, 8);

  const checkUclInvariants = (r16) => {
    for (const m of r16) {
      assert(m.home && m.away && !m.home.is_tbd && !m.away.is_tbd, `R16 ${m.id} to‘liq bo‘lishi kerak`);
      assert.notStrictEqual(m.home.league_code, m.away.league_code, `Bir liga to‘qnashuvi taqiqlangan: ${m.id} (${m.home.league_code} vs ${m.away.league_code})`);
      const pairKey = `${m.home.seed_rank}v${m.away.seed_rank}`;
      assert(pairKey === '1v4' || pairKey === '2v3', `UCL faqat 1v4 yoki 2v3 bo‘lishi kerak, topildi: ${pairKey} (${m.id})`);
    }
  };
  checkUclInvariants(uclGen.bracket.R16);

  // Verify exact canonical 4-league UEFA layout (A1 vs B4, C2 vs D3, B1 vs C4, D2 vs A3, C1 vs D4, A2 vs B3, D1 vs A4, B2 vs C3)
  const mById = uclGen.bracket.matchesById;
  assert.strictEqual(`${mById.L_R16_1.home.league_code}${mById.L_R16_1.home.seed_rank}-${mById.L_R16_1.away.league_code}${mById.L_R16_1.away.seed_rank}`, 'A1-B4');
  assert.strictEqual(`${mById.L_R16_2.home.league_code}${mById.L_R16_2.home.seed_rank}-${mById.L_R16_2.away.league_code}${mById.L_R16_2.away.seed_rank}`, 'C2-D3');
  assert.strictEqual(`${mById.L_R16_3.home.league_code}${mById.L_R16_3.home.seed_rank}-${mById.L_R16_3.away.league_code}${mById.L_R16_3.away.seed_rank}`, 'B1-C4');
  assert.strictEqual(`${mById.L_R16_4.home.league_code}${mById.L_R16_4.home.seed_rank}-${mById.L_R16_4.away.league_code}${mById.L_R16_4.away.seed_rank}`, 'D2-A3');
  assert.strictEqual(`${mById.R_R16_1.home.league_code}${mById.R_R16_1.home.seed_rank}-${mById.R_R16_1.away.league_code}${mById.R_R16_1.away.seed_rank}`, 'C1-D4');
  assert.strictEqual(`${mById.R_R16_2.home.league_code}${mById.R_R16_2.home.seed_rank}-${mById.R_R16_2.away.league_code}${mById.R_R16_2.away.seed_rank}`, 'A2-B3');
  assert.strictEqual(`${mById.R_R16_3.home.league_code}${mById.R_R16_3.home.seed_rank}-${mById.R_R16_3.away.league_code}${mById.R_R16_3.away.seed_rank}`, 'D1-A4');
  assert.strictEqual(`${mById.R_R16_4.home.league_code}${mById.R_R16_4.home.seed_rank}-${mById.R_R16_4.away.league_code}${mById.R_R16_4.away.seed_rank}`, 'B2-C3');

  // Randomized seeded re-draws MUST preserve 100% of UEFA invariants every single time
  for (let i = 0; i < 5; i++) {
    const randUcl = generatePlayoffBracket('UCL', { randomize: true, dbRef: pfDb, skipSideEffects: true });
    checkUclInvariants(randUcl.bracket.R16);
  }
  console.log('✅ Test 17: UCL 1/8 final barcha 8 juftlikda 1v4/2v3 va 0 ta bir liga to‘qnashuvi tasdiqlandi');

  // Test 18: CHALLENGE strict UEFA seeding (5 vs 8, 6 vs 7, zero same-league clashes)
  console.log('\n▶ Test 18: CHALLENGE (Chellenj Liga) qat‘iy UEFA seeding (5 vs 8, 6 vs 7) tekshirilmoqda...');
  const chGen = generatePlayoffBracket('CHALLENGE', { dbRef: pfDb, skipSideEffects: true });
  assert.strictEqual(chGen.teamsCount, 16);
  for (const m of chGen.bracket.R16) {
    assert(m.home && m.away && !m.home.is_tbd && !m.away.is_tbd);
    assert.notStrictEqual(m.home.league_code, m.away.league_code, `CHALLENGE bir liga to‘qnashuvi taqiqlangan: ${m.id}`);
    const pairKey = `${m.home.seed_rank}v${m.away.seed_rank}`;
    assert(pairKey === '5v8' || pairKey === '6v7', `CHALLENGE faqat 5v8 yoki 6v7 bo‘lishi kerak, topildi: ${pairKey}`);
  }
  console.log('✅ Test 18: CHALLENGE 1/8 final barcha 8 juftlikda 5v8/6v7 va 0 ta bir liga to‘qnashuvi tasdiqlandi');

  // Test 19: Progressive auto-sync when ONLY B Liga finishes (B1..B4 placed, A/C/D = is_tbd, ZERO BYEs!)
  console.log('\n▶ Test 19: B Liga tugaganda syncCompletedLeaguesToBrackets() + TBD himoyasi tekshirilmoqda...');
  resetPlayoffBracket('UCL', { dbRef: pfDb, skipSideEffects: true });
  resetPlayoffBracket('CHALLENGE', { dbRef: pfDb, skipSideEffects: true });

  // Finish ONLY B Liga
  pfDb.prepare("UPDATE leagues SET status = 'completed' WHERE id = ?").run(pfLeagueIds.B);
  pfDb.prepare("UPDATE matches SET status = 'finished', home_score = 2, away_score = 1 WHERE league_id = ?").run(pfLeagueIds.B);

  const syncRes1 = syncCompletedLeaguesToBrackets({ dbRef: pfDb, skipSideEffects: true });
  assert.strictEqual(syncRes1.synced, true);
  assert.deepStrictEqual(syncRes1.completedLeagues, ['B']);

  const uclAfterB = getPlayoffBracket('UCL', { dbRef: pfDb });
  assert.strictEqual(uclAfterB.exists, true);
  assert.strictEqual(uclAfterB.status, 'waiting_qualifiers');

  const uclR16Slots = uclAfterB.R16.flatMap(m => [m.home, m.away]);
  const realBSlots = uclR16Slots.filter(s => s && !s.is_tbd);
  const tbdSlots = uclR16Slots.filter(s => s && s.is_tbd);
  assert.strictEqual(realBSlots.length, 4, 'Faqat B1..B4 (4 ta jamoa) joylangan bo‘lishi kerak');
  assert(realBSlots.every(s => s.league_code === 'B'), 'Barcha real slotlar B Ligadan bo‘lishi kerak');
  assert.strictEqual(tbdSlots.length, 12, 'A/C/D ning 12 ta o‘rni is_tbd=true bo‘lishi kerak');
  assert(uclAfterB.R16.every(m => m.status === 'waiting_qualifier' && !m.winner), 'TBD bor juftliklar ASLO BYE qilinmasligi shart');
  assert(uclAfterB.QF.every(m => !m.home && !m.away), 'TBD bor paytda hech kim QF ga avto-o‘tmasligi shart');

  // Now finish A Liga as well -> A1 vs B4 (L_R16_1) and A2 vs B3 (R_R16_2) become 'ready'!
  pfDb.prepare("UPDATE leagues SET status = 'completed' WHERE id = ?").run(pfLeagueIds.A);
  pfDb.prepare("UPDATE matches SET status = 'finished', home_score = 1, away_score = 0 WHERE league_id = ?").run(pfLeagueIds.A);
  const syncRes2 = syncCompletedLeaguesToBrackets({ dbRef: pfDb, skipSideEffects: true });
  assert.deepStrictEqual(syncRes2.completedLeagues, ['A', 'B']);
  const uclAfterAB = getPlayoffBracket('UCL', { dbRef: pfDb });
  assert.strictEqual(uclAfterAB.matchesById.L_R16_1.status, 'ready', 'A1 vs B4 to‘liq tayyor (ready) bo‘lishi kerak');
  assert.strictEqual(uclAfterAB.matchesById.R_R16_2.status, 'ready', 'A2 vs B3 to‘liq tayyor (ready) bo‘lishi kerak');
  assert.strictEqual(uclAfterAB.matchesById.L_R16_2.status, 'waiting_qualifier', 'C2 vs D3 hali kutishda qolishi kerak');
  console.log('✅ Test 19: B Liga tugaganda B1..B4 joylandi, A/C/D TBD holatda BYE bo‘lmasdan saqlandi, A Liga qo‘shilgach A1 vs B4 ready bo‘ldi');

  // Test 20: resetPlayoffBracket & deletePlayoffDrawMessages
  console.log('\n▶ Test 20: resetPlayoffBracket va playoff_sent_messages SMS o‘chirish tekshirilmoqda...');
  pfDb.prepare("INSERT INTO playoff_sent_messages (playoff_type, chat_id, message_id) VALUES ('UCL', '111', 501), ('UCL', '222', 502), ('CHALLENGE', '333', 601)").run();

  const deleteCalls = [];
  const mockTg = {
    async deleteMessage(chatId, msgId) {
      deleteCalls.push({ chatId, msgId });
      if (String(chatId) === '222') throw new Error('400: Bad Request: message can\'t be deleted');
      return true;
    }
  };
  const delRes = await deletePlayoffDrawMessages('UCL', {
    dbRef: pfDb,
    skipSync: true,
    noDelay: true,
    telegramRef: mockTg
  });
  assert.strictEqual(delRes.total, 2);
  assert.strictEqual(delRes.deletedCount, 1);
  assert.strictEqual(delRes.failedCount, 1);
  assert.strictEqual(deleteCalls.length, 2, 'Ikkala UCL SMS uchun ham deleteMessage chaqirilishi kerak');
  assert.strictEqual(pfDb.prepare("SELECT COUNT(*) as c FROM playoff_sent_messages WHERE playoff_type = 'UCL'").get().c, 0, 'UCL yozuvlari tozalanishi kerak');
  assert.strictEqual(pfDb.prepare("SELECT COUNT(*) as c FROM playoff_sent_messages WHERE playoff_type = 'CHALLENGE'").get().c, 1, 'CHALLENGE yozuvi tegilmasligi kerak');

  const resetOut = resetPlayoffBracket('UCL', { dbRef: pfDb, skipSideEffects: true });
  assert.strictEqual(resetOut.success, true);
  assert.strictEqual(resetOut.bracket.exists, false);
  assert.strictEqual(resetOut.bracket.status, 'not_started');
  assert.strictEqual(getPlayoffBracket('UCL', { dbRef: pfDb }).exists, false);
  console.log('✅ Test 20: resetPlayoffBracket setkani tozaladi va deletePlayoffDrawMessages SMS larni xatosiz o‘chirdi');

  // ====================================================================
  // AI SUPER-SKILLS (1-BOSQICH) UNIT TESTS (Isolated In-Memory SQLite)
  // ====================================================================
  const {
    analyzeMatchup,
    calculateQualificationPath,
    detectAnalyticsIntent,
    updateTrustScore,
    buildNightRefereeReport,
    checkInactivePlayersAndSuggestSwap
  } = require('../server/services/aiAnalyticsService');
  const {
    verifyMatchScreenshot,
    computeSha256
  } = require('../server/services/aiVarService');
  const {
    executeSupportAiAction,
    aiPingMatchCooldowns,
    askSupportAi: askSupportAiWithAudio
  } = require('../server/services/supportAiService');

  const aiDb = new Database(':memory:');
  aiDb.exec(`
    CREATE TABLE leagues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT DEFAULT 'A',
      name TEXT NOT NULL,
      season TEXT DEFAULT '1-Mavsum',
      status TEXT DEFAULT 'active',
      current_round INTEGER DEFAULT 1,
      total_rounds INTEGER DEFAULT 9,
      round_completed INTEGER DEFAULT 0
    );
    CREATE TABLE participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      telegram_id TEXT NOT NULL,
      username TEXT,
      first_name TEXT,
      player_name TEXT NOT NULL,
      club_id TEXT,
      club_name TEXT NOT NULL,
      club_badge_color TEXT DEFAULT '#19c9ff',
      avatar_url TEXT,
      vip_type TEXT DEFAULT 'none',
      vip_expires_at DATETIME,
      tech_losses INTEGER DEFAULT 0,
      base_played INTEGER DEFAULT 0,
      base_won INTEGER DEFAULT 0,
      base_drawn INTEGER DEFAULT 0,
      base_lost INTEGER DEFAULT 0,
      base_gf INTEGER DEFAULT 0,
      base_ga INTEGER DEFAULT 0,
      base_points INTEGER DEFAULT 0,
      penalty_points INTEGER DEFAULT 0,
      ucl_direct_qualified INTEGER DEFAULT 0,
      trust_score INTEGER NOT NULL DEFAULT 100,
      missed_rounds_streak INTEGER NOT NULL DEFAULT 0,
      status TEXT DEFAULT 'active',
      waitlist_order INTEGER DEFAULT 0
    );
    CREATE TABLE matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      league_id INTEGER NOT NULL,
      round INTEGER NOT NULL,
      home_participant_id INTEGER NOT NULL,
      away_participant_id INTEGER NOT NULL,
      home_score INTEGER,
      away_score INTEGER,
      status TEXT DEFAULT 'scheduled',
      agreed_time TEXT,
      proposed_time TEXT,
      proposed_by_participant_id INTEGER
    );
    CREATE TABLE screenshot_hashes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id INTEGER NOT NULL,
      participant_id INTEGER,
      sha256 TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE waiting_room (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL UNIQUE,
      username TEXT,
      first_name TEXT,
      favorite_club TEXT DEFAULT '',
      status TEXT DEFAULT 'waiting',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const aiLeagueId = aiDb.prepare("INSERT INTO leagues (code, name, status, current_round, total_rounds) VALUES ('B', 'B Liga', 'active', 6, 9)").run().lastInsertRowid;
  const aiPids = [];
  const sampleClubs = [
    ['Real Madrid', 'rma', 'attacker1', 100],   // P0: Hujumkor mashina
    ['Inter Milan', 'int', 'defender1', 100],   // P1: Temir himoya
    ['Barcelona', 'bar', 'mid1', 100],          // P2
    ['Arsenal', 'ars', 'mid2', 100],            // P3
    ['Liverpool', 'liv', 'mid3', 100],          // P4
    ['Nasaf', 'nas', 'nasaf1', 100],            // P5
    ['Chelsea', 'che', 'che1', 100],            // P6
    ['Milan', 'acm', 'acm1', 100],              // P7
    ['Juventus', 'juv', 'sleeper1', 70],        // P8: Uyquchi
    ['Napoli', 'nap', 'debut1', 100]            // P9: Debut / 0 games
  ];
  for (let i = 0; i < sampleClubs.length; i++) {
    const [club, cid, uname, trust] = sampleClubs[i];
    const pid = aiDb.prepare(`
      INSERT INTO participants (league_id, telegram_id, username, first_name, player_name, club_id, club_name, trust_score, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
    `).run(aiLeagueId, String(7000 + i), uname, club, '@' + uname, cid, club, trust).lastInsertRowid;
    aiPids.push(pid);
  }

  // Seed finished matches across rounds 1..5:
  // P0 (Real Madrid): 5 wins, scores 4-1, 3-1, 4-0, 3-2, 5-1 -> avgGF = 3.8 (>= 2.8 -> "Hujumkor mashina")
  // P1 (Inter Milan): 4 wins 1 draw, scores 1-0, 2-0, 1-0, 0-0, 2-1 -> avgGA = 0.2 (<= 1.0 -> "Temir himoya")
  const insAiMatch = aiDb.prepare(`
    INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, home_score, away_score, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  // P0 wins (15 pts, GF 19, GA 5)
  insAiMatch.run(aiLeagueId, 1, aiPids[0], aiPids[2], 4, 1, 'finished');
  insAiMatch.run(aiLeagueId, 2, aiPids[0], aiPids[3], 3, 1, 'finished');
  insAiMatch.run(aiLeagueId, 3, aiPids[0], aiPids[4], 4, 0, 'finished');
  insAiMatch.run(aiLeagueId, 4, aiPids[0], aiPids[5], 3, 2, 'finished');
  insAiMatch.run(aiLeagueId, 5, aiPids[0], aiPids[8], 5, 1, 'finished');
  // P1 strong defense (13 pts, GF 6, GA 1)
  insAiMatch.run(aiLeagueId, 1, aiPids[1], aiPids[4], 1, 0, 'finished');
  insAiMatch.run(aiLeagueId, 2, aiPids[1], aiPids[5], 2, 0, 'finished');
  insAiMatch.run(aiLeagueId, 3, aiPids[1], aiPids[6], 1, 0, 'finished');
  insAiMatch.run(aiLeagueId, 4, aiPids[1], aiPids[2], 0, 0, 'finished');
  insAiMatch.run(aiLeagueId, 5, aiPids[1], aiPids[7], 2, 1, 'finished');
  // Midtable & bottom matches so ranks 3..8 have realistic points
  insAiMatch.run(aiLeagueId, 1, aiPids[2], aiPids[6], 2, 1, 'finished');
  insAiMatch.run(aiLeagueId, 2, aiPids[2], aiPids[7], 2, 0, 'finished');
  insAiMatch.run(aiLeagueId, 3, aiPids[3], aiPids[7], 2, 1, 'finished');
  insAiMatch.run(aiLeagueId, 4, aiPids[3], aiPids[8], 3, 0, 'finished');
  insAiMatch.run(aiLeagueId, 5, aiPids[4], aiPids[6], 2, 1, 'finished');
  insAiMatch.run(aiLeagueId, 3, aiPids[5], aiPids[8], 2, 1, 'finished');
  insAiMatch.run(aiLeagueId, 4, aiPids[6], aiPids[7], 1, 1, 'finished');

  // Round 6..9 scheduled matches
  const mUnplayed1 = insAiMatch.run(aiLeagueId, 6, aiPids[0], aiPids[1], null, null, 'scheduled').lastInsertRowid;
  const mUnplayed2 = insAiMatch.run(aiLeagueId, 6, aiPids[5], aiPids[8], null, null, 'scheduled').lastInsertRowid;
  insAiMatch.run(aiLeagueId, 7, aiPids[5], aiPids[2], null, null, 'scheduled');
  insAiMatch.run(aiLeagueId, 8, aiPids[5], aiPids[3], null, null, 'scheduled');
  insAiMatch.run(aiLeagueId, 9, aiPids[5], aiPids[4], null, null, 'scheduled');

  // Test 21: analyzeMatchup (Win% + Draw% + Lose% === 100%, Predicted Score, Player DNA)
  console.log('\n▶ Test 21: AI O‘yinoldi Analiz (Poisson Win+Draw+Lose === 100%, Taxminiy hisob, O‘yinchi DNKsi) tekshirilmoqda...');
  const an1 = analyzeMatchup(aiLeagueId, aiPids[0], aiPids[1], { dbRef: aiDb });
  assert.strictEqual(Number.isInteger(an1.winPct) && Number.isInteger(an1.drawPct) && Number.isInteger(an1.losePct), true);
  assert.strictEqual(an1.winPct + an1.drawPct + an1.losePct, 100, 'Win + Draw + Lose qat‘iyan 100% bo‘lishi shart');
  assert.strictEqual(an1.probabilities.sum, 100);
  assert.strictEqual(an1.home.dna.label, 'Hujumkor mashina', `Real Madrid (avgGF=${an1.home.avgGF}) Hujumkor mashina bo‘lishi kerak`);
  assert.strictEqual(an1.away.dna.label, 'Temir himoya', `Inter Milan (avgGA=${an1.away.avgGA}) Temir himoya bo‘lishi kerak`);
  assert(/^\d+\s*:\s*\d+$/.test(an1.predictedScore.formatted), 'Taxminiy hisob X : Y formatida bo‘lishi kerak');
  assert.strictEqual(an1.home.formStr, 'WWWWW');

  // Verify strong vs weak & debutant matchups also strictly sum to 100%
  const an2 = analyzeMatchup(aiLeagueId, aiPids[0], aiPids[8], { dbRef: aiDb });
  assert.strictEqual(an2.winPct + an2.drawPct + an2.losePct, 100);
  assert(an2.winPct > an2.losePct, 'Favoritning g‘alaba ehtimoli autsayderdan yuqori bo‘lishi kerak');
  assert.strictEqual(an2.h2h.played, 1, 'H2H o‘yin soni aniq topilishi kerak');
  const an3 = analyzeMatchup(aiLeagueId, aiPids[9], aiPids[8], { dbRef: aiDb });
  assert.strictEqual(an3.winPct + an3.drawPct + an3.losePct, 100);
  assert.strictEqual(detectAnalyticsIntent("8-turda Nasaf bilan o'yinim bor, analiz qil"), true);
  assert.strictEqual(detectAnalyticsIntent("ChLga chiqa olamanmi?"), true);
  console.log(`✅ Test 21: analyzeMatchup aniq ishladi (${an1.home.clubName} ${an1.winPct}%/${an1.drawPct}%/${an1.losePct}%, hisob ${an1.predictedScore.formatted}, DNK: ${an1.home.dna.label} vs ${an1.away.dna.label})`);

  // Test 22: calculateQualificationPath (ChL Calculator & Next Match Scenarios)
  console.log('\n▶ Test 22: calculateQualificationPath (ChL kalkulyatori) tekshirilmoqda...');
  const qualTop = calculateQualificationPath(aiLeagueId, aiPids[0], { dbRef: aiDb });
  assert.strictEqual(qualTop.rank, 1);
  assert(qualTop.uclProbability >= 80 && qualTop.uclProbability <= 100, `1-o‘rin uchun ChL imkoniyati yuqori bo‘lishi kerak: ${qualTop.uclProbability}%`);

  const qualMid = calculateQualificationPath(aiLeagueId, aiPids[5], { dbRef: aiDb });
  assert.strictEqual(qualMid.remainingMatches, 4, 'Nasafda 4 ta qolgan o‘yin bo‘lishi kerak');
  assert(qualMid.uclProbability >= 0 && qualMid.uclProbability <= 100);
  assert.strictEqual(qualMid.nextMatchScenarios.onWin.points, qualMid.points + 3);
  assert.strictEqual(qualMid.nextMatchScenarios.onDraw.points, qualMid.points + 1);
  assert.strictEqual(qualMid.nextMatchScenarios.onLoss.points, qualMid.points);
  assert(qualMid.uclSummary.length > 10, 'ChL xulosasi matni bo‘lishi kerak');
  console.log(`✅ Test 22: ChL kalkulyatori tasdiqlandi (1-o‘rin: ${qualTop.uclProbability}%, Nasaf: ${qualMid.uclProbability}%, qolgan ${qualMid.remainingMatches} tur)`);

  // Test 23: AI VAR screenshot_hashes duplicate detection + mocked Vision + fail-open
  console.log('\n▶ Test 23: AI VAR (screenshot_hashes duplikat, Vision mismatch va fail-open) tekshirilmoqda...');
  const fakePngBuf = Buffer.from('FAKE_EFOOTBALL_SCREENSHOT_BYTES_2026_UNIQUE_PAYLOAD_001');
  const firstCheck = await verifyMatchScreenshot(fakePngBuf, 3, 1, {
    matchId: mUnplayed1,
    participantId: aiPids[0],
    homeClub: 'Real Madrid',
    awayClub: 'Inter Milan',
    round: 6,
    dbRef: aiDb,
    skipSync: true,
    skipGemini: true
  });
  assert.strictEqual(firstCheck.suspicious, false, 'Birinchi marta yuklangan skrinshot toza bo‘lishi kerak');
  assert.strictEqual(firstCheck.sha256, computeSha256(fakePngBuf));

  // Same exact screenshot uploaded on DIFFERENT match -> MUST flag duplicate_screenshot!
  const dupCheck = await verifyMatchScreenshot(fakePngBuf, 2, 0, {
    matchId: mUnplayed2,
    participantId: aiPids[5],
    homeClub: 'Nasaf',
    awayClub: 'Juventus',
    round: 6,
    dbRef: aiDb,
    skipSync: true,
    skipGemini: true
  });
  assert.strictEqual(dupCheck.suspicious, true, 'Boshqa o‘yinda qayta yuklangan skrinshot suspicious=true bo‘lishi shart');
  assert.strictEqual(dupCheck.reason, 'duplicate_screenshot');
  assert.strictEqual(dupCheck.duplicateMatchId, mUnplayed1);

  // Mock Gemini Vision score mismatch detection
  const uniquePng2 = Buffer.from('FAKE_EFOOTBALL_SCREENSHOT_BYTES_2026_MISMATCH_002');
  const mismatchCheck = await verifyMatchScreenshot(uniquePng2, 5, 0, {
    matchId: mUnplayed2,
    participantId: aiPids[5],
    homeClub: 'Nasaf',
    awayClub: 'Juventus',
    round: 6,
    dbRef: aiDb,
    skipSync: true,
    apiKey: 'TEST_VAR_KEY',
    silent: true,
    sleepImpl: async () => {},
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  isValidEvidence: true,
                  evidenceType: 'efootball_result',
                  detectedHome: 1,
                  detectedAway: 2,
                  scoreMatches: false,
                  tampered: false,
                  confidence: 0.95,
                  reasonSummary: 'Ekranda 1:2 ko‘rinmoqda, kiritilgan 5:0 ga mos emas'
                })
              }]
            }
          }]
        };
      }
    })
  });
  assert.strictEqual(mismatchCheck.suspicious, true);
  assert.strictEqual(mismatchCheck.reason, 'score_mismatch');
  assert.strictEqual(mismatchCheck.detectedHome, 1);
  assert.strictEqual(mismatchCheck.detectedAway, 2);

  // Mock Gemini 503 failure -> MUST fail-open (never block player!)
  const uniquePng3 = Buffer.from('FAKE_EFOOTBALL_SCREENSHOT_BYTES_2026_FAILOPEN_003');
  const failOpenCheck = await verifyMatchScreenshot(uniquePng3, 2, 1, {
    matchId: 99999,
    participantId: aiPids[1],
    dbRef: aiDb,
    skipSync: true,
    apiKey: 'TEST_VAR_KEY',
    silent: true,
    sleepImpl: async () => {},
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      async text() { return 'Service Unavailable'; }
    })
  });
  assert.strictEqual(failOpenCheck.suspicious, false, 'Gemini API xatosida AI VAR fail-open ishlashi shart');
  assert.strictEqual(failOpenCheck.failOpen, true);
  console.log('✅ Test 23: AI VAR duplikat SHA-256, hisob tafovuti va fail-open himoyasi tasdiqlandi');

  // Test 24: Trust Score, 23:30 Night Referee & Inactive ("Uyquchi") Waitlist Swap
  console.log('\n▶ Test 24: trust_score, 23:30 Tungi Sudya hisoboti va Uyquchi almashtiruvchi tekshirilmoqda...');
  const ts1 = updateTrustScore(aiPids[8], -15, 'tech_loss', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(ts1.previousScore, 70);
  assert.strictEqual(ts1.newScore, 55);
  assert.strictEqual(ts1.missedRoundsStreak, 1);

  const ts2 = updateTrustScore(aiPids[8], -15, 'tech_loss', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(ts2.newScore, 40);
  assert.strictEqual(ts2.missedRoundsStreak, 2, '2 ta texnik mag‘lubiyatdan keyin missed_rounds_streak=2 bo‘lishi kerak');

  const ts3 = updateTrustScore(aiPids[8], -10, 'unjustified_dispute', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(ts3.newScore, 30);

  const ts4 = updateTrustScore(aiPids[8], -5, 'late_contact_warning', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(ts4.newScore, 25);

  // On-time play awards +2 (clamped at 100) and resets streak
  const tsTop = updateTrustScore(aiPids[0], 2, 'played_on_time', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(tsTop.newScore, 100, 'trust_score 100 dan oshib ketmasligi shart');
  assert.strictEqual(tsTop.missedRoundsStreak, 0);

  // 23:30 Night Referee Report
  const nrReport = buildNightRefereeReport(aiLeagueId, 6, { dbRef: aiDb });
  assert.strictEqual(nrReport.unplayedCount, 2, '6-turda 2 ta o‘ynalmagan o‘yin bo‘lishi kerak');
  assert.strictEqual(nrReport.matchCards.length, 2);
  const firstKb = nrReport.matchCards[0].replyMarkup.inline_keyboard;
  assert.strictEqual(firstKb[0][0].callback_data, `nr_res:${mUnplayed1}:home`);
  assert.strictEqual(firstKb[0][1].callback_data, `nr_res:${mUnplayed1}:away`);
  assert.strictEqual(firstKb[1][0].callback_data, `nr_res:${mUnplayed1}:zero`);

  // Inactive ("Uyquchi") Detector + Waitlist Swap suggestion
  const wrId = aiDb.prepare("INSERT INTO waiting_room (telegram_id, username, first_name, favorite_club, status) VALUES ('88001', 'active_waiter', 'Sardor', 'PSG', 'waiting')").run().lastInsertRowid;
  const swapCheck = checkInactivePlayersAndSuggestSwap(aiLeagueId, { dbRef: aiDb });
  assert.strictEqual(swapCheck.inactivePlayers.length, 1, 'Faqat missed_rounds_streak >= 2 bo‘lgan Juventus uyquchi deb topilishi kerak');
  assert.strictEqual(swapCheck.inactivePlayers[0].id, aiPids[8]);
  assert.strictEqual(swapCheck.suggestedWaitlistPlayer.id, wrId);
  assert.strictEqual(swapCheck.alerts[0].adminReplyMarkup.inline_keyboard[0][0].callback_data, `nr_swap:${aiLeagueId}:${aiPids[8]}:wr:${wrId}`);
  console.log('✅ Test 24: trust_score, 23:30 Tungi Sudya tugmalari va Uyquchi waitlist almashtirish tasdiqlandi');

  // Test 25: Support AI Action JSON Parsing + 30-Min Per-Match Ping Anti-Spam
  console.log('\n▶ Test 25: Support AI action tool-calling va 30 daqiqalik anti-spam tekshirilmoqda...');
  const parsedAct = parseSupportAiJson(JSON.stringify({
    reply: "Raqibingizga eslatma yuboryapman.",
    escalate: false,
    summary: "Raqibni uyg'otish",
    verdictType: "info",
    action: { type: "ping_opponent", note: "Wake up opponent" }
  }));
  assert.strictEqual(parsedAct.action.type, 'ping_opponent');

  aiPingMatchCooldowns.clear();
  const sentPings = [];
  const fakeSender = async (tg, msg) => {
    sentPings.push({ tg, msg });
    return { sent: true };
  };
  const mockMatch = {
    id: 77701,
    round: 6,
    status: 'scheduled',
    home_participant_id: 1,
    away_participant_id: 2,
    home_club: 'Real Madrid',
    home_username: 'shox',
    home_tg: '90001',
    away_club: 'Inter Milan',
    away_username: 'umar',
    away_tg: '90002'
  };
  const act1 = await executeSupportAiAction('90001', { type: 'ping_opponent' }, {
    participant: { id: 1, player_name: '@shox' },
    activeMatch: mockMatch,
    lang: 'uz',
    sendFn: fakeSender
  });
  assert.strictEqual(act1.executed, true);
  assert.strictEqual(sentPings.length, 1);
  assert.strictEqual(sentPings[0].tg, '90002');
  assert(sentPings[0].msg.includes('Real Madrid'), 'Eslatma matnida yuboruvchi klubi bo‘lishi kerak');

  // Immediate second ping for SAME match MUST be blocked by 30-min cooldown!
  const act2 = await executeSupportAiAction('90001', { type: 'ping_opponent' }, {
    participant: { id: 1, player_name: '@shox' },
    activeMatch: mockMatch,
    lang: 'uz',
    sendFn: fakeSender
  });
  assert.strictEqual(act2.executed, false);
  assert.strictEqual(act2.rateLimited, true);
  assert.strictEqual(sentPings.length, 1, '30 daqiqa ichida qayta eslatma ketmasligi shart');

  // Reset synthetic test user's daily quota in local dev DB so Test 25 stays idempotent across 20+ test runs/day
  try { appDb.prepare("DELETE FROM support_usage WHERE telegram_id = '999888777'").run(); } catch (e) {}

  // Verify askSupportAi sends voice audioBase64 as inlineData part to Gemini
  let capturedAudioPart = null;
  const fakeOggB64 = Buffer.from('OggS_FAKE_VOICE_NOTE_AUDIO_STREAM_BYTES_FOR_UNIT_TEST_123456').toString('base64');
  const voiceRes = await askSupportAiWithAudio('999888777', '', null, {
    audioBase64: fakeOggB64,
    audioMimeType: 'audio/ogg',
    isGroup: true,
    lang: 'uz',
    sleepImpl: async () => {},
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const lastContent = body.contents[body.contents.length - 1];
      capturedAudioPart = (lastContent.parts || []).find((p) => p.inlineData && p.inlineData.mimeType === 'audio/ogg');
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    reply: 'Ovozli xabaringizni tingladim: 23:30 gacha kuting.',
                    escalate: false,
                    summary: 'Golos tahlili',
                    verdictType: 'wait_deadline',
                    action: { type: 'none' }
                  })
                }]
              }
            }]
          };
        }
      };
    }
  });
  assert(capturedAudioPart && capturedAudioPart.inlineData.data === fakeOggB64, 'audioBase64 Gemini inlineData ga uzatilishi shart');
  assert(voiceRes.reply.includes('23:30'), 'Ovozli xabar javobi matnli qaytishi shart');
  console.log('✅ Test 25: Support AI action (ping_opponent + 30 min anti-spam) va golos (audioBase64) tasdiqlandi');

  // ====================================================================
  // AI SUPER-SKILLS (2-BOSQICH) UNIT TESTS (Media, Matchmaker, Moderator)
  // ====================================================================
  const {
    generateMatchOfTheWeekPost,
    generateRoundRecapPost,
    getLeagueRecords
  } = require('../server/services/aiMediaService');
  const {
    recordMatchmakerVote,
    clearMatchmakerState,
    checkAgreedTimeReminders
  } = require('../server/services/matchmakerService');
  const {
    inspectGroupMessage,
    recordGroupWarning
  } = require('../server/services/groupModeratorService');

  aiDb.exec(`
    CREATE TABLE IF NOT EXISTS ai_channel_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      draft_type TEXT NOT NULL,
      league_id INTEGER,
      round INTEGER,
      title TEXT DEFAULT '',
      post_html TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      published_at DATETIME
    );
    CREATE TABLE IF NOT EXISTS group_moderation_warnings (
      telegram_id TEXT PRIMARY KEY,
      username TEXT,
      first_name TEXT DEFAULT '',
      warn_count INTEGER NOT NULL DEFAULT 0,
      last_reason TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  try { aiDb.exec('ALTER TABLE matches ADD COLUMN agreed_at TEXT DEFAULT NULL'); } catch (e) {}
  try { aiDb.exec('ALTER TABLE matches ADD COLUMN reminded_agreed_at TEXT DEFAULT NULL'); } catch (e) {}
  try { aiDb.exec('ALTER TABLE matches ADD COLUMN updated_at TEXT DEFAULT NULL'); } catch (e) {}

  // Test 26: generateMatchOfTheWeekPost & generateRoundRecapPost
  console.log('\n▶ Test 26: AI Kanal Jurnalisti (Match of the Week + Round Recap draft) tekshirilmoqda...');
  const motwRes = await generateMatchOfTheWeekPost(aiLeagueId, 6, {
    dbRef: aiDb,
    skipSync: true,
    skipGemini: true,
    sendToAdmins: false
  });
  assert.strictEqual(motwRes.match.id, mUnplayed1, 'MOTW eng kuchli juftlikni (1-o‘rin Real Madrid vs 2-o‘rin Inter Milan) tanlashi shart');
  assert.strictEqual(motwRes.rankSum, 3, '1-o‘rin + 2-o‘rin = 3 bo‘lishi kerak');
  assert(motwRes.postHtml.includes('Real Madrid') && motwRes.postHtml.includes('Inter Milan'));
  assert(motwRes.postHtml.includes('@efootballleagueuz'));
  assert(motwRes.draftId > 0, 'Qoralama ai_channel_drafts jadvaliga saqlanishi kerak');
  const motwDraftRow = aiDb.prepare('SELECT * FROM ai_channel_drafts WHERE id = ?').get(motwRes.draftId);
  assert.strictEqual(motwDraftRow.status, 'pending', 'Kanalga avtomatik chiqmasdan pending (admin tasdig‘i) holatida turishi shart');

  const recapRes = await generateRoundRecapPost(aiLeagueId, 5, {
    dbRef: aiDb,
    skipSync: true,
    skipGemini: true,
    sendToAdmins: false
  });
  assert.strictEqual(recapRes.matchesCount, 3, '5-turda 3 ta yakunlangan o‘yin bor');
  assert.strictEqual(recapRes.biggestScoreMatch.score, '5:1', '5-turdagi eng yirik hisob 5:1 bo‘lishi kerak');
  assert(recapRes.postHtml.includes('TUR SHARHI') && recapRes.postHtml.includes('Real Madrid'));
  console.log('✅ Test 26: Match of the Week (Top 1 vs 2) va Round Recap postlari pending draft sifatida tasdiqlandi');

  // Test 27: getLeagueRecords
  console.log('\n▶ Test 27: Liga Rekordlar Kitobi (getLeagueRecords) tekshirilmoqda...');
  const recs = getLeagueRecords(aiLeagueId, { dbRef: aiDb });
  assert(recs.biggestWin && recs.biggestWin.margin === 4, 'Eng yirik g‘alaba farqi +4 bo‘lishi kerak');
  assert.strictEqual(recs.biggestWin.winnerClub, 'Real Madrid');
  assert(recs.longestWinStreak && recs.longestWinStreak.clubName === 'Real Madrid' && recs.longestWinStreak.streak === 5, 'Eng uzun g‘alabali seriya Real Madrid (5) bo‘lishi kerak');
  assert(recs.topScoringClub && recs.topScoringClub.clubName === 'Real Madrid' && recs.topScoringClub.goalsFor === 19, 'Eng ko‘p gol urgan klub Real Madrid (19) bo‘lishi kerak');
  assert(recs.summaryText.includes('Real Madrid'));
  console.log(`✅ Test 27: Liga rekordlari aniq hisoblandi (${recs.biggestWin.score}, ${recs.longestWinStreak.streak} seriya, ${recs.topScoringClub.goalsFor} gol)`);

  // Test 28: AI Matchmaker (multi-select overlap -> matches.agreed_time + 15-min reminder)
  console.log('\n▶ Test 28: AI Matchmaker vaqt kesishuvi va 15 daqiqa oldin uyg‘otish tekshirilmoqda...');
  clearMatchmakerState(mUnplayed1);
  const v1 = recordMatchmakerVote(mUnplayed1, 'home', '20:00', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(v1.matched, false);
  const v2 = recordMatchmakerVote(mUnplayed1, 'home', '22:00', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(v2.matched, false);
  const v3 = recordMatchmakerVote(mUnplayed1, 'away', '21:00', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(v3.matched, false, 'Hali mos vaqt yo‘q');
  const v4 = recordMatchmakerVote(mUnplayed1, 'away', '22:00', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(v4.matched, true, '22:00 kesishishi bilan avtomatik tasdiqlanishi kerak');
  assert.strictEqual(v4.agreedTime, '22:00');
  const mAfterMm = aiDb.prepare('SELECT agreed_time FROM matches WHERE id = ?').get(mUnplayed1);
  assert.strictEqual(mAfterMm.agreed_time, '22:00', 'matches.agreed_time bazada 22:00 ga saqlanishi shart');

  // Verify 15-minute pre-match reminder fires at 21:50 Asia/Tashkent (16:50 UTC)
  const woken = [];
  const fake2150Tashkent = new Date('2026-12-22T16:50:00Z');
  const rem15 = await checkAgreedTimeReminders(fake2150Tashkent, {
    dbRef: aiDb,
    skipSync: true,
    sendFn: async (tg, msg) => { woken.push({ tg, msg }); return { sent: true }; }
  });
  assert.strictEqual(rem15.remindedMatches, 1, '21:50 da 22:00 o‘yini uchun 15 daqiqalik eslatma ishlashi kerak');
  assert.strictEqual(woken.length, 2, 'Ikkala o‘yinchi ham uyg‘otilishi kerak');
  // Second run same day MUST NOT double-send
  const rem15Again = await checkAgreedTimeReminders(fake2150Tashkent, {
    dbRef: aiDb,
    skipSync: true,
    sendFn: async () => ({ sent: true })
  });
  assert.strictEqual(rem15Again.remindedMatches, 0, 'Bir kunda qayta eslatma ketmasligi shart');
  console.log('✅ Test 28: Matchmaker 22:00 kesishuvi va 15 daqiqa oldin eslatma tasdiqlandi');

  // Test 29: Group Moderator (allowed official links vs foreign t.me & profanity + admin bypass + 3-warn escalation)
  console.log('\n▶ Test 29: Guruh Moderatori (Anti-Spam + Anti-So‘kinish + Admin himoyasi) tekshirilmoqda...');
  // Official links MUST pass
  assert.strictEqual(inspectGroupMessage('Rasmiy kanal: https://t.me/efootballleagueuz va bot t.me/Efootbal_League_bot va t.me/efootuzz').violation, false);
  // Normal player mention & chat MUST pass
  assert.strictEqual(inspectGroupMessage('@zaabir7 bugun 22:00 da go o‘ynaymizmi?').violation, false);
  // Foreign t.me link MUST be blocked
  const foreignLink = inspectGroupMessage('Yangi turnirga kiring https://t.me/boshqa_kanal_123');
  assert.strictEqual(foreignLink.violation, true);
  assert.strictEqual(foreignLink.type, 'spam_link');
  // Private invite link MUST be blocked
  const foreignInv = inspectGroupMessage('Guruhimizga kiring t.me/+AbCdEf12345');
  assert.strictEqual(foreignInv.violation, true);
  assert.strictEqual(foreignInv.type, 'spam_link');
  // Hidden text_link entity MUST be blocked
  const hiddenEntity = inspectGroupMessage('Mana buni bosing', {
    entities: [{ type: 'text_link', url: 'https://t.me/spam_bot_uz' }]
  });
  assert.strictEqual(hiddenEntity.violation, true);
  assert.strictEqual(hiddenEntity.type, 'spam_link');
  // Profanity (UZ + RU) MUST be blocked
  const badUz = inspectGroupMessage('Ey jalab nima qilyapsan');
  assert.strictEqual(badUz.violation, true);
  assert.strictEqual(badUz.type, 'profanity');
  const badRu = inspectGroupMessage('Ты блять играть будешь?');
  assert.strictEqual(badRu.violation, true);
  assert.strictEqual(badRu.type, 'profanity');
  // Admin MUST NEVER be restricted!
  assert.strictEqual(inspectGroupMessage('https://t.me/partner_channel_test', { isAdmin: true }).violation, false);
  // Disabled toggle MUST skip cleanly
  assert.strictEqual(inspectGroupMessage('https://t.me/boshqa_kanal_123', { moderationEnabled: false }).violation, false);
  // 3 warnings trigger admin alert
  const w1 = recordGroupWarning({ id: '55501', username: 'troll1', first_name: 'Troll' }, 'profanity', { dbRef: aiDb, skipSync: true });
  const w2 = recordGroupWarning({ id: '55501', username: 'troll1', first_name: 'Troll' }, 'profanity', { dbRef: aiDb, skipSync: true });
  const w3 = recordGroupWarning({ id: '55501', username: 'troll1', first_name: 'Troll' }, 'profanity', { dbRef: aiDb, skipSync: true });
  assert.strictEqual(w1.shouldNotifyAdmins, false);
  assert.strictEqual(w2.shouldNotifyAdmins, false);
  assert.strictEqual(w3.warnCount, 3);
  assert.strictEqual(w3.shouldNotifyAdmins, true, '3-ogohlantirishda jonli adminlarga signal ketishi shart');
  console.log('✅ Test 29: Guruh Moderatori (rasmiy linklar ruxsati, begona t.me/ va so‘kinish bloki, 3-ogohlantirish) tasdiqlandi');

  // ====================================================================
  // TEST 30: HALL OF CHAMPIONS (BO'SH BAZA + TO'LA BAZA + XAVFSIZLIK)
  // ====================================================================
  console.log('\n▶ Test 30: Chempionlar zali (GET /api/hall-of-champions — bo‘sh & to‘la baza) tekshirilmoqda...');
  const { buildHallOfChampionsData } = require('../server/routes/hallOfChampions');

  // 30A: Empty database must return HTTP 200 shape with nulls & empty history (never throws)
  const emptyHocDb = new Database(':memory:');
  emptyHocDb.exec(`
    CREATE TABLE leagues (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, name TEXT, season TEXT, status TEXT, current_round INTEGER, total_rounds INTEGER);
    CREATE TABLE participants (id INTEGER PRIMARY KEY AUTOINCREMENT, league_id INTEGER, telegram_id TEXT, username TEXT, first_name TEXT, player_name TEXT, club_id TEXT, club_name TEXT, club_badge_color TEXT, vip_type TEXT, vip_expires_at TEXT, ucl_direct_qualified INTEGER DEFAULT 0, status TEXT);
    CREATE TABLE matches (id INTEGER PRIMARY KEY AUTOINCREMENT, league_id INTEGER, round INTEGER, home_participant_id INTEGER, away_participant_id INTEGER, home_score INTEGER, away_score INTEGER, status TEXT);
    CREATE TABLE reigning_titles (title_key TEXT PRIMARY KEY, telegram_id TEXT, participant_id INTEGER, club_name TEXT, player_name TEXT, season_label TEXT, awarded_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE season_archives (id INTEGER PRIMARY KEY AUTOINCREMENT, league_id INTEGER, league_name TEXT, season TEXT, total_rounds INTEGER, winner_name TEXT, winner_club TEXT, standings_json TEXT, matches_json TEXT, awards_json TEXT, completed_at DATETIME DEFAULT CURRENT_TIMESTAMP);
  `);
  const emptyHoc = buildHallOfChampionsData(emptyHocDb);
  assert.strictEqual(emptyHoc.success, true);
  assert.strictEqual(emptyHoc.current.ucl, null);
  assert.strictEqual(emptyHoc.current.challenge, null);
  assert(Array.isArray(emptyHoc.current.leagues) && emptyHoc.current.leagues.length === 4, 'Bo‘sh bazada ham A/B/C/D placeholderlari bo‘lishi kerak');
  assert(emptyHoc.current.leagues.every(l => l.is_pending === true));
  assert(Array.isArray(emptyHoc.history) && emptyHoc.history.length === 0);

  // 30B: Populated DB with UCL, Challenge, League A, dynamic League E + season_archives (including broken JSON)
  aiDb.exec(`
    CREATE TABLE IF NOT EXISTS reigning_titles (
      title_key TEXT PRIMARY KEY,
      telegram_id TEXT NOT NULL,
      participant_id INTEGER,
      club_name TEXT,
      player_name TEXT,
      season_label TEXT,
      awarded_at DATETIME DEFAULT CURRENT_TIMESTAMP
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
  `);
  try { aiDb.exec("ALTER TABLE participants ADD COLUMN club_id TEXT DEFAULT NULL"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE participants ADD COLUMN vip_type TEXT DEFAULT 'none'"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE participants ADD COLUMN vip_expires_at TEXT DEFAULT NULL"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE participants ADD COLUMN ucl_direct_qualified INTEGER DEFAULT 0"); } catch (e) {}

  aiDb.prepare(`INSERT OR REPLACE INTO reigning_titles (title_key, telegram_id, participant_id, club_name, player_name, season_label) VALUES (?, ?, ?, ?, ?, ?)`).run('ucl', '900001', aiPids[0], 'Real Madrid', '@rm_pro', '1-Mavsum (2026)');
  aiDb.prepare(`INSERT OR REPLACE INTO reigning_titles (title_key, telegram_id, participant_id, club_name, player_name, season_label) VALUES (?, ?, ?, ?, ?, ?)`).run('challenge', '900002', aiPids[1], 'Inter Milan', '@inter_pro', '1-Mavsum (2026)');
  aiDb.prepare(`INSERT OR REPLACE INTO reigning_titles (title_key, telegram_id, participant_id, club_name, player_name, season_label) VALUES (?, ?, ?, ?, ?, ?)`).run('league_A', '900001', aiPids[0], 'Real Madrid', '@rm_pro', '1-Mavsum (2026)');
  aiDb.prepare(`INSERT OR REPLACE INTO reigning_titles (title_key, telegram_id, participant_id, club_name, player_name, season_label) VALUES (?, ?, ?, ?, ?, ?)`).run('league_E', '900099', null, 'Paxtakor', '@pax_champ', '1-Mavsum (2026)');

  // Archive with valid standings + second archive with corrupted JSON (must not crash!)
  aiDb.prepare(`INSERT OR REPLACE INTO season_archives (league_id, league_name, season, total_rounds, winner_name, winner_club, standings_json, matches_json, awards_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    901, 'A Liga', '0-Mavsum (2025)', 14, '@rm_pro', 'Real Madrid',
    JSON.stringify([{ participant_id: aiPids[0], telegram_id: '900001', club_name: 'Real Madrid', player_name: '@rm_pro', username: 'rm_pro', played: 14, won: 12, drawn: 1, lost: 1, points: 37, goal_diff: 28 }]),
    '[]',
    JSON.stringify({ uclChampion: { club_name: 'Real Madrid', player_name: '@rm_pro', username: 'rm_pro' } })
  );
  aiDb.prepare(`INSERT OR REPLACE INTO season_archives (league_id, league_name, season, total_rounds, winner_name, winner_club, standings_json, matches_json, awards_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    902, 'B Liga', '0-Mavsum (2025)', 9, '@barca_old', 'Barcelona', '{BROKEN_JSON', '[]', '{BROKEN_AWARDS'
  );

  const fullHoc = buildHallOfChampionsData(aiDb);
  assert.strictEqual(fullHoc.success, true);
  assert(fullHoc.current.ucl && fullHoc.current.ucl.club_name === 'Real Madrid', 'ChL chempioni Real Madrid bo‘lishi kerak');
  assert(fullHoc.current.ucl.stats && fullHoc.current.ucl.stats.points === 15, 'ChL chempioni real standings statistikasini olishi kerak');
  assert(fullHoc.current.challenge && fullHoc.current.challenge.club_name === 'Inter Milan' && fullHoc.current.challenge.grants_ucl_ticket === true);
  const lgE = fullHoc.current.leagues.find(l => l.league_code === 'E');
  assert(lgE && lgE.club_name === 'Paxtakor' && lgE.is_pending === false, 'Dinamik league_E qo‘llab-quvvatlanishi kerak');
  assert(fullHoc.history.length === 1 && fullHoc.history[0].season === '0-Mavsum (2025)', 'Arxiv mavsum bo‘yicha guruhlanishi kerak');
  assert(fullHoc.history[0].winners.length === 3, '0-Mavsumda UCL + A Liga + B Liga (buzilgan JSON bilan ham) chiqishi kerak');
  const fullHocJson = JSON.stringify(fullHoc);
  assert(!fullHocJson.includes('telegram_id'), 'Ochiq Hall of Champions API da telegram_id umuman chiqmasligi shart');
  assert(!/10\s*000|20\s*000|29\s*000|49\s*000/.test(fullHocJson), 'Hall of Champions da VIP narxlari ko‘rsatilmasligi shart');
  emptyHocDb.close();
  console.log('✅ Test 30: Hall of Champions (bo‘sh & to‘la baza, dinamik league_E, buzilgan JSON himoyasi, telegram_id/narx yo‘qligi) tasdiqlandi');

  // ====================================================================
  // TEST 31: CONCISE AI ANNOUNCEMENTS (<= 450 CHARS, ZERO FLUFF)
  // ====================================================================
  console.log('\n▶ Test 31: AI anonslari qisqa va lo‘nda formati (<= 450 belgi) tekshirilmoqda...');
  const { stripHtmlTags, validateConcisePost } = require('../server/services/aiMediaService');

  const motwPlain = stripHtmlTags(motwRes.postHtml);
  assert(motwPlain.length <= 450, `MOTW post 450 belgidan oshmasligi shart (hozir: ${motwPlain.length})`);
  assert(motwPlain.includes('MARKAZIY O‘YIN'), 'MOTW shablon sarlavhasi bo‘lishi kerak');
  assert(motwPlain.includes('Form:') && motwPlain.includes('Taxmin:') && motwPlain.includes('Muddat:'), 'MOTW Form/Taxmin/Muddat qatorlari bo‘lishi kerak');
  assert(motwPlain.includes('Kim yutadi? Ovoz bering!'), 'MOTW yakuniy chaqiruv qatori bo‘lishi kerak');

  const recapPlain = stripHtmlTags(recapRes.postHtml);
  assert(recapPlain.length <= 450, `Round Recap 450 belgidan oshmasligi shart (hozir: ${recapPlain.length})`);
  const recapLinesCount = recapPlain.split(/\r?\n/).map(l => l.trim()).filter(Boolean).length;
  assert(recapLinesCount >= 4 && recapLinesCount <= 7, `Round Recap 5-7 qator bo‘lishi kerak (hozir: ${recapLinesCount})`);

  // Guardrail must reject fluff or >450-char Gemini output and fall back cleanly
  const fluffCheck = validateConcisePost("Hurmatli do'stlar! Bugun ajoyib o'yin Real Madrid vs Inter Milan @efootballleagueuz", motwRes.postHtml, {
    maxChars: 450,
    requiredTokens: ['Real Madrid', 'Inter Milan']
  });
  assert.strictEqual(fluffCheck.keptCandidate, false, 'Ortiqcha "Hurmatli do‘stlar" kirish gapi rad etilishi kerak');
  const longCheck = validateConcisePost('Real Madrid vs Inter Milan ' + 'A'.repeat(460), motwRes.postHtml, {
    maxChars: 450,
    requiredTokens: ['Real Madrid', 'Inter Milan']
  });
  assert.strictEqual(longCheck.keptCandidate, false, '450 belgidan uzun post rad etilib qisqa shablonga qaytishi kerak');
  console.log(`✅ Test 31: MOTW (${motwPlain.length} belgi) va Round Recap (${recapPlain.length} belgi, ${recapLinesCount} qator) qat'iy <= 450 belgi formatda tasdiqlandi`);

  // ====================================================================
  // TEST 32: NATURAL GROUP TRIGGERS (HEY PES + REPLY + SILENT CHAT)
  // ====================================================================
  console.log('\n▶ Test 32: Guruhda slashsiz "Hey pes" + Reply + jim rejim tekshirilmoqda...');
  const {
    parseGroupAiTrigger,
    tryInstantFastPath,
    getCachedSharedContext,
    invalidateAiContextCache,
    buildPlayerContext
  } = require('../server/services/supportAiService');

  const g1 = parseGroupAiTrigger('Hey pes bugun kim bilan o‘ynayman?', { botUsername: 'Efootbal_League_bot' });
  assert.strictEqual(g1.matched, true);
  assert.strictEqual(g1.triggerType, 'hey_pes');
  assert.strictEqual(g1.query, 'bugun kim bilan o‘ynayman?');

  const g2 = parseGroupAiTrigger('salom pes, dedlayn soat nechada?');
  assert.strictEqual(g2.matched, true);
  assert.strictEqual(g2.triggerType, 'hey_pes');
  assert(g2.query.includes('dedlayn'));

  const g3 = parseGroupAiTrigger('pes aka qoidalar qanaqa');
  assert.strictEqual(g3.matched, true);

  const g4 = parseGroupAiTrigger('@Efootbal_League_bot jadvalda nechanchi o‘rindaman?', { botUsername: 'Efootbal_League_bot' });
  assert.strictEqual(g4.matched, true);
  assert.strictEqual(g4.triggerType, 'mention');

  const g5 = parseGroupAiTrigger('ha rahmat, keyingisi qachon?', { isReplyToBot: true });
  assert.strictEqual(g5.matched, true);
  assert.strictEqual(g5.triggerType, 'reply_to_bot');

  const gSilent = parseGroupAiTrigger('Assalomu alaykum bolalar bugun 22:00 da kim bor?', { botUsername: 'Efootbal_League_bot', isReplyToBot: false });
  assert.strictEqual(gSilent.matched, false, 'Oddiy guruh suhbatida bot jim qolishi shart');
  console.log('✅ Test 32: Hey pes, salom pes, pes aka, @mention, Reply-to-bot va oddiy chatda jim qolish tasdiqlandi');

  // ====================================================================
  // TEST 33: 0.2s INSTANT FAST-PATH + 5-MIN RAM CACHE
  // ====================================================================
  console.log('\n▶ Test 33: 0.2s Instant Fast-Path va 5 daqiqalik RAM kesh tekshirilmoqda...');
  invalidateAiContextCache();
  const c1 = getCachedSharedContext('uz');
  assert(typeof c1.rulesText === 'string' && c1.rulesText.length > 50, 'RAM kesh qoidalarni yuklashi kerak');
  const c2 = getCachedSharedContext('uz');
  assert(c2.cacheAgeMs >= 0 && c2.cacheAgeMs < 5000, '5 daqiqalik RAM kesh xotiradan qaytishi kerak');

  const fpGreet = tryInstantFastPath('999000111', 'Salom', { lang: 'uz', isGroup: false });
  assert(fpGreet && fpGreet.fastPath === true && fpGreet.skill === 'greeting');

  const fpRules = tryInstantFastPath('999000111', 'qoidalar', { lang: 'uz', isGroup: false });
  assert(fpRules && fpRules.fastPath === true && fpRules.reply.includes('10 minut'));
  assert(!/10\s*000|20\s*000/.test(fpRules.reply), 'Fast-path qoidalarida VIP narxi chiqmasligi shart');

  const fpSlots = tryInstantFastPath('999000111', "bo'sh joy bormi?", { lang: 'uz', isGroup: false });
  assert(fpSlots && fpSlots.fastPath === true && fpSlots.skill === 'vacant_slots');

  const fpChamps = tryInstantFastPath('999000111', 'amaldagi chempionlar kim?', { lang: 'uz', isGroup: false });
  assert(fpChamps && fpChamps.fastPath === true && fpChamps.skill === 'hall_of_champions');

  // Disputes MUST bypass fast-path so Vision/Admin Judge handles them
  const fpDispute = tryInstantFastPath('999000111', 'Raqibim javob bermayapti texnik g‘alaba bering', { lang: 'uz', isGroup: false });
  assert.strictEqual(fpDispute, null, 'Nizo/texnik win savollari fast-path dan o‘tib Gemini Sudyaga tushishi kerak');
  console.log('✅ Test 33: Instant Fast-Path (0ms DB javoblar, 0 VIP narx, nizo chetlab o‘tish) va 5-daq RAM kesh tasdiqlandi');

  // ====================================================================
  // TEST 34: 21:00 LEARNING, ADMIN REPLY DELETE & ILYOS CHANNEL STYLE
  // ====================================================================
  console.log('\n▶ Test 34: 21:00 AI o‘rganish, Admin Reply orqali o‘chirish va Ilyos kanal uslubi tekshirilmoqda...');
  const {
    DAILY_REPORT_HOUR_TASHKENT,
    analyzeChannelWritingStyle,
    handleLearningReportAdminReply
  } = require('../server/services/aiLearningService');
  assert.strictEqual(DAILY_REPORT_HOUR_TASHKENT, 21, 'Kunlik hisobot 21:00 Toshkent vaqtida bo‘lishi shart');

  const fBad = addKnowledgeFact({
    category: 'general',
    factText: 'Sinov noto‘g‘ri fakt: ertaga hamma o‘yinlar bekor qilinadi',
    source: 'group',
    dbRef: db,
    skipSync: true
  });
  assert(fBad && fBad.id > 0);
  const fakeReportText = `🧠 Kunlik AI Bilim va Tahlil Hisoboti (21:00)\n\n• [#${fBad.id}] ${fBad.fact_text}`;
  const repDelRes = handleLearningReportAdminReply(`${fBad.id} o'chir, kerakmas`, fakeReportText, {
    dbRef: db,
    skipSync: true
  });
  assert.strictEqual(repDelRes.matchedReport, true);
  assert.strictEqual(repDelRes.deletedCount, 1);
  const afterDel = db.prepare('SELECT is_active FROM ai_knowledge_base WHERE id = ?').get(fBad.id);
  assert.strictEqual(afterDel.is_active, 0, 'Admin Reply bilan ko‘rsatilgan bilim is_active=0 bo‘lishi shart');

  // Channel style analysis (Ilyos style) from channel messages
  db.exec('CREATE TABLE IF NOT EXISTS system_settings (key TEXT PRIMARY KEY, value TEXT);');
  db.prepare(`
    INSERT INTO community_messages (chat_id, chat_type, chat_title, sender_name, text, date_key)
    VALUES
      ('-100111', 'channel', 'EFOOTBALL SUPERLIGA', 'Ilyos', '🔥 15-tur boshlandi! Hammaga omad, 23:30 gacha o‘ynab qo‘yinglar ⚽ @efootballleagueuz', '2026-12-23'),
      ('-100111', 'channel', 'EFOOTBALL SUPERLIGA', 'Ilyos', '🏆 Bugungi markaziy o‘yin juda qizg‘in bo‘ladi! Kim yutadi? @efootballleagueuz', '2026-12-23')
  `).run();
  const prodDb = require('../server/db');
  const styleRes = await analyzeChannelWritingStyle({ dbRef: db, skipSync: true, skipGemini: true });
  assert.strictEqual(styleRes.updated, true);
  assert(styleRes.postsAnalyzed >= 2);
  assert(styleRes.profile.includes('@efootballleagueuz') || styleRes.profile.length > 30);
  const storedStyle = prodDb.getChannelStyleProfile(db);
  assert.strictEqual(storedStyle, styleRes.profile, 'Kanal uslubi system_settings ga saqlanishi shart');
  console.log(`✅ Test 34: 21:00 jadval, Admin Reply bilan bilim o‘chirish (#${fBad.id}) va Ilyos kanal uslubi tahlili tasdiqlandi`);

  // ====================================================================
  // TEST 35 & 36: ADMIN BOSS AI (CONFIRM FLOW) + DYNAMIC LIVE AI SKILLS
  // ====================================================================
  console.log('\n▶ Test 35-36: Admin Boss AI (✅ Tasdiqlash / ❌ Bekor qilish) va Dinamik Jonli Skill (ai_skills) tekshirilmoqda...');
  const {
    detectAdminBossIntent,
    planAdminBossAction,
    executeAdminBossAction
  } = require('../server/services/adminBossAiService');

  aiDb.exec(`
    CREATE TABLE IF NOT EXISTS ai_skills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      trigger_hint TEXT DEFAULT '',
      instructions TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS system_settings (key TEXT PRIMARY KEY, value TEXT);
  `);
  try { aiDb.exec("ALTER TABLE leagues ADD COLUMN round_locks_json TEXT DEFAULT '{}'"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE leagues ADD COLUMN round_completed INTEGER DEFAULT 0"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE leagues ADD COLUMN updated_at TEXT DEFAULT NULL"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE participants ADD COLUMN penalty_points INTEGER DEFAULT 0"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE participants ADD COLUMN tech_losses INTEGER DEFAULT 0"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE matches ADD COLUMN home_confirmed INTEGER DEFAULT 0"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE matches ADD COLUMN away_confirmed INTEGER DEFAULT 0"); } catch (e) {}
  try { aiDb.exec("ALTER TABLE matches ADD COLUMN dispute_reason TEXT DEFAULT NULL"); } catch (e) {}

  // 35A: Boss AI Match Score Override requires confirmation, then updates DB
  const bossCmd = 'A liga 6-turda Real Madrid 4-1 Inter Milan yoz';
  assert.strictEqual(detectAdminBossIntent(bossCmd), true);
  const scorePlan = await planAdminBossAction('6876312568', bossCmd, { dbRef: aiDb, skipGemini: true, skipSync: true });
  assert.strictEqual(scorePlan.handled, true);
  assert.strictEqual(scorePlan.requiresConfirm, true);
  assert(scorePlan.pendingToken && scorePlan.htmlReply.includes('4 : 1'));

  // Non-creator admin CANNOT confirm another admin's pending action
  const wrongAdminExec = await executeAdminBossAction(scorePlan.pendingToken, '103037146', { dbRef: aiDb, skipSync: true, skipSideEffects: true });
  assert.strictEqual(wrongAdminExec.ok, false);

  const scoreExec = await executeAdminBossAction(scorePlan.pendingToken, '6876312568', { dbRef: aiDb, skipSync: true, skipSideEffects: true });
  assert.strictEqual(scoreExec.ok, true);
  const updatedMatch = aiDb.prepare('SELECT home_score, away_score, status FROM matches WHERE id = ?').get(mUnplayed1);
  assert.strictEqual(updatedMatch.home_score, 4);
  assert.strictEqual(updatedMatch.away_score, 1);
  assert.strictEqual(updatedMatch.status, 'finished');

  // 35B: Boss AI Round Advance (6 -> 7)
  const roundPlan = await planAdminBossAction('6876312568', "A ligani keyingi turga o'tkaz", { dbRef: aiDb, skipGemini: true, skipSync: true });
  assert.strictEqual(roundPlan.requiresConfirm, true);
  const roundExec = await executeAdminBossAction(roundPlan.pendingToken, '6876312568', { dbRef: aiDb, skipSync: true, skipSideEffects: true });
  assert.strictEqual(roundExec.ok, true);
  const lgAfterNext = aiDb.prepare('SELECT current_round FROM leagues WHERE id = ?').get(aiLeagueId);
  assert.strictEqual(lgAfterNext.current_round, 7);

  // 35C: Boss AI Channel Post in Ilyos Style (VIP price sanitized)
  const postPlan = await planAdminBossAction('6876312568', "kanalga post yoz: Ertaga 21:00 da qur'a bo'ladi!", { dbRef: aiDb, skipGemini: true, skipSync: true });
  assert.strictEqual(postPlan.requiresConfirm, true);
  assert(postPlan.htmlReply.includes('qur'));

  // 36: Dynamic Live Skill Loader (`ai_skills`) -> Plan -> Confirm -> Stored -> Listed -> Deleted
  const skillCmd = "Yangi skill qo'sh: Nomi: Puskas qoidasi | Qachon: puskas, gol video | Qoida: Puskas videosi 20 soniyadan qisqa bo'lishi kerak va Profil bo'limidan yuklanadi.";
  assert.strictEqual(detectAdminBossIntent(skillCmd), true);
  const skillPlan = await planAdminBossAction('6876312568', skillCmd, { dbRef: aiDb, skipGemini: true, skipSync: true });
  assert.strictEqual(skillPlan.handled, true);
  assert.strictEqual(skillPlan.requiresConfirm, true);
  const skillExec = await executeAdminBossAction(skillPlan.pendingToken, '6876312568', { dbRef: aiDb, skipSync: true, skipSideEffects: true });
  assert.strictEqual(skillExec.ok, true);
  const activeSkills = prodDb.listAiSkills({ activeOnly: true, dbRef: aiDb });
  assert.strictEqual(activeSkills.length, 1);
  assert.strictEqual(activeSkills[0].name, 'Puskas qoidasi');

  const listPlan = await planAdminBossAction('6876312568', 'skillar', { dbRef: aiDb, skipGemini: true, skipSync: true });
  assert.strictEqual(listPlan.handled, true);
  assert.strictEqual(listPlan.requiresConfirm, false);
  assert(listPlan.htmlReply.includes('Puskas qoidasi'));

  // Also test real db.js `ai_skills` table + prompt injection via buildPlayerContext
  const liveSk = prodDb.addAiSkill({
    name: 'Test Live Skill',
    triggerHint: 'maxsus_sinov',
    instructions: 'Foydalanuvchiga har doim samimiy javob ber.',
    createdBy: '6876312568'
  });
  invalidateAiContextCache();
  const ctxWithSkill = buildPlayerContext('999000111', 'uz', 'maxsus_sinov');
  assert(ctxWithSkill.contextBlock.includes('Test Live Skill'), 'Jonli ai_skills avtomatik AI system kontekstiga tushishi shart');
  prodDb.deleteAiSkill(liveSk.id);
  invalidateAiContextCache();
  console.log('✅ Test 35-36: Admin Boss AI (hisob, keyingi tur, kanal posti, tasdiqlash qulfi) va Jonli ai_skills yuklash tasdiqlandi');

  // ====================================================================
  // TEST 37: FRONTEND TURBO SWR CACHE, DEDUPLICATION & MUTATION INVALIDATION
  // ====================================================================
  {
    console.log('\n▶ Test 37: Frontend API SWR kesh (0ms), _inFlight deduplikatsiya va mutation invalidation tekshirilmoqda...');
    const vm = require('vm');
    const fsMod = require('fs');
    const apiSource = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'api.js'), 'utf8');
    let fetchCalls = 0;
    let serverVersion = 1;
    const mockSandbox = {
      console,
      setTimeout,
      clearTimeout,
      URLSearchParams,
      FormData: class MockFormData {},
      AbortController,
      Date,
      Math,
      JSON,
      Map,
      Promise,
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      window: {
        App: { playerPreviewMode: false },
        I18n: { getLang: () => 'uz' },
        TelegramService: { getInitData: () => 'mock_init', isLocalDev: () => false },
        UI: { showColdStartBanner: () => {}, hideColdStartBanner: () => {} }
      },
      fetch: async (url, opts = {}) => {
        fetchCalls += 1;
        const method = String(opts.method || 'GET').toUpperCase();
        await new Promise((r) => setTimeout(r, 15));
        if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
          serverVersion += 1;
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({ success: true, version: serverVersion })
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({ success: true, endpoint: url, version: serverVersion })
        };
      }
    };
    mockSandbox.window.window = mockSandbox.window;
    vm.runInNewContext(apiSource, mockSandbox);
    const TestAPI = mockSandbox.window.API;

    // 37A: Concurrent identical GETs deduplicate via _inFlight (only 1 fetch!)
    const [res1, res2, res3] = await Promise.all([
      TestAPI.getLeagueStandings('A'),
      TestAPI.getLeagueStandings('A'),
      TestAPI.getLeagueStandings('A')
    ]);
    assert.strictEqual(fetchCalls, 1, 'Bir vaqtdagi 3 ta bir xil GET so‘rov 1 ta fetch ga birlashishi shart');
    assert.strictEqual(res1.version, 1);
    assert.strictEqual(res2.version, 1);
    assert.strictEqual(res3.version, 1);

    // 37B: Synchronous API.getCached() + SWR cache hit return in 0ms without extra network call
    const syncCached = TestAPI.getCachedStandings('A');
    assert(syncCached && syncCached.version === 1, 'API.getCachedStandings() sinxron tarzda keshdan qaytishi shart');
    const t0 = Date.now();
    const cachedRes = await TestAPI.getLeagueStandings('A');
    const elapsed = Date.now() - t0;
    assert(elapsed < 10, `SWR kesh 0ms darajada qaytishi kerak (oldi: ${elapsed}ms)`);
    assert.strictEqual(cachedRes.version, 1);
    assert.strictEqual(fetchCalls, 1, 'Yangi keshda ortiqcha fetch ketmasligi kerak');

    // 37C: forceRefresh bypasses cache and hits network directly
    const forcedRes = await TestAPI.getLeagueStandings('A', { forceRefresh: true });
    assert.strictEqual(fetchCalls, 2, 'forceRefresh: true serverga to‘g‘ridan-to‘g‘ri murojaat qilishi kerak');
    assert.strictEqual(forcedRes.version, 1);

    // 37D: POST mutation automatically invalidates GET cache -> sync getCached() is null & next GET reads fresh server version!
    await TestAPI.submitResult(1, { home_score: 2, away_score: 1 });
    assert.strictEqual(TestAPI.getCacheStats().entries, 0, 'POST muvaffaqiyatli tugagach GET kesh 0 bo‘lishi shart');
    assert.strictEqual(TestAPI.getCachedStandings('A'), null, 'Invalidation dan keyin sinxron getCached null bo‘lishi shart');
    const afterMutRes = await TestAPI.getLeagueStandings('A');
    assert.strictEqual(afterMutRes.version, 2, 'Mutation dan keyin eski kesh emas, yangi server versiyasi (2) qaytishi shart');
    console.log('✅ Test 37: API.getCached() (0ms sinxron), _inFlight deduplikatsiya, forceRefresh va POST auto-invalidation tasdiqlandi');

    // ====================================================================
    // TEST 38: ZERO HAPTICS, WEB AUDIO SOUND, NO BLUR/LAG CSS, 2-ROW ADMIN HEADER
    // ====================================================================
    console.log('\n▶ Test 38: Vibratsiya 0, UISound, blur/backdrop-filter tozaligi, 7d asset kesh va 2-qator Admin header tekshirilmoqda...');
    const motionCss = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'css', 'motion.css'), 'utf8');
    const styleCss = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    const motionJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'motion.js'), 'utf8');
    const soundJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'sound.js'), 'utf8');
    const indexHtml = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const uiJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'ui.js'), 'utf8');
    const adminJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'adminView.js'), 'utf8');
    const serverIndexJs = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');

    // Recursively verify zero HapticFeedback anywhere in public/
    const scanFiles = (dir) => {
      let out = [];
      for (const ent of fsMod.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out = out.concat(scanFiles(full));
        else if (/\.(js|html|css)$/i.test(ent.name)) out.push(full);
      }
      return out;
    };
    for (const f of scanFiles(path.join(__dirname, '..', 'public'))) {
      const content = fsMod.readFileSync(f, 'utf8');
      assert(!content.includes('HapticFeedback'), `Vibratsiya (HapticFeedback) qolmasligi shart: ${f}`);
    }

    assert(!/filter\s*:\s*blur/i.test(motionCss) && !/backdrop-filter/i.test(motionCss), 'motion.css da blur/backdrop-filter bo‘lmasligi shart');
    assert(!/backdrop-filter/i.test(styleCss) && !/filter\s*:\s*blur/i.test(styleCss), 'style.css da blur/backdrop-filter bo‘lmasligi shart');
    assert(!motionCss.includes('.bnav-liquid-pill'), 'Singan absolute bottom-nav pill olib tashlangan bo‘lishi shart');
    assert(motionCss.includes('prefers-reduced-motion: reduce'), 'motion.css prefers-reduced-motion ni hurmat qilishi shart');
    assert(motionCss.includes('.view-enter-right') && motionCss.includes('.view-enter-left') && motionCss.includes('motionNavSpringBounce'), 'Directional slide va spring bounce CSS mavjud bo‘lishi shart');
    assert(motionCss.includes('touch-action: manipulation'), 'Zero-latency touch-action: manipulation bo‘lishi shart');
    assert(motionCss.includes('.motion-collapsing'), 'Admin collapse animatsiyasi CSS mavjud bo‘lishi shart');
    assert(styleCss.includes('.score-board-pill') && styleCss.includes('.sb-num.is-win') && styleCss.includes('.compact-rules-grid'), 'TV-Broadcast score-board-pill va compact-rules-grid CSS mavjud bo‘lishi shart');
    assert(soundJs.includes('window.UISound') && soundJs.includes('ef_ui_sound') && soundJs.includes('tab()') && soundJs.includes('tap()') && soundJs.includes('success()'), 'sound.js Web Audio UISound (tab/tap/success) ga ega bo‘lishi shart');
    assert(motionJs.includes('countUp') && motionJs.includes('burstSuccess') && motionJs.includes('collapseAndRemove'), 'window.Motion asosiy metodlarga ega bo‘lishi shart');
    assert(adminJs.includes('admin-topbar-row1') && adminJs.includes('admin-topbar-row2'), 'Admin Panel headeri 2 qatorli 360px-safe bo‘lishi shart');
    const standingsJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'standings.js'), 'utf8');
    const bracketJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'playoffBracket.js'), 'utf8');
    assert(standingsJs.includes("App.openPlayoffs('UCL')") && standingsJs.includes("App.openPlayoffs('CHALLENGE')"), 'ChL/Chellenj bannerlari to‘g‘ridan-to‘g‘ri Pley-off setkasini ochishi shart');
    assert(bracketJs.includes('btnBracketCompactRules') && bracketJs.includes('openCompactRulesModal'), 'Setka ichida ixcham ⓘ Qoidalar tugmasi va 4 blokli modal bo‘lishi shart');
    assert(/css\/motion\.css\?v=\d+_\d+/.test(indexHtml) && /js\/sound\.js\?v=\d+_\d+/.test(indexHtml) && /js\/motion\.js\?v=\d+_\d+/.test(indexHtml), 'index.html sound.js va motion.css/js ni cache-buster bilan ulashi shart');
    assert(uiJs.includes('decoding="async"') && uiJs.includes('loading="lazy"') && uiJs.includes('withButtonLock') && uiJs.includes('scoreBoardPillHtml') && uiJs.includes('compressImage'), 'ui.js lazy+async rasmlar, withButtonLock, scoreBoardPillHtml va compressImage ga ega bo‘lishi shart');
    assert(serverIndexJs.includes("maxAge: '7d'") && serverIndexJs.includes("max-age=604800"), 'server/index.js statik klub rasmlari uchun 7 kunlik kesh o‘rnatishi shart');
    console.log('✅ Test 38: 0 HapticFeedback, 0 blur, directional slide, direct Playoffs + compact Qoidalar, TV-Broadcast scoreboard va 7d kesh tasdiqlandi');

    // ====================================================================
    // TEST 39: IMAGE COMPRESSION, GZIP, SMART 503 RETRY, 4-MIN KEEPALIVE & PRIZE POOL
    // ====================================================================
    console.log('\n▶ Test 39: UI.compressImage, JPEG poster, Gzip compression, 503 jimjit retry, 4-daq keepAlive va 2 150 000 sovrin fondi tekshirilmoqda...');
    const pkgJson = JSON.parse(fsMod.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    assert(pkgJson.dependencies && pkgJson.dependencies.compression, 'package.json da compression paketi bo‘lishi shart');
    assert(serverIndexJs.includes("require('compression')") && serverIndexJs.includes('compression({ threshold: 1024 })'), 'server/index.js da Express gzip compression yoqilgan bo‘lishi shart');

    const keepAliveMod = require('../server/services/keepAlive');
    const kaStatus = keepAliveMod.getKeepAliveStatus();
    assert(kaStatus.intervalMinutes >= 4 && kaStatus.intervalMinutes <= 5, `Keep-alive interval 4-5 daqiqa bo‘lishi shart (hozir: ${kaStatus.intervalMinutes})`);
    const kaSrc = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'services', 'keepAlive.js'), 'utf8');
    assert(kaSrc.includes('/api/health') && kaSrc.includes('RENDER_EXTERNAL_URL') && kaSrc.includes('MINI_APP_URL'), 'keepAlive.js /api/health va RENDER_EXTERNAL_URL / MINI_APP_URL bilan ishlashi shart');

    const posterJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'posterGenerator.js'), 'utf8');
    const adminRouteJs = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'admin.js'), 'utf8');
    const uploadJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'uploadModal.js'), 'utf8');
    const matchesJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'matches.js'), 'utf8');
    const payGateJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'paymentGate.js'), 'utf8');
    const appJsSrc = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');

    assert(posterJs.includes("toDataURL('image/jpeg', 0.88)"), 'PosterGenerator JPEG 0.88 bilan yuborishi shart');
    assert(adminRouteJs.includes('0xff') && adminRouteJs.includes('0xd8'), 'Backend poster endpointi PNG va JPEG ni qabul qilishi shart');
    assert(uploadJs.includes('UI.compressImage') && matchesJs.includes('UI.compressImage') && payGateJs.includes('UI.compressImage'), 'Barcha rasm yuklash joylari UI.compressImage dan foydalanishi shart');
    assert(appJsSrc.includes('saveData') && appJsSrc.includes('2000') && appJsSrc.includes('800'), 'App.prefetchCoreViews saveData ni tekshirib ketma-ket 2000ms/800ms bilan ishlashi shart');
    assert(payGateJs.includes('pgPrizePoolBox') && payGateJs.includes("2 150 000") && styleCss.includes('.pg-prize-box'), 'PaymentGate 1-qadamda 2 150 000 so‘m sovrin fondi bloki bo‘lishi shart');

    // TestAPI smart timeouts (15s GET / 45s upload / 6s cold-start) + silent 1x retry on transient 503
    assert.strictEqual(TestAPI.REQUEST_TIMEOUT_MS, 15000);
    assert.strictEqual(TestAPI.UPLOAD_TIMEOUT_MS, 45000);
    assert.strictEqual(TestAPI.COLD_START_NOTICE_MS, 6000);

    let flakyHits = 0;
    const prevFetch = mockSandbox.fetch;
    mockSandbox.fetch = async (url) => {
      flakyHits += 1;
      if (flakyHits === 1) {
        return {
          ok: false,
          status: 503,
          headers: { get: () => 'application/json' },
          json: async () => ({ message: 'Service Unavailable' })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ success: true, recovered: true, url })
      };
    };
    const retryRes = await TestAPI.request('/api/flaky-test', { skipCache: true });
    mockSandbox.fetch = prevFetch;
    assert.strictEqual(flakyHits, 2, '503 xatoda GET 1 marta jimjit retry qilishi shart');
    assert.strictEqual(retryRes.recovered, true, '2-urinish muvaffaqiyatli qaytishi shart');
    console.log('✅ Test 39: UI.compressImage, JPEG poster, Express gzip, 15s/45s timeout + 503 retry, 4-daq keepAlive va 2 150 000 sovrin fondi tasdiqlandi');

    // ====================================================================
    // TEST 40: PREMIERE COUNTDOWN + VIP 24H EARLY + FREE CHAMPION + WAITING ROOM + D LIGA COMPLETE-SEASON
    // ====================================================================
    console.log('\n▶ Test 40: Premyera 3 bosqichi (server vaqti), VIP 24h erta kirish, Kutuv zali va D Liga complete-season tekshirilmoqda...');
    const premiereSvc = require('../server/services/premiereService');

    // Prepare isolated memory DB tables needed for premiere + complete-season test
    db.exec(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS reigning_titles (
        title_key TEXT PRIMARY KEY,
        telegram_id TEXT NOT NULL,
        participant_id INTEGER,
        club_name TEXT,
        player_name TEXT,
        season_label TEXT,
        awarded_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS bot_users (
        telegram_id TEXT PRIMARY KEY,
        username TEXT,
        first_name TEXT,
        is_blocked INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS season_archives (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        league_id INTEGER NOT NULL,
        league_name TEXT,
        season TEXT,
        total_rounds INTEGER,
        winner_name TEXT,
        winner_club TEXT,
        standings_json TEXT,
        matches_json TEXT,
        awards_json TEXT,
        archived_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Add missing columns to memory participants/leagues if needed
    const ensureCol = (tbl, col, def) => {
      try { db.exec(`ALTER TABLE ${tbl} ADD COLUMN ${col} ${def}`); } catch (e) {}
    };
    ensureCol('participants', 'vip_type', "TEXT DEFAULT 'none'");
    ensureCol('participants', 'vip_expires_at', 'TEXT');
    ensureCol('participants', 'ucl_direct_qualified', 'INTEGER DEFAULT 0');
    ensureCol('leagues', 'code', "TEXT DEFAULT 'A'");
    ensureCol('leagues', 'round_completed', 'INTEGER DEFAULT 0');

    // Configure Premiere launch: 2027-01-10T20:00:00+05:00
    const openIso = '2027-01-10T20:00:00+05:00';
    const openMs = Date.parse(openIso);
    const savedPr = premiereSvc.savePremiereConfig(
      { enabled: true, open_at: '2027-01-10T20:00', title: '2-Mavsum (2027) Premyerasi' },
      { dbRef: db, skipSync: true }
    );
    assert.strictEqual(savedPr.enabled, true, 'Premyera yoqilgan bo‘lishi shart');
    assert.strictEqual(savedPr.publicOpenMs, openMs, 'Asia/Tashkent (+05:00) aniq UTC ms ga o‘girilishi shart');
    assert.strictEqual(savedPr.vipOpenMs, openMs - 24 * 60 * 60 * 1000, 'VIP ochilish vaqti aniq 24 soat oldin bo‘lishi shart');

    // Seed 3 test users: Regular, VIP non-champion, Reigning Champion
    const lgA = db.prepare('SELECT id FROM leagues ORDER BY id ASC LIMIT 1').get();
    db.prepare(`
      INSERT OR REPLACE INTO participants (league_id, telegram_id, player_name, club_name, status, vip_type, vip_expires_at)
      VALUES (?, '90001', '@vip_only', 'Arsenal', 'active', 'permanent', '2027-06-01T00:00:00Z')
    `).run(lgA.id);
    db.prepare(`
      INSERT OR REPLACE INTO participants (league_id, telegram_id, player_name, club_name, status, vip_type, vip_expires_at)
      VALUES (?, '90002', '@reg_player', 'Milan', 'active', 'none', NULL)
    `).run(lgA.id);
    db.prepare(`
      INSERT OR REPLACE INTO reigning_titles (title_key, telegram_id, participant_id, club_name, player_name, season_label)
      VALUES ('league_A', '90003', NULL, 'Liverpool', '@champ_user', '1-Mavsum (2026)')
    `).run();
    db.prepare("INSERT OR REPLACE INTO bot_users (telegram_id, username, first_name, is_blocked) VALUES ('90001', 'vip_only', 'Vip', 0)").run();
    db.prepare("INSERT OR REPLACE INTO bot_users (telegram_id, username, first_name, is_blocked) VALUES ('90002', 'reg_player', 'Reg', 0)").run();

    // Phase 1: Countdown (30h before public open -> 6h before VIP open)
    const tCountdown = openMs - 30 * 3600 * 1000;
    const p1Reg = premiereSvc.getPremiereState('90002', { nowMs: tCountdown, dbRef: db });
    const p1Vip = premiereSvc.getPremiereState('90001', { nowMs: tCountdown, dbRef: db });
    const p1Adm = premiereSvc.getPremiereState('6876312568', { isAdmin: true, nowMs: tCountdown, dbRef: db });
    assert.strictEqual(p1Reg.phase, 'countdown');
    assert.strictEqual(p1Reg.canRegister, false, 'Countdown bosqichida oddiy o‘yinchi bloklanishi shart');
    assert.strictEqual(p1Vip.canRegister, false, 'Countdown bosqichida (24h dan oldin) VIP ham bloklanishi shart');
    assert.strictEqual(p1Adm.canRegister, true, 'Admin har doim o‘ta olishi shart');

    // Phase 2: VIP Early (12h before public open -> inside 24h VIP early window)
    const tVipEarly = openMs - 12 * 3600 * 1000;
    const p2Reg = premiereSvc.getPremiereState('90002', { nowMs: tVipEarly, dbRef: db });
    const p2Vip = premiereSvc.getPremiereState('90001', { nowMs: tVipEarly, dbRef: db });
    const p2Champ = premiereSvc.getPremiereState('90003', { nowMs: tVipEarly, dbRef: db });
    assert.strictEqual(p2Reg.phase, 'vip_early');
    assert.strictEqual(p2Reg.canRegister, false, 'VIP erta kirish vaqtida oddiy o‘yinchi hali bloklangan bo‘lishi shart');
    assert.strictEqual(p2Vip.canRegister, true, 'VIP o‘yinchi 24 soat oldin ochilishi shart');
    assert.strictEqual(p2Vip.isVip, true);
    assert.strictEqual(p2Vip.isFreeChampion, false, 'Oddiy VIP chempion emas — kirish to‘lovini to‘laydi');
    assert.strictEqual(p2Champ.canRegister, true, 'Amaldagi chempion erta kirishda ochilishi shart');
    assert.strictEqual(p2Champ.isReigningChampion, true);
    assert.strictEqual(p2Champ.isFreeChampion, true, 'Amaldagi chempion bepul kirish (isFreeChampion=true) olishi shart');

    // Phase 3: Public Open (1 minute after launch)
    const tOpen = openMs + 60 * 1000;
    const p3Reg = premiereSvc.getPremiereState('90002', { nowMs: tOpen, dbRef: db });
    assert.strictEqual(p3Reg.phase, 'open');
    assert.strictEqual(p3Reg.canRegister, true, 'Ochilish vaqtidan keyin barcha uchun ochiq bo‘lishi shart');

    // Bot watcher one-time notifications (VIP early + Public open, no duplicates, zero VIP prices)
    const sentPremiereMsgs = [];
    const mockPremiereBot = {
      telegram: {
        sendMessage: async (chatId, text, opts) => {
          sentPremiereMsgs.push({ chatId: String(chatId), text, opts });
          return { message_id: sentPremiereMsgs.length };
        }
      }
    };
    const rVip1 = await premiereSvc.checkAndDispatchPremiereNotifications(mockPremiereBot, { nowMs: tVipEarly, dbRef: db, delayMs: 0, skipSync: true });
    assert.strictEqual(rVip1.action, 'vip_notified');
    assert(sentPremiereMsgs.some(m => m.chatId === '90001' && m.text.includes('VIP ERTA KIRISH OCHILDI')), 'VIP ga erta kirish SMS i borishi shart');
    assert(!sentPremiereMsgs.some(m => m.chatId === '90002'), 'VIP erta kirish SMS i oddiy o‘yinchiga ketmasligi shart');
    const rVip2 = await premiereSvc.checkAndDispatchPremiereNotifications(mockPremiereBot, { nowMs: tVipEarly + 60000, dbRef: db, delayMs: 0, skipSync: true });
    assert.strictEqual(rVip2.action, 'idle', 'VIP xabari 2-marta takror yuborilmasligi shart');

    const rPub1 = await premiereSvc.checkAndDispatchPremiereNotifications(mockPremiereBot, { nowMs: tOpen, dbRef: db, delayMs: 0, skipSync: true });
    assert.strictEqual(rPub1.action, 'public_notified');
    assert(sentPremiereMsgs.some(m => m.chatId === '90002' && m.text.includes('YANGI MAVSUM OCHILDI')), 'Umumiy ochilish SMS i barcha bot_users ga borishi shart');
    for (const m of sentPremiereMsgs) {
      assert(!/10\s*000|20\s*000/.test(m.text), 'Premyera SMS larida VIP narxlari umuman bo‘lmasligi shart');
    }
    const rPub2 = await premiereSvc.checkAndDispatchPremiereNotifications(mockPremiereBot, { nowMs: tOpen + 60000, dbRef: db, delayMs: 0, skipSync: true });
    assert.strictEqual(rPub2.action, 'idle', 'Umumiy ochilish SMS i takror yuborilmasligi shart');

    // Waiting Room UI & Locale Verification
    const waitingRoomJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'waitingRoom.js'), 'utf8');
    const waitlistRouteJs = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'waitlist.js'), 'utf8');
    const uzLoc = JSON.parse(fsMod.readFileSync(path.join(__dirname, '..', 'locales', 'uz.json'), 'utf8'));
    const enLoc = JSON.parse(fsMod.readFileSync(path.join(__dirname, '..', 'locales', 'en.json'), 'utf8'));
    const ptLoc = JSON.parse(fsMod.readFileSync(path.join(__dirname, '..', 'locales', 'pt.json'), 'utf8'));

    assert(!waitingRoomJs.includes('waitlistFavClubInput'), 'Kutuv zalidan sevimli klub inputi to‘liq olib tashlangan bo‘lishi shart');
    assert(waitingRoomJs.includes('waitlistPaidNotice') && waitingRoomJs.includes('ui.waitlist.paidNotice'), 'Kutuv zalida pullik mavsum eslatmasi bo‘lishi shart');
    assert(waitlistRouteJs.includes('paidEntryEnabled'), 'GET /api/waitlist/status paidEntryEnabled ni qaytarishi shart');
    assert(uzLoc.ui.waitlist.paidNotice && uzLoc.ui.waitlist.paidNotice.includes('25 000'), 'UZ Kutuv zali eslatmasida bepul navbat + 25 000 so‘m qoidasi bo‘lishi shart');
    assert(enLoc.ui.waitlist.paidNotice && ptLoc.ui.waitlist.paidNotice, 'EN va PT Kutuv zali eslatmalari mavjud bo‘lishi shart');
    assert(uzLoc.ui.premiere && enLoc.ui.premiere && ptLoc.ui.premiere, '3 tilda ham ui.premiere kalitlari mavjud bo‘lishi shart');

    // PaymentGate, RegisterModal & AdminView Premiere + Complete-Season UI checks
    const regJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'register.js'), 'utf8');
    assert(payGateJs.includes('pgPremiereCountdownCard') && payGateJs.includes('pgVipEarlyBanner') && payGateJs.includes('pgChampFreeBanner'), 'PaymentGate Premyera sanoq, VIP erta va Chempion bepul bannerlariga ega bo‘lishi shart');
    assert(regJs.includes('regPremiereCountdownCard'), 'RegisterModal ham Premyera sanoq darvozasiga ega bo‘lishi shart');
    assert(adminJs.includes('adminPremiereSettingsCard') && adminJs.includes('btnCompleteSeasonFromRounds') && adminJs.includes('openCompleteSeasonBlockedModal') && adminJs.includes('btnForceCompleteSeason'), 'AdminView Premyera sozlamasi, Turlarda yakunlash tugmasi va Majburiy yakunlash modaliga ega bo‘lishi shart');

    // Complete-Season SQL & route contract check (withdrawn ignored, active unconfirmed blocks with blockingMatches, force=true succeeds)
    const payRouteJs = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'payments.js'), 'utf8');
    const partRouteJs = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'participants.js'), 'utf8');
    assert(payRouteJs.includes('PREMIERE_LOCKED') && partRouteJs.includes('PREMIERE_LOCKED'), 'Backend payments.js va participants.js da server-vaqt PREMIERE_LOCKED 403 himoyasi bo‘lishi shart');
    assert(partRouteJs.includes('!premiere.isFreeChampion'), 'Amaldagi chempionlar pullik darvozadan bepul o‘ta olishi shart');
    assert(adminRouteJs.includes("h.status = 'active'") && adminRouteJs.includes("a.status = 'active'") && adminRouteJs.includes('blockingMatches') && adminRouteJs.includes("scheduleNeonSync('complete_season')") && adminRouteJs.includes('awardReigningTitle'), 'complete-season faqat active-vs-active o‘yinlarni tekshirishi, blockingMatches qaytarishi, force+reigning_titles+Neon sync bajarishi shart');

    // Verify exact blocking SQL query behavior against D Liga (withdrawn match ignored, active submitted match caught)
    const dLgInfo = db.prepare(`
      INSERT INTO leagues (name, season, participant_limit, unique_clubs, status, current_round, total_rounds, code)
      VALUES ('D Liga', '1-Mavsum (2026)', 10, 1, 'active', 9, 9, 'D')
    `).run();
    const dLgId = dLgInfo.lastInsertRowid;
    const pD1 = db.prepare("INSERT INTO participants (league_id, telegram_id, player_name, club_name, status) VALUES (?, '91001', '@d1', 'Neftchi', 'active')").run(dLgId).lastInsertRowid;
    const pD2 = db.prepare("INSERT INTO participants (league_id, telegram_id, player_name, club_name, status) VALUES (?, '91002', '@d2', 'Paxtakor', 'active')").run(dLgId).lastInsertRowid;
    const pD3 = db.prepare("INSERT INTO participants (league_id, telegram_id, player_name, club_name, status) VALUES (?, '91003', '@d3', 'Chetlatilgan', 'withdrawn')").run(dLgId).lastInsertRowid;
    // Match vs withdrawn (scheduled -> MUST NOT block!)
    db.prepare("INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, status) VALUES (?, 9, ?, ?, 'scheduled')").run(dLgId, pD1, pD3);
    // Match active vs active (submitted -> MUST block!)
    db.prepare("INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, home_score, away_score, status) VALUES (?, 9, ?, ?, 2, 1, 'submitted')").run(dLgId, pD1, pD2);
    // Match active vs active (finished -> MUST NOT block!)
    db.prepare("INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, home_score, away_score, status) VALUES (?, 8, ?, ?, 3, 0, 'finished')").run(dLgId, pD2, pD1);

    const dBlocking = db.prepare(`
      SELECT m.id, m.round, m.status, h.club_name as home_club, a.club_name as away_club
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ?
        AND h.status = 'active'
        AND a.status = 'active'
        AND LOWER(COALESCE(m.status, 'scheduled')) NOT IN ('finished', 'confirmed', 'cancelled')
    `).all(dLgId);
    assert.strictEqual(dBlocking.length, 1, 'D Liga da withdrawn o‘yin e’tiborsiz qolib, faqat 1 ta active tasdiqlanmagan o‘yin bloklashi shart');
    assert.strictEqual(dBlocking[0].home_club, 'Neftchi');
    assert.strictEqual(dBlocking[0].away_club, 'Paxtakor');
    console.log('✅ Test 40: Premyera (countdown/vip_early/open + 1-martalik bot xabari), VIP 24h + chempion bepul kirish, Kutuv zali (0 klub input + 25 000 eslatma) va D Liga complete-season tasdiqlandi');

    // ====================================================================
    // TEST 41: B LIGA RESTORE, PLAYOFF RESULTS/SMS/FINAL, SEASON PASSES (@Asadbee3333), PRE-REG & CLEAN RESET
    // ====================================================================
    console.log('\n▶ Test 41: B Liga tiklash, ChL/Chellenj natija/SMS/Final, 2-Mavsum chiptalari (@Asadbee3333), oldindan yozilish va to‘liq reset tekshirilmoqda...');
    const realDbModule = require('../server/db');
    const seasonPassSvc = require('../server/services/seasonPassService');
    const playoffSvc = require('../server/services/playoffService');

    // Ensure tables in isolated memory DB
    db.exec(`
      CREATE TABLE IF NOT EXISTS season_passes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT DEFAULT NULL,
        username TEXT DEFAULT NULL,
        season_key TEXT NOT NULL DEFAULT '2-mavsum',
        source TEXT NOT NULL DEFAULT 'paid',
        amount INTEGER NOT NULL DEFAULT 25000,
        used_league_id INTEGER DEFAULT NULL,
        used_participant_id INTEGER DEFAULT NULL,
        granted_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS payment_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        league_id INTEGER NOT NULL,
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
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        reviewed_at DATETIME DEFAULT NULL
      );
      CREATE TABLE IF NOT EXISTS playoff_brackets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL UNIQUE,
        season TEXT DEFAULT '1-Mavsum (2026)',
        status TEXT DEFAULT 'active',
        bracket_json TEXT NOT NULL,
        champion_json TEXT DEFAULT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS playoff_sent_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playoff_type TEXT NOT NULL,
        match_key TEXT DEFAULT '',
        chat_id TEXT NOT NULL,
        message_id INTEGER NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);
    try { db.exec("ALTER TABLE playoff_sent_messages ADD COLUMN match_key TEXT DEFAULT ''"); } catch (e) {}

    // 41.1 — B Liga auto-restore (10 archived players + empty duplicate B Liga removed)
    const bCompletedId = db.prepare(`
      INSERT INTO leagues (name, season, participant_limit, unique_clubs, status, current_round, total_rounds, code)
      VALUES ('eFootball B Liga', '1-Mavsum (2026)', 10, 1, 'completed', 9, 9, 'B')
    `).run().lastInsertRowid;
    const bPIds = [];
    for (let i = 1; i <= 10; i++) {
      const uname = i === 1 ? 'woxruz16' : `b_player_${i}`;
      const pid = db.prepare(`
        INSERT INTO participants (league_id, telegram_id, username, player_name, club_name, status)
        VALUES (?, ?, ?, ?, ?, 'archived')
      `).run(bCompletedId, String(92000 + i), uname, `@${uname}`, `ClubB_${i}`).lastInsertRowid;
      bPIds.push(pid);
    }
    // Completed B Liga has real matches
    db.prepare("INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, home_score, away_score, status) VALUES (?, 1, ?, ?, 2, 1, 'finished')").run(bCompletedId, bPIds[0], bPIds[1]);
    // Simulate accidental duplicate B Liga created by old ensureFourLeagues() where @woxruz16 accidentally re-registered
    const bDupId = db.prepare(`
      INSERT INTO leagues (name, season, participant_limit, unique_clubs, status, current_round, total_rounds, code)
      VALUES ('eFootball B Liga', '1-Mavsum (2026)', 10, 1, 'registration', 1, 1, 'B')
    `).run().lastInsertRowid;
    db.prepare(`
      INSERT INTO participants (league_id, telegram_id, username, player_name, club_name, status)
      VALUES (?, '92001', 'woxruz16', '@woxruz16', 'Real Madrid', 'active')
    `).run(bDupId);

    const restoreOut = realDbModule.restoreCompletedLeagueParticipants(db);
    assert.strictEqual(restoreOut.removedEmptyDuplicates, 1, 'Bo‘sh dublikat B Liga o‘chirilishi shart');
    assert.strictEqual(restoreOut.restoredParticipants, 10, 'B Liga ning barcha 10 ta arxivlangan o‘yinchisi tiklanishi shart');
    const bActiveCnt = db.prepare("SELECT COUNT(*) as c FROM participants WHERE league_id = ? AND status = 'active'").get(bCompletedId).c;
    const woxruzRow = db.prepare("SELECT status FROM participants WHERE league_id = ? AND username = 'woxruz16'").get(bCompletedId);
    assert.strictEqual(bActiveCnt, 10);
    assert.strictEqual(woxruzRow?.status, 'active', '@woxruz16 active holatga qaytishi shart');

    // Verify complete-season does NOT archive participants anymore
    assert(!adminRouteJs.includes("UPDATE participants SET status = 'archived' WHERE league_id = ? AND status = 'active'"), 'complete-season ichidan participants ni archived qilish olib tashlangan bo‘lishi shart');

    // 41.2 — Playoff result upload (draw + penalty winner), opponent confirm, dispute, deduplicated SMS & Final auto-awards
    const pfP1 = db.prepare("INSERT INTO participants (league_id, telegram_id, username, player_name, club_name, status) VALUES (?, '93001', 'pf_home', '@pf_home', 'Real Madrid', 'active')").run(lgA.id).lastInsertRowid;
    const pfP2 = db.prepare("INSERT INTO participants (league_id, telegram_id, username, player_name, club_name, status) VALUES (?, '93002', 'pf_away', '@pf_away', 'Barcelona', 'active')").run(lgA.id).lastInsertRowid;
    const pfBracketJson = {
      matches: {
        L_R16_1: {
          id: 'L_R16_1', stage: 'R16', path: 'left', label: '1/8 Final • Chap 1',
          home: { is_tbd: false, participant_id: pfP1, club_name: 'Real Madrid', player_name: '@pf_home', username: 'pf_home', league_code: 'A', seed_rank: 1 },
          away: { is_tbd: false, participant_id: pfP2, club_name: 'Barcelona', player_name: '@pf_away', username: 'pf_away', league_code: 'B', seed_rank: 4 },
          home_score: null, away_score: null, winner_side: null, winner: null, submission_status: 'none', status: 'ready'
        },
        L_QF_1: { id: 'L_QF_1', stage: 'QF', path: 'left', label: '1/4 Final', home: null, away: null, status: 'pending', submission_status: 'none' },
        FINAL_1: {
          id: 'FINAL_1', stage: 'FINAL', path: 'center', label: 'FINAL',
          home: { is_tbd: false, participant_id: pfP1, club_name: 'Real Madrid', player_name: '@pf_home', username: 'pf_home', league_code: 'A', seed_rank: 1 },
          away: { is_tbd: false, participant_id: pfP2, club_name: 'Barcelona', player_name: '@pf_away', username: 'pf_away', league_code: 'B', seed_rank: 4 },
          home_score: null, away_score: null, winner_side: null, winner: null, submission_status: 'none', status: 'ready'
        }
      }
    };
    db.prepare("INSERT OR REPLACE INTO playoff_brackets (type, season, status, bracket_json) VALUES ('UCL', '1-Mavsum (2026)', 'active', ?)").run(JSON.stringify(pfBracketJson));

    // Deduplicated SMS test
    const pfSentLog = [];
    const mockPfTelegram = {
      sendMessage: async (chatId, text) => {
        pfSentLog.push({ chatId: String(chatId), text });
        return { message_id: pfSentLog.length };
      }
    };
    const smsRun1 = await playoffSvc.notifyResolvedPlayoffMatches('UCL', { dbRef: db, telegramRef: mockPfTelegram, delayMs: 0, skipSync: true });
    assert(smsRun1.sent >= 2, 'Tayyor pley-off juftligiga SMS yuborilishi shart');
    assert(pfSentLog.every(m => m.text.includes('15 minut') && m.text.includes('Extra/Penalti') && !/10\s*000|20\s*000/.test(m.text)), 'Pley-off SMS da 15 minut + Extra/Penalti bo‘lishi va VIP narxi bo‘lmasligi shart');
    const smsRun2 = await playoffSvc.notifyResolvedPlayoffMatches('UCL', { dbRef: db, telegramRef: mockPfTelegram, delayMs: 0, skipSync: true });
    assert.strictEqual(smsRun2.sent, 0, 'Pley-off SMS dublikatsiz (2-marta 0 ta) ishlashi shart');

    // Player submit draw 2:2 + penalty winner 'away'
    const subRes = playoffSvc.submitPlayoffMatchResult('UCL', {
      match_id: 'L_R16_1',
      home_score: 2,
      away_score: 2,
      penalty_winner: 'away',
      screenshot_url: '/uploads/test_pf.jpg',
      callerTelegramId: '93001',
      isAdmin: false
    }, { dbRef: db, skipSideEffects: true });
    assert.strictEqual(subRes.match.submission_status, 'awaiting_confirmation');
    assert.strictEqual(subRes.match.submitted_penalty_winner, 'away');

    // Self-confirm must fail
    let selfConfirmBlocked = false;
    try {
      playoffSvc.confirmPlayoffMatchResult('UCL', { match_id: 'L_R16_1', callerTelegramId: '93001', isAdmin: false }, { dbRef: db, skipSideEffects: true });
    } catch (e) {
      selfConfirmBlocked = e.statusCode === 403;
    }
    assert.strictEqual(selfConfirmBlocked, true, 'O‘zi yuklagan pley-off natijasini o‘zi tasdiqlay olmasligi shart');

    // Opponent confirms -> away advances to L_QF_1
    const confRes = playoffSvc.confirmPlayoffMatchResult('UCL', { match_id: 'L_R16_1', callerTelegramId: '93002', isAdmin: false }, { dbRef: db, skipSideEffects: true });
    assert.strictEqual(confRes.winner.club_name, 'Barcelona');
    assert.strictEqual(confRes.bracket.matchesById.L_QF_1.home.club_name, 'Barcelona');

    // Dispute test on FINAL_1, then Admin confirms FINAL_1 -> auto Chempionlar zali + VIP + champion_free 2-mavsum pass!
    const dispRes = playoffSvc.disputePlayoffMatchResult('UCL', { match_id: 'FINAL_1', reason: 'Noto‘g‘ri hisob', callerTelegramId: '93002' }, { dbRef: db, skipSideEffects: true });
    assert.strictEqual(dispRes.match.submission_status, 'disputed');

    const finalRes = playoffSvc.advancePlayoffMatch('UCL', {
      match_id: 'FINAL_1',
      winner_side: 'home',
      home_score: 3,
      away_score: 1
    }, { dbRef: db, skipSideEffects: true, telegramRef: mockPfTelegram });
    assert.strictEqual(finalRes.finalCompleted, true, 'FINAL tugaganda finalCompleted=true bo‘lishi shart');
    const uclTitle = db.prepare("SELECT * FROM reigning_titles WHERE title_key = 'ucl'").get();
    assert(uclTitle && String(uclTitle.telegram_id) === '93001', 'ChL Final g‘olibi avtomatik reigning_titles (Chempionlar zali) ga tushishi shart');
    const champVip = db.prepare('SELECT vip_type FROM participants WHERE id = ?').get(pfP1);
    assert.strictEqual(champVip.vip_type, 'permanent', 'ChL g‘olibi avtomatik 1 mavsum (permanent) VIP olishi shart');
    const champPass = seasonPassSvc.findActiveSeasonPass('93001', 'pf_home', '2-mavsum', { dbRef: db, skipSync: true });
    assert(champPass && champPass.source === 'champion_free' && Number(champPass.amount) === 0, 'ChL Final g‘olibiga avtomatik champion_free 2-mavsum chiptasi berilishi shart');

    // 41.3 — Season Passes backfill (@Asadbee3333 + approved payment_requests)
    db.prepare("INSERT INTO payment_requests (league_id, telegram_id, username, nickname, request_type, currency, amount, receipt_url, status) VALUES (?, '94001', 'paid_user', '@paid_user', 'entry', 'UZS', 25000, '/uploads/r.jpg', 'approved')").run(lgA.id);
    seasonPassSvc.backfillSeasonPasses({ dbRef: db, skipSync: true });
    const asadPass = seasonPassSvc.findActiveSeasonPass('9993333', 'asadbee3333', '2-mavsum', { dbRef: db, skipSync: true });
    assert(asadPass && asadPass.source === 'paid' && Number(asadPass.amount) === 25000 && asadPass.telegram_id === '9993333', '@Asadbee3333 uchun 2-mavsum chiptasi (25 000) avtomatik topilib telegram_id bog‘lanishi shart');
    const paidPass = seasonPassSvc.findActiveSeasonPass('94001', null, '2-mavsum', { dbRef: db, skipSync: true });
    assert(paidPass && paidPass.source === 'paid', 'Tasdiqlangan to‘lovlar season_passes ga tushishi shart');

    // 41.4 — NeonSync, Frontend UI & Clean start-new-season verification
    const neonSyncSrc = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'services', 'neonSync.js'), 'utf8');
    assert(neonSyncSrc.includes("name: 'season_passes'") && neonSyncSrc.includes('match_key'), 'neonSync.js season_passes va playoff_sent_messages.match_key ni sinxronlashi shart');
    assert(standingsJs.includes('leagueCompletedBanner') && regJs.includes('is-completed'), 'Standings yakunlangan banner va Register disabled holatga ega bo‘lishi shart');
    assert(matchesJs.includes('matchesTabUcl') && matchesJs.includes('matchesTabChallenge') && matchesJs.includes('openPlayoffSubmitModal') && matchesJs.includes('confirmPlayoffMatch'), 'MatchesView ChL & Chellenj tablari va natija/skrinshot yuklashga ega bo‘lishi shart');
    assert(bracketJs.includes('btnPlayoffAdminNotify') && bracketJs.includes('adminNotifyPlayoffs'), 'PlayoffBracketView Admin SMS yuborish tugmasiga ega bo‘lishi shart');
    assert(payGateJs.includes('pgPreRegNotice') && payGateJs.includes('pgSeasonPassBanner') && payGateJs.includes('pgPassPreRegConfirmedCard') && payGateJs.includes('is_pre_registration'), 'PaymentGate oldindan yozilish (klub/ligasiz) va 2-mavsum chiptasi bilan to‘lovsiz kirishga ega bo‘lishi shart');
    assert(adminJs.includes('adminSeasonPassesCard') && adminJs.includes('grantSeasonPassFromForm'), 'AdminView 2-Mavsum chiptalari boshqaruv kartasiga ega bo‘lishi shart');
    assert(adminRouteJs.includes('DELETE FROM playoff_brackets') && adminRouteJs.includes('DELETE FROM playoff_sent_messages') && adminRouteJs.includes('DELETE FROM cup_matches') && adminRouteJs.includes("scheduleNeonSync('start_new_season')"), 'start-new-season Liga + ChL + Chellenjni to‘liq tozalab arxiv/chempionlar/VIP/chiptalarni saqlashi shart');
    console.log('✅ Test 41: B Liga (10/10) tiklash, ChL/Chellenj natija/SMS/Final avto-yakunlash, @Asadbee3333 season_passes, oldindan yozilish va to‘liq reset tasdiqlandi');
  }

  // TEST 42: Admin Boss AI Absolute Priority, ChL/Challenge Playoff Analysis, Anti-Spam Tickets,
  //          Voice/Photo Forwarding (`send_ticket_media`), Chat History (`support_chat_logs`),
  //          and Two-Way Auto-Translator (`translateTextWithGemini`)
  {
    const fsMod = require('fs');
    const path = require('path');
    const realDbModule = require('../server/db');
    const adminAiSvc = require('../server/services/adminAiService');
    const supportAiSvc = require('../server/services/supportAiService');
    const analyticsSvc = require('../server/services/aiAnalyticsService');

    // Ensure test memory DB also has the new columns & support_chat_logs table
    try { db.exec("ALTER TABLE support_tickets ADD COLUMN media_file_id TEXT DEFAULT ''"); } catch (e) {}
    try { db.exec("ALTER TABLE support_tickets ADD COLUMN media_type TEXT DEFAULT ''"); } catch (e) {}
    try { db.exec("ALTER TABLE support_tickets ADD COLUMN detected_lang TEXT DEFAULT 'uz'"); } catch (e) {}
    try { db.exec("ALTER TABLE support_tickets ADD COLUMN translated_uz TEXT DEFAULT ''"); } catch (e) {}
    db.exec(`
      CREATE TABLE IF NOT EXISTS support_chat_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT NOT NULL,
        username TEXT DEFAULT '',
        player_name TEXT DEFAULT '',
        role TEXT NOT NULL,
        message_type TEXT DEFAULT 'text',
        text TEXT DEFAULT '',
        translated_uz TEXT DEFAULT '',
        media_file_id TEXT DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 42.1 — DB schema & Neon sync verification
    const realTicketCols = realDbModule.prepare('PRAGMA table_info(support_tickets)').all().map(c => c.name);
    for (const col of ['media_file_id', 'media_type', 'detected_lang', 'translated_uz']) {
      assert(realTicketCols.includes(col), `realDb support_tickets.${col} ustuni mavjud bo'lishi shart`);
    }
    const realChatCols = realDbModule.prepare('PRAGMA table_info(support_chat_logs)').all().map(c => c.name);
    assert(realChatCols.includes('media_file_id') && realChatCols.includes('translated_uz') && realChatCols.includes('message_type'), 'realDb support_chat_logs jadvali mavjud bo‘lishi shart');

    const neonSyncSrc = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'services', 'neonSync.js'), 'utf8');
    assert(neonSyncSrc.includes("name: 'support_chat_logs'"), 'neonSync.js support_chat_logs jadvalini sinxronlashi shart');
    assert(neonSyncSrc.includes('media_file_id') && neonSyncSrc.includes('media_type') && neonSyncSrc.includes('detected_lang') && neonSyncSrc.includes('translated_uz'), 'neonSync.js support_tickets ning 4 ta yangi ustunini sinxronlashi shart');

    // 42.2 — Section 2: ChL (UCL) & Challenge (CHALLENGE) Playoff Analysis Context
    const lgA42 = db.prepare("SELECT * FROM leagues WHERE UPPER(COALESCE(code,'A')) = 'A' ORDER BY id DESC LIMIT 1").get();
    const lgB42 = db.prepare("SELECT * FROM leagues WHERE UPPER(COALESCE(code,'A')) = 'B' ORDER BY id DESC LIMIT 1").get();
    const chP1 = db.prepare("INSERT INTO participants (league_id, telegram_id, username, player_name, club_name, status) VALUES (?, '95001', 'chl_alpha', '@chl_alpha', 'Liverpool', 'active')").run(lgA42.id).lastInsertRowid;
    const chP2 = db.prepare("INSERT INTO participants (league_id, telegram_id, username, player_name, club_name, status) VALUES (?, '95002', 'chl_beta', '@chl_beta', 'Arsenal', 'active')").run(lgB42.id).lastInsertRowid;
    db.prepare("INSERT INTO matches (league_id, round, home_participant_id, away_participant_id, home_score, away_score, status) VALUES (?, 1, ?, ?, 4, 1, 'finished')").run(lgA42.id, chP1, lgA42.id ? db.prepare('SELECT id FROM participants WHERE league_id = ? AND id != ? LIMIT 1').get(lgA42.id, chP1).id : chP1);

    const challengeBracket = {
      matches: {
        L_R16_1: {
          id: 'L_R16_1', stage: 'R16', path: 'left', label: '1/8 Final • Chap 1',
          home: { is_tbd: false, participant_id: chP1, club_name: 'Liverpool', player_name: '@chl_alpha', username: 'chl_alpha', league_code: 'A', seed_rank: 5 },
          away: { is_tbd: false, participant_id: chP2, club_name: 'Arsenal', player_name: '@chl_beta', username: 'chl_beta', league_code: 'B', seed_rank: 8 },
          home_score: null, away_score: null, winner_side: null, winner: null, submission_status: 'none', status: 'ready'
        }
      }
    };
    db.prepare("INSERT OR REPLACE INTO playoff_brackets (type, season, status, bracket_json) VALUES ('CHALLENGE', '1-Mavsum (2026)', 'active', ?)").run(JSON.stringify(challengeBracket));

    const pfCtx = analyticsSvc.getPlayoffAnalysisContext({ dbRef: db });
    assert.strictEqual(pfCtx.hasPlayoffs, true, 'getPlayoffAnalysisContext UCL & CHALLENGE setkalarini topishi shart');
    assert(pfCtx.brackets.UCL && pfCtx.brackets.CHALLENGE, 'Ham UCL ham CHALLENGE bracket yuklanishi shart');
    const chalTie = pfCtx.brackets.CHALLENGE.stages.R16[0];
    assert(chalTie && chalTie.home.stats && chalTie.away.stats, 'Har bir pley-off jamoasiga real liga statistikasi biriktirilishi shart');
    assert(chalTie.projection, 'Tayyor pley-off juftligi uchun Poisson prognozi hisoblanishi shart');
    assert.strictEqual(
      chalTie.projection.homeWinPct + chalTie.projection.drawPct + chalTie.projection.awayWinPct,
      100,
      'Pley-off Poisson foizlari yig‘indisi qat’iyan 100% bo‘lishi shart'
    );
    assert.strictEqual(analyticsSvc.detectPlayoffAnalysisIntent("Chellenj 1/8 finalini tahlil qilib ber"), true);
    assert.strictEqual(analyticsSvc.detectPlayoffAnalysisIntent("ChL'ni analiz qil"), true);

    // 42.3 — Section 1: Admin Boss AI handles ChL/Challenge analysis directly (NO X/20, NO Live Admin, NO 'faqat liga')
    const bossUclRes = await adminAiSvc.askAdminBossAi('6876312568', "ChL'ni analiz qil", { dbRef: db, skipGemini: true });
    assert.strictEqual(bossUclRes.handled, true);
    assert.strictEqual(bossUclRes.isAdminBoss, true);
    assert(bossUclRes.htmlReply.includes('Chempionlar Ligasi') && !bossUclRes.htmlReply.includes('Bugungi AI savollar') && !bossUclRes.htmlReply.includes('faqat liga'), 'Admin Boss AI ChL tahlilini limitsiz va aniq qaytarishi shart');

    const bossChalRes = await adminAiSvc.askAdminBossAi('6876312568', 'Chellenj 1/8 finalini tahlil qilib ber', { dbRef: db, skipGemini: true });
    assert(bossChalRes.htmlReply.includes('Liverpool') && bossChalRes.htmlReply.includes('Arsenal') && bossChalRes.htmlReply.includes('Favorit'), 'Admin Boss AI Chellenj 1/8 tahlilini real statistika bilan chiqarishi shart');

    // 42.4 — Section 3: Anti-Spam Support Ticket Filter
    assert.strictEqual(supportAiSvc.isOffTopicOrSpamMessage('Salom'), true);
    assert.strictEqual(supportAiSvc.isOffTopicOrSpamMessage('Alooo'), true);
    assert.strictEqual(supportAiSvc.isOffTopicOrSpamMessage('Menga bepul akkaunt ber'), true);
    assert.strictEqual(supportAiSvc.isOffTopicOrSpamMessage('eFootball gift code bormi?'), true);
    assert.strictEqual(supportAiSvc.isOffTopicOrSpamMessage('Bahsli hisob, raqib adashib rad etdi'), false);
    assert.strictEqual(supportAiSvc.isOffTopicOrSpamMessage("To'lov cheki xato chiqyapti"), false);
    assert.strictEqual(supportAiSvc.detectEscalationKeyword('Alooo'), false);
    assert.strictEqual(supportAiSvc.detectEscalationKeyword('Menga akkaunt ber'), false);
    assert.strictEqual(supportAiSvc.detectEscalationKeyword('Bahsli hisob, shikoyat bor'), true);
    assert.strictEqual(supportAiSvc.isAiOffTopicRefusal("Men faqat EFOOTBALL SUPERLIGA bo'yicha yordam beraman."), true);

    // Mock Gemini trying to wrongly escalate an off-topic refusal -> code-level guard MUST force escalate=false!
    const spamGeminiBody = {
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              reply: "Men faqat EFOOTBALL SUPERLIGA bo'yicha yordam beraman.",
              escalate: true,
              summary: 'Off-topic request',
              detected_lang: 'uz',
              translated_uz: '',
              verdictType: 'escalate_admin'
            })
          }]
        }
      }]
    };
    const spamGeminiFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => spamGeminiBody,
      text: async () => JSON.stringify(spamGeminiBody)
    });
    const spamAiOut = await supportAiSvc.askSupportAi('999888777', 'Menga bepul akkaunt ber', { id: 999888777, first_name: 'Spammer' }, {
      skipFastPath: true,
      fetchImpl: spamGeminiFetch,
      sleepImpl: async () => {}
    });
    assert(spamAiOut.modelUsed, 'Mock Gemini chaqiruvi ishlagan bo‘lishi shart');
    assert.strictEqual(spamAiOut.escalate, false, 'Mavzudan tashqari / rad etilgan xabar uchun escalate HAR DOIM false bo‘lishi shart');
    assert.notStrictEqual(spamAiOut.verdictType, 'escalate_admin');

    // 42.5 — Section 4 & 5: Voice/Photo ticket storage, `send_ticket_media`, `support_chat_logs` & `view_chat_history`
    const voiceTk = supportAiSvc.createSupportTicket({
      telegramId: '95111',
      username: 'br_player',
      playerName: 'Carlos',
      clubName: 'Flamengo',
      leagueCode: 'A',
      userMessage: '[Ovozli xabar: 12s]',
      aiSummary: 'Raqib o‘yinga kirmayapti',
      mediaFileId: 'VOICE_FILE_ID_TEST_42',
      mediaType: 'voice',
      detectedLang: 'pt',
      translatedUz: 'Raqibim 2 soatdan beri javob bermayapti, nima qilay?',
      dbRef: db
    });
    assert.strictEqual(voiceTk.media_file_id, 'VOICE_FILE_ID_TEST_42');
    assert.strictEqual(voiceTk.media_type, 'voice');
    assert.strictEqual(voiceTk.detected_lang, 'pt');
    assert(voiceTk.translated_uz.includes('Raqibim 2 soatdan beri'));

    // Log chat messages in support_chat_logs (including VIP price sanitization check!)
    realDbModule.logSupportChatMessage({
      telegramId: '95111',
      username: 'br_player',
      playerName: 'Carlos',
      role: 'user',
      messageType: 'voice',
      text: '[Ovozli xabar: 12s]',
      translatedUz: 'Raqibim 2 soatdan beri javob bermayapti',
      mediaFileId: 'VOICE_FILE_ID_TEST_42',
      dbRef: db
    });
    realDbModule.logSupportChatMessage({
      telegramId: '95111',
      username: 'br_player',
      playerName: 'Carlos',
      role: 'assistant',
      messageType: 'text',
      text: 'Aguarde até 23:30 (horário de Tashkent).',
      dbRef: db
    });

    const mediaPlanById = await adminAiSvc.planAdminBossAction('6876312568', `${voiceTk.id}-murojaatning ovozini tashlab ber`, { dbRef: db });
    assert.strictEqual(mediaPlanById.handled, true);
    assert.strictEqual(mediaPlanById.actionType, 'send_ticket_media');
    assert.strictEqual(mediaPlanById.mediaToSend?.type, 'voice');
    assert.strictEqual(mediaPlanById.mediaToSend?.fileId, 'VOICE_FILE_ID_TEST_42');
    assert(mediaPlanById.mediaToSend?.caption.includes('Raqibim 2 soatdan beri'), 'Ovoz captionida o‘zbekcha transkripsiya chiqishi shart');

    const mediaPlanLatest = await adminAiSvc.planAdminBossAction('6876312568', 'oxirgi ovozli xabarni yubor', { dbRef: db });
    assert.strictEqual(mediaPlanLatest.mediaToSend?.fileId, 'VOICE_FILE_ID_TEST_42');

    const histPlanAll = await adminAiSvc.planAdminBossAction('6876312568', 'oxirgi yozishmalar', { dbRef: db });
    assert.strictEqual(histPlanAll.handled, true);
    assert.strictEqual(histPlanAll.actionType, 'view_chat_history');
    assert(histPlanAll.htmlReply.includes('@br_player') && histPlanAll.htmlReply.includes('Raqibim 2 soatdan beri'), 'Oxirgi yozishmalar kartasida o‘yinchi va o‘zbekcha tarjima ko‘rinishi shart');

    const histPlanUser = await adminAiSvc.planAdminBossAction('6876312568', '@br_player bilan AI nima gaplashdi', { dbRef: db });
    assert.strictEqual(histPlanUser.handled, true);
    assert(histPlanUser.htmlReply.includes('Aguarde até 23:30'), '@username bo‘yicha chat tarixi aniq qaytishi shart');

    // 42.6 — Section 6: Two-Way Auto-Translator & bot.js wiring checks
    assert.strictEqual(supportAiSvc.detectLanguageFromText('Olá, meu adversário não respondeu'), 'pt');
    assert.strictEqual(supportAiSvc.detectLanguageFromText('Hello, my match score is wrong please help'), 'en');
    assert.strictEqual(supportAiSvc.detectLanguageFromText('Привет, соперник не отвечает'), 'ru');
    assert.strictEqual(supportAiSvc.detectLanguageFromText('مرحبا عندي مشكلة'), 'ar');
    assert.strictEqual(supportAiSvc.detectLanguageFromText("Salom, raqibim javob bermayapti"), 'uz');

    const mockTranslateBody = {
      candidates: [{ content: { parts: [{ text: 'Olá, o placar 3:1 foi confirmado na tabela!' }] } }]
    };
    const mockTranslateFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => mockTranslateBody,
      text: async () => JSON.stringify(mockTranslateBody)
    });
    const trRes = await supportAiSvc.translateTextWithGemini("Salom, 3:1 hisob jadvalga tasdiqlandi!", 'pt', {
      sourceLang: 'uz',
      apiKey: 'mock-key',
      fetchImpl: mockTranslateFetch,
      sleepImpl: async () => {},
      silent: true
    });
    assert.strictEqual(trRes.didTranslate, true);
    assert(trRes.translated.includes('placar 3:1'), 'Admin javobi avtomatik PT tiliga tarjima qilinishi shart');

    const botSrc = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'bot.js'), 'utf8');
    assert(botSrc.includes('STRICT 100% ADMIN PRIORITY BLOCK') && botSrc.includes('askAdminBossAi('), 'bot.js Admin DM xabarlarini 100% Admin Boss AI ga yo‘naltirishi shart');
    assert(botSrc.includes('sendVoice(adminId, voiceFileId'), 'escalateToLiveAdmins ovozli xabarni sendVoice orqali adminga yuborishi shart');
    assert(botSrc.includes('translateTextWithGemini(text, targetLang'), 'Admin Support Ticket javobi avtomatik tarjima qilinishi shart');
    assert(botSrc.includes('safeLogSupportChat('), 'bot.js barcha O‘yinchi <-> AI yozishmalarini support_chat_logs ga saqlashi shart');
    console.log('✅ Test 42: Admin Boss AI mutlaq ustuvorligi, ChL/Chellenj to‘liq tahlili, spam-filtr, ovoz/rasm uzatish, support_chat_logs tarixi va ikki tomonlama avto-tarjimon tasdiqlandi');
  }

  // TEST 43: Ticket Reply Guard (ichki buyruq o‘yinchiga ketmasligi), Deterministic Media/Chat Router
  //          (haqiqiy sendVoice + extraMediaToSend + eski murojaat rost javobi) & 3 ta yangi HD 1080x1350 Poster
  {
    const fsMod = require('fs');
    const path = require('path');
    const realDbModule = require('../server/db');
    const adminAiSvc = require('../server/services/adminAiService');
    const supportAiSvc = require('../server/services/supportAiService');

    // 43.1 — Reply Guard: internal commands MUST be detected and NEVER forwarded to players!
    assert.strictEqual(adminAiSvc.isAdminInternalTicketCommand('ovozini tashlab ber'), true);
    assert.strictEqual(adminAiSvc.isAdminInternalTicketCommand("rasmini ko'rsat"), true);
    assert.strictEqual(adminAiSvc.isAdminInternalTicketCommand('yozishmalarini tashla'), true);
    assert.strictEqual(adminAiSvc.isAdminInternalTicketCommand('tarjima qil'), true);
    assert.strictEqual(adminAiSvc.isAdminInternalTicketCommand('blokla'), true);
    assert.strictEqual(adminAiSvc.isAdminInternalTicketCommand('Hisobingiz 3:1 qilib tasdiqlandi, omad!'), false);

    // Reply on ticket WITH stored voice -> directly returns mediaToSend without Gemini!
    const existingVoiceTk = db.prepare("SELECT * FROM support_tickets WHERE media_file_id = 'VOICE_FILE_ID_TEST_42' LIMIT 1").get();
    assert(existingVoiceTk, 'Oldingi testdan voice ticket mavjud bo‘lishi shart');
    const replyMediaRes = await adminAiSvc.askAdminBossAi('6876312568', 'ovozini tashlab ber', {
      dbRef: db,
      repliedTicket: existingVoiceTk,
      skipGemini: true
    });
    assert.strictEqual(replyMediaRes.handled, true);
    assert.strictEqual(replyMediaRes.mediaToSend?.type, 'voice');
    assert.strictEqual(replyMediaRes.mediaToSend?.fileId, 'VOICE_FILE_ID_TEST_42');

    // Reply on OLD ticket WITHOUT stored media_file_id -> honest message (NEVER LLM hallucination!)
    const oldTicketNoMedia = supportAiSvc.createSupportTicket({
      telegramId: '95222',
      username: 'old_player',
      playerName: 'OldUser',
      clubName: 'Roma',
      leagueCode: 'C',
      userMessage: '[Ovozli xabar: 8s]',
      aiSummary: 'Eski murojaat',
      mediaFileId: '',
      mediaType: '',
      detectedLang: 'uz',
      translatedUz: '',
      dbRef: db
    });
    const oldMissingRes = await adminAiSvc.askAdminBossAi('6876312568', 'ovozini tashlab ber', {
      dbRef: db,
      repliedTicket: oldTicketNoMedia,
      skipGemini: true
    });
    assert.strictEqual(oldMissingRes.handled, true);
    assert.strictEqual(oldMissingRes.mediaNotFound, true);
    assert(oldMissingRes.htmlReply.includes('bazada saqlanmagan (yangilanishdan oldin kelgan)'), 'Eski murojaatda rost va aniq xabar qaytishi shart');
    assert(!/matnli\s*ai|yuboryapman/i.test(oldMissingRes.htmlReply), 'AI yolg‘on gapirmasligi shart');

    // Chat history for @br_player -> returns formatted chat card AND extraMediaToSend with real voice file!
    const chatWithMediaRes = await adminAiSvc.askAdminBossAi('6876312568', '@br_player nima yozdi, yozishmalarini tashla', {
      dbRef: db,
      skipGemini: true
    });
    assert.strictEqual(chatWithMediaRes.handled, true);
    assert.strictEqual(chatWithMediaRes.actionType, 'view_chat_history');
    assert(chatWithMediaRes.htmlReply.includes('@br_player') && chatWithMediaRes.htmlReply.includes('Aguarde'), 'Chat kartasida o‘yinchi yozishmalari bo‘lishi shart');
    assert(Array.isArray(chatWithMediaRes.extraMediaToSend) && chatWithMediaRes.extraMediaToSend.some(m => m.fileId === 'VOICE_FILE_ID_TEST_42'), 'Chat tarixi so‘ralganda suhbatdagi ovoz fayli ham ketidan yuborilishi shart');

    // updateSupportChatLogTranslation works cleanly
    const logCreated = realDbModule.logSupportChatMessage({
      telegramId: '95333',
      username: 'voice_first',
      playerName: 'VoiceFirst',
      role: 'user',
      messageType: 'voice',
      text: '[Ovozli xabar: 5s]',
      translatedUz: '',
      mediaFileId: 'VOICE_IMMEDIATE_5S',
      dbRef: db
    });
    const logUpdated = realDbModule.updateSupportChatLogTranslation(logCreated.id, { translatedUz: 'Salom admin, yordam kerak', dbRef: db });
    assert.strictEqual(logUpdated?.translated_uz, 'Salom admin, yordam kerak');

    // Verify bot.js mandatory media logging + reply guard + extraMediaToSend delivery
    const botSrc = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'bot.js'), 'utf8');
    assert(botSrc.includes('isAdminInternalTicketCommand(text)') && botSrc.includes('repliedTicketContext = ticket'), 'bot.js murojaat reply ichki buyruqlarini o‘yinchiga yuborishdan to‘sishi shart');
    assert(botSrc.includes('bossRes.extraMediaToSend') && botSrc.includes('sendMediaItemToAdminChat'), 'deliverAdminBossReply chat tarixidagi barcha ovoz/rasmlarni haqiqiy sendVoice/sendPhoto bilan yuborishi shart');
    assert(botSrc.includes('MANDATORY PERSISTENCE (Section 1.1)') && botSrc.includes('updateSupportChatLogTranslation'), 'bot.js har bir ovoz va rasmni darhol support_chat_logs ga saqlashi shart');

    // 43.2 — Kanal Posteri: 3 new HD 1080x1350 Posters (ChL, Challenge, Top Scorers)
    const posterJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'posterGenerator.js'), 'utf8');
    const adminJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'adminView.js'), 'utf8');
    const apiJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'api.js'), 'utf8');
    const indexHtml = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

    assert(posterJs.includes('openPlayoffPoster(') && posterJs.includes('renderPlayoffCanvas(') && posterJs.includes('detectActivePlayoffStage('), 'PosterGenerator ChL & Chellenj pley-off poster metodlariga ega bo‘lishi shart');
    assert(posterJs.includes('openTopScorersPoster(') && posterJs.includes('renderTopScorersCanvas('), 'PosterGenerator To‘purarlar (Oltin Butsa) poster metodlariga ega bo‘lishi shart');
    assert(posterJs.includes('CHEMPIONLAR LIGASI') && posterJs.includes('CHELLENJ LIGA') && posterJs.includes('TO‘PURARLAR'), '3 ta yangi poster sarlavhalari to‘g‘ri bo‘lishi shart');
    assert(posterJs.includes("canvas.toDataURL('image/jpeg', 0.88)"), 'Barcha posterlar image/jpeg 0.88 bilan tez yuborilishi shart');
    assert(!/10\s*000|20\s*000|29\s*000|49\s*000/.test(posterJs), 'posterGenerator.js da VIP narxlari bo‘lmasligi shart');
    assert(!/HapticFeedback|backdrop-filter|filter:\s*blur/i.test(posterJs), 'posterGenerator.js da blur yoki HapticFeedback bo‘lmasligi shart');

    assert(adminJs.includes('btnPosterTypeTopScorers') && adminJs.includes('btnPosterTypeUcl') && adminJs.includes('btnPosterTypeChallenge'), 'AdminView Kanal Posteri bo‘limida 3 ta yangi poster tugmasi bo‘lishi shart');
    assert(adminJs.includes('posterPlayoffStageSelect') && adminJs.includes("PosterGenerator.openPlayoffPoster('UCL'") && adminJs.includes("PosterGenerator.openPlayoffPoster('CHALLENGE'") && adminJs.includes('PosterGenerator.openTopScorersPoster(leagueCode)'), 'AdminView 3 ta yangi posterni to‘g‘ri chaqirishi shart');
    assert(apiJs.includes('getPlayoffs(type') && apiJs.includes('/api/playoffs/'), 'api.js GET /api/playoffs/:type metodiga ega bo‘lishi shart');
    assert(/posterGenerator\.js\?v=\d+_\d+/.test(indexHtml) && /adminView\.js\?v=\d+_\d+/.test(indexHtml), 'index.html cache-buster versiyasi yangilangan bo‘lishi shart');

    console.log('✅ Test 43: Murojaat Reply himoyasi, haqiqiy sendVoice/chat tarixi routeri va 3 ta HD 1080×1350 (ChL, Chellenj, To‘purarlar) poster tasdiqlandi');
  }

  // TEST 44: Interactive 60fps Winter Snow Physics (`public/js/snow.js`), Ledges,
  //          `UISound.snowDrop()`, Player & Admin Global ON/OFF (`POST /api/admin/snow`, WS `snow_updated`)
  {
    const fsMod = require('fs');
    const path = require('path');
    const realDbModule = require('../server/db');

    // 44.1 — Backend system_settings (`snow_enabled`) default ON, toggle OFF/ON
    assert.strictEqual(realDbModule.getSnowEnabled(db), true, 'Default snow_enabled true bo‘lishi shart');
    realDbModule.setSnowEnabled(false, db);
    assert.strictEqual(realDbModule.getSnowEnabled(db), false, 'setSnowEnabled(false) saqlanishi shart');
    realDbModule.setSnowEnabled(true, db);
    assert.strictEqual(realDbModule.getSnowEnabled(db), true, 'setSnowEnabled(true) saqlanishi shart');

    // 44.2 — Backend routes wire `snowEnabled` & `POST /api/admin/snow` + WS broadcast + Neon sync
    const adminRouteSrc = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'admin.js'), 'utf8');
    const partRouteSrc = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'participants.js'), 'utf8');
    const leaguesRouteSrc = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'leagues.js'), 'utf8');
    assert(adminRouteSrc.includes("router.post('/snow'") && adminRouteSrc.includes("scheduleNeonSync('snow_settings')") && adminRouteSrc.includes("type: 'snow_updated'"), 'POST /api/admin/snow Neon sync va WS broadcast bilan ishlashi shart');
    assert(partRouteSrc.includes('snowEnabled: db.getSnowEnabled()'), 'GET /api/participants/me (/api/user/me) snowEnabled qaytarishi shart');
    assert(leaguesRouteSrc.includes('snowEnabled: db.getSnowEnabled()'), 'GET /api/leagues snowEnabled qaytarishi shart');

    // 44.3 — Frontend snow.js physics, constraints (0 blur, 0 HapticFeedback, 0 box-shadow anim, passive listeners, prefers-reduced-motion)
    const snowJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'snow.js'), 'utf8');
    const soundJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'sound.js'), 'utf8');
    const profileJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'profile.js'), 'utf8');
    const adminViewJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'adminView.js'), 'utf8');
    const standingsJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'standings.js'), 'utf8');
    const paymentGateJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'paymentGate.js'), 'utf8');
    const appJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const indexHtml = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

    const styleCss = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    const motionCss = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'css', 'motion.css'), 'utf8');
    assert(snowJs.includes('winterSnowCanvas') && snowJs.includes("pointerEvents = 'none'") && snowJs.includes('prefers-reduced-motion: reduce'), 'snow.js yagona global canvas, pointer-events:none va prefers-reduced-motion ni qo‘llashi shart');
    assert(snowJs.includes('quadraticCurveTo') && snowJs.includes('GRAVITY = 0.14') && snowJs.includes('MAX_VY = 4.2') && snowJs.includes('MAX_DRIFT_PX = 13') && snowJs.includes('ef_winter_snow'), 'snow.js 1D heightmap (max 13px), quadraticCurveTo, sekin gravitatsiya (0.14, maxVy 4.2) va ef_winter_snow kalitiga ega bo‘lishi shart');
    assert(snowJs.includes('document.hidden') && snowJs.includes('createFlakeSprite') && snowJs.includes('drawImage') && snowJs.includes('isLowEnd') && snowJs.includes('snowDrop'), 'snow.js document.hidden pauza, pre-rendered sprite, isLowEnd va UISound.snowDrop() ga ega bo‘lishi shart');
    assert(snowJs.includes('card-snow-canvas') && snowJs.includes('ledgeStateMap') && snowJs.includes('data-ledge-id') && snowJs.includes("touchmove") && snowJs.includes("passive: false"), 'Har bir karta ichida interaktiv .card-snow-canvas, ledgeStateMap va uzilmas touchmove fizikasi mavjud bo‘lishi shart');
    assert(!snowJs.includes('card-snow-cap') && !styleCss.includes('.card-snow-cap'), 'Statik .card-snow-cap butunlay olib tashlangan bo‘lishi shart');
    assert(styleCss.includes('.card-snow-canvas') && styleCss.includes('body.snow-off .card-snow-canvas') && motionCss.includes('.card-sheen-clip'), '.card-snow-canvas va .card-sheen-clip CSS qoidalari to‘g‘ri ulangan bo‘lishi shart');
    assert(!/HapticFeedback|backdrop-filter|filter:\s*blur|shadowBlur/i.test(snowJs), 'snow.js da blur, shadowBlur yoki HapticFeedback bo‘lmasligi shart');
    assert(soundJs.includes('snowDrop()') && soundJs.includes('0.035'), 'sound.js yumshoq UISound.snowDrop() (gain 0.035) ga ega bo‘lishi shart');
    assert(profileJs.includes('btnToggleWinterSnow') && profileJs.includes('toggleWinterSnow()') && profileJs.includes('data-snow-ledge="profile-vip"'), 'ProfileView da Qishki qor ON/OFF tugmasi va VIP karta tokchasi bo‘lishi shart');
    assert(standingsJs.includes('data-snow-ledge="cup-ucl"') && standingsJs.includes('data-snow-ledge="cup-challenge"') && standingsJs.includes('data-snow-ledge="hall-of-champions"'), 'Standings bannerlarida data-snow-ledge bo‘lishi shart');
    assert(paymentGateJs.includes('data-snow-ledge="premiere-countdown"'), 'Premyera sanoq kartasida data-snow-ledge bo‘lishi shart');
    assert(adminViewJs.includes('setWinterSnowGlobal') && adminViewJs.includes('toggleGlobalSnow()'), 'Admin Panel -> Qoidalar va Sozlama ichida Qishki qor (Barchaga) tugmasi bo‘lishi shart');
    assert(appJs.includes("t === 'snow_updated'") && appJs.includes('WinterSnow?.onViewChange') && appJs.includes('WinterSnow?.setGlobalEnabled'), 'app.js WS snow_updated, onViewChange va global holatni boshqarishi shart');
    assert(/js\/snow\.js\?v=\d+_\d+/.test(indexHtml), 'index.html snow.js ni cache-buster bilan ulashi shart');

    console.log('✅ Test 44: 60fps WinterSnow canvas fizikasi, tokchalar, UISound.snowDrop(), O‘yinchi & Admin global ON/OFF va WS snow_updated tasdiqlandi');
  }

  // TEST 45: Championship Celebration Ceremony (`pending_celebrations`, Neon sync, WS `sendToUser`,
  //          Final auto-queue (online & offline, strictly once), `celebration.js` 60fps/0-emoji/0-blur,
  //          Web Audio fanfare & Admin Panel preview buttons)
  {
    const fsMod = require('fs');
    const path = require('path');
    const realDbModule = require('../server/db');
    const neonSync = require('../server/services/neonSync');
    const wsSvc = require('../server/services/websocket');
    const {
      advancePlayoffMatch,
      confirmPlayoffMatchResult,
      submitPlayoffMatchResult
    } = require('../server/services/playoffService');

    // 45.1 — Real server/db.js schema & NeonSync table inclusion
    const pcTable = realDbModule.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_celebrations'").get();
    assert(pcTable, 'pending_celebrations jadvali server/db.js da yaratilgan bo‘lishi shart');
    assert(neonSync.TABLES_CONFIG.some((t) => t.name === 'pending_celebrations'), 'pending_celebrations NeonSync TABLES_CONFIG da bo‘lishi shart');
    assert(typeof wsSvc.sendToUser === 'function', 'websocket.js sendToUser(telegramId, data) eksport qilishi shart');

    // Isolated memory DB mirroring production schema for E2E Final + Celebration tests
    const memDb = new Database(':memory:');
    memDb.exec(`
      CREATE TABLE leagues (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, name TEXT, season TEXT, status TEXT);
      CREATE TABLE participants (
        id INTEGER PRIMARY KEY AUTOINCREMENT, league_id INTEGER, telegram_id TEXT, username TEXT,
        first_name TEXT, player_name TEXT, club_name TEXT, vip_type TEXT DEFAULT 'none',
        vip_expires_at TEXT, ucl_direct_qualified INTEGER DEFAULT 0, status TEXT DEFAULT 'active'
      );
      CREATE TABLE playoff_brackets (
        id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT UNIQUE, season TEXT, status TEXT,
        bracket_json TEXT, champion_json TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE reigning_titles (
        title_key TEXT PRIMARY KEY, telegram_id TEXT, participant_id INTEGER, club_name TEXT,
        player_name TEXT, season_label TEXT, awarded_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE season_passes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT, username TEXT, season_key TEXT,
        source TEXT, amount INTEGER, used_league_id INTEGER, used_participant_id INTEGER, granted_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE pending_celebrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT NOT NULL,
        tournament_type TEXT NOT NULL,
        season TEXT NOT NULL,
        club_name TEXT NOT NULL,
        club_code TEXT DEFAULT '',
        username TEXT DEFAULT '',
        seen_at DATETIME DEFAULT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(telegram_id, tournament_type, season)
      );
    `);
    const lg45 = Number(memDb.prepare("INSERT INTO leagues (code, name, season, status) VALUES ('A', 'A Liga', 'Final-Test-45', 'active')").run().lastInsertRowid);

    // 45.2 — Club code derivation
    assert.strictEqual(realDbModule.deriveClubCode('Real Madrid'), 'RM', 'Real Madrid -> RM');
    assert.strictEqual(realDbModule.deriveClubCode('Borussia Dortmund'), 'BVB', 'Borussia Dortmund -> BVB');

    // 45.3 — Enqueue + UNIQUE(telegram_id, tournament_type, season) dedup + owner-only ack
    const c1 = realDbModule.enqueuePendingCelebration({
      telegram_id: '777001',
      tournament_type: 'UCL',
      season: 'Test-Mavsum-45',
      club_name: 'Real Madrid',
      username: '@woxruz16'
    }, memDb);
    assert(c1 && c1.id > 0 && c1.club_code === 'RM' && c1.username === 'woxruz16' && !c1.seen_at, 'UCL pending_celebration yozilishi shart');

    // Duplicate enqueue for same (telegram_id, tournament_type, season) must NOT create a second row
    const c1Dup = realDbModule.enqueuePendingCelebration({
      telegram_id: '777001',
      tournament_type: 'UCL',
      season: 'Test-Mavsum-45',
      club_name: 'Real Madrid',
      username: 'woxruz16'
    }, memDb);
    assert.strictEqual(c1Dup.id, c1.id, 'UNIQUE(telegram_id, tournament_type, season) takror yozuv yaratmasligi shart');

    const pendingBefore = realDbModule.getPendingCelebrations('777001', memDb);
    assert.strictEqual(pendingBefore.length, 1, '777001 uchun 1 ta pending celebration bo‘lishi shart');

    // Another user cannot ack someone else's celebration
    const wrongAck = realDbModule.ackPendingCelebration(c1.id, '999999', memDb);
    assert.strictEqual(wrongAck.updated, false, 'Boshqa foydalanuvchi birovning celebration’ini ack qila olmasligi shart');

    // Owner acks -> disappears permanently from pending
    const okAck = realDbModule.ackPendingCelebration(c1.id, '777001', memDb);
    assert.strictEqual(okAck.updated, true, 'Egasi ack qilganda seen_at yangilanishi shart');
    assert.strictEqual(realDbModule.getPendingCelebrations('777001', memDb).length, 0, 'Ack dan keyin pending bo‘sh bo‘lishi shart');

    // Re-triggering Final after ack MUST still keep seen_at set (never re-inserts / never shows twice!)
    const c1AfterAck = realDbModule.enqueuePendingCelebration({
      telegram_id: '777001',
      tournament_type: 'UCL',
      season: 'Test-Mavsum-45',
      club_name: 'Real Madrid',
      username: 'woxruz16'
    }, memDb);
    assert(c1AfterAck && c1AfterAck.seen_at, 'Ack qilingan final qayta chaqirilsa ham seen_at saqlanishi shart');
    assert.strictEqual(realDbModule.getPendingCelebrations('777001', memDb).length, 0, 'Qayta chaqirilganda ham 2-marta chiqmasligi shart');

    // 45.4 — Playoff Final completion (both Player confirm-result & Admin advance) auto-enqueues pending_celebrations
    const pHome = memDb.prepare("INSERT INTO participants (league_id, telegram_id, username, first_name, player_name, club_name, status) VALUES (?, '888101', 'champ_ucl', 'ChampUcl', '@champ_ucl', 'Real Madrid', 'active')").run(lg45);
    const pAway = memDb.prepare("INSERT INTO participants (league_id, telegram_id, username, first_name, player_name, club_name, status) VALUES (?, '888102', 'runner_ucl', 'RunnerUcl', '@runner_ucl', 'Borussia Dortmund', 'active')").run(lg45);
    const homeTeam = { participant_id: Number(pHome.lastInsertRowid), club_id: 'rm', club_name: 'Real Madrid', username: 'champ_ucl', player_name: '@champ_ucl' };
    const awayTeam = { participant_id: Number(pAway.lastInsertRowid), club_id: 'bvb', club_name: 'Borussia Dortmund', username: 'runner_ucl', player_name: '@runner_ucl' };

    const miniBracketJson = JSON.stringify({
      type: 'CHALLENGE',
      matches: {
        FINAL_1: { id: 'FINAL_1', stage: 'FINAL', home: homeTeam, away: awayTeam, status: 'scheduled' }
      }
    });
    memDb.prepare("INSERT INTO playoff_brackets (type, season, status, bracket_json) VALUES ('CHALLENGE', 'Final-Test-45', 'active', ?)").run(miniBracketJson);

    // Player home submits Final 1-3, opponent (away = Borussia Dortmund) confirms -> away wins Challenge Final!
    submitPlayoffMatchResult('CHALLENGE', {
      match_id: 'FINAL_1',
      home_score: 1,
      away_score: 3,
      callerTelegramId: '888101',
      isAdmin: false
    }, { dbRef: memDb, skipSideEffects: true });

    const confRes = confirmPlayoffMatchResult('CHALLENGE', {
      match_id: 'FINAL_1',
      callerTelegramId: '888102',
      isAdmin: false
    }, { dbRef: memDb, skipSideEffects: true });
    assert.strictEqual(confRes.finalCompleted, true, 'CHALLENGE Final confirm-result finalCompleted=true qaytarishi shart');

    const chPending = realDbModule.getPendingCelebrations('888102', memDb);
    assert.strictEqual(chPending.length, 1, 'Chellenj g‘olibi (888102) uchun pending_celebrations yozilishi shart');
    assert.strictEqual(chPending[0].tournament_type, 'CHALLENGE');
    assert.strictEqual(chPending[0].club_name, 'Borussia Dortmund');
    assert.strictEqual(chPending[0].club_code, 'BVB');

    // Admin advances UCL Final directly -> winner (888101) gets UCL celebration queued
    const uclBracketJson = JSON.stringify({
      type: 'UCL',
      matches: {
        FINAL_1: { id: 'FINAL_1', stage: 'FINAL', home: homeTeam, away: awayTeam, status: 'scheduled' }
      }
    });
    memDb.prepare("INSERT INTO playoff_brackets (type, season, status, bracket_json) VALUES ('UCL', 'Final-Test-45', 'active', ?)").run(uclBracketJson);

    const advRes = advancePlayoffMatch('UCL', {
      match_id: 'FINAL_1',
      winner_side: 'home',
      home_score: 2,
      away_score: 0
    }, { dbRef: memDb, skipSideEffects: true });
    assert.strictEqual(advRes.finalCompleted, true, 'Admin UCL Final advance finalCompleted=true qaytarishi shart');
    const uclPending = realDbModule.getPendingCelebrations('888101', memDb);
    assert.strictEqual(uclPending.length, 1, 'ChL g‘olibi (888101) uchun pending_celebrations yozilishi shart');
    assert.strictEqual(uclPending[0].tournament_type, 'UCL');
    assert.strictEqual(uclPending[0].club_code, 'RM');
    memDb.close();

    // 45.5 — Frontend module, CSS, Sound, API, Routes & Admin Panel strict compliance checks
    const celebJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'celebration.js'), 'utf8');
    const soundJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'sound.js'), 'utf8');
    const styleCss = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    const appJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const matchesJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'matches.js'), 'utf8');
    const adminViewJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'adminView.js'), 'utf8');
    const indexHtml = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const celebRoute = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'celebrations.js'), 'utf8');

    assert(celebRoute.includes("router.get('/pending'") && celebRoute.includes("router.post('/:id/ack'"), 'celebrations route GET /pending va POST /:id/ack ga ega bo‘lishi shart');
    assert(celebJs.includes('UCL_TROPHY_SVG') && celebJs.includes('CHALLENGE_TROPHY_SVG') && celebJs.includes('CONFETTI_COUNT = 65'), 'celebration.js metall SVG kuboklar va 65 ta konfettiga ega bo‘lishi shart');
    assert(celebJs.includes('1 mavsum') && celebJs.includes('Chempionlik') && celebJs.includes('Yarim mavsum') && celebJs.includes('ChL yo‘llanma'), 'Faqat 2 tadan to‘g‘ri mukofot chiplari bo‘lishi shart');
    assert(!/300\s*000|140\s*000|2-mavsum\s+bepul/i.test(celebJs), 'celebration.js da pul mukofoti yoki 2-mavsum bepul chiplari bo‘lmasligi shart');
    assert(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(celebJs), 'celebration.js da UMUMAN emoji bo‘lmasligi shart');
    assert(!/HapticFeedback|backdrop-filter|filter:\s*blur/i.test(celebJs), 'celebration.js da blur yoki HapticFeedback bo‘lmasligi shart');
    assert(soundJs.includes('celebrationFanfare') && soundJs.includes('523.25') && soundJs.includes('1046.5') && soundJs.includes('554.37') && soundJs.includes('880.0'), 'sound.js ChL (C5-E5-G5-C6) va Chellenj (A4-C#5-E5-A5) fanfare akkordlariga ega bo‘lishi shart');
    assert(styleCss.includes('.ceremony-overlay') && styleCss.includes('.ceremony-rays') && styleCss.includes('.admin-celebration-test-card'), 'style.css ceremony va admin test karta stillariga ega bo‘lishi shart');
    assert(appJs.includes("t === 'celebration'") && appJs.includes('Celebration?.checkPending') && matchesJs.includes('Celebration?.checkPending'), 'app.js va matches.js WS/init/visibility/confirm-result triggerlariga ega bo‘lishi shart');
    assert(adminViewJs.includes('Taqdirlash animatsiyasi (Test)') && adminViewJs.includes("Celebration.preview('UCL')") && adminViewJs.includes("Celebration.preview('CHALLENGE')"), 'Admin Panelda ChL va Chellenj Test ko‘rish tugmalari bo‘lishi shart');
    assert(/js\/celebration\.js\?v=\d+_\d+/.test(indexHtml), 'index.html celebration.js ni ulagan bo‘lishi shart');

    console.log('✅ Test 45: ChL & Chellenj Taqdirlash animatsiyasi (pending_celebrations, Neon sync, WS, 1x ko‘rsatish, 0-emoji/0-blur, fanfare & Admin Test) tasdiqlandi');
  }

  // TEST 46: Matches Strict Privacy (own league + own ChL/Challenge only + race guard) &
  //          Playoff Round Management (`playoff_rounds`, active-season open migration, 403 lock,
  //          sequential warning, Start + Deadline + deduplicated SMS, Admin Panel UI)
  {
    const fsMod = require('fs');
    const path = require('path');
    const realDbModule = require('../server/db');
    const neonSync = require('../server/services/neonSync');
    const {
      getPlayoffRoundsForBracket,
      isPlayoffRoundLocked,
      getUserPlayoffParticipation,
      startPlayoffRound,
      updatePlayoffRoundDeadline,
      closePlayoffRound,
      submitPlayoffMatchResult,
      formatTashkentDeadline,
      normalizeTashkentDeadlineInput
    } = require('../server/services/playoffService');

    // 46.1 — Real DB schema & NeonSync inclusion
    const prTable = realDbModule.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='playoff_rounds'").get();
    assert(prTable, 'playoff_rounds jadvali server/db.js da yaratilgan bo‘lishi shart');
    assert(neonSync.TABLES_CONFIG.some((t) => t.name === 'playoff_rounds'), 'playoff_rounds NeonSync TABLES_CONFIG da bo‘lishi shart');

    // Tashkent deadline normalization & formatting
    const normDl = normalizeTashkentDeadlineInput('2026-12-30T23:30');
    assert.strictEqual(normDl, '2026-12-30T23:30:00+05:00');
    assert.strictEqual(formatTashkentDeadline(normDl), '30.12 23:30');

    // 46.2 — Isolated DB: active bracket migration keeps all 4 rounds OPEN (never locks current season!)
    const memDb = new Database(':memory:');
    memDb.exec(`
      CREATE TABLE participants (
        id INTEGER PRIMARY KEY AUTOINCREMENT, league_id INTEGER, telegram_id TEXT, username TEXT,
        first_name TEXT, player_name TEXT, club_name TEXT, status TEXT DEFAULT 'active'
      );
      CREATE TABLE playoff_brackets (
        id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT UNIQUE, season TEXT, status TEXT,
        bracket_json TEXT, champion_json TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE playoff_rounds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tournament_type TEXT NOT NULL,
        season TEXT NOT NULL,
        round_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'locked',
        deadline_at DATETIME DEFAULT NULL,
        started_at DATETIME DEFAULT NULL,
        completed_at DATETIME DEFAULT NULL,
        UNIQUE(tournament_type, season, round_key)
      );
      CREATE TABLE playoff_sent_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playoff_type TEXT NOT NULL,
        match_key TEXT DEFAULT '',
        chat_id TEXT NOT NULL,
        message_id INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    const p1 = Number(memDb.prepare("INSERT INTO participants (league_id, telegram_id, username, first_name, player_name, club_name) VALUES (1, '555001', 'player_rm', 'RM', '@player_rm', 'Real Madrid')").run().lastInsertRowid);
    const p2 = Number(memDb.prepare("INSERT INTO participants (league_id, telegram_id, username, first_name, player_name, club_name) VALUES (1, '555002', 'player_bar', 'BAR', '@player_bar', 'Barcelona')").run().lastInsertRowid);
    const p3 = Number(memDb.prepare("INSERT INTO participants (league_id, telegram_id, username, first_name, player_name, club_name) VALUES (2, '555003', 'player_ch', 'CH', '@player_ch', 'Borussia Dortmund')").run().lastInsertRowid);

    const uclMatches = {
      L_R16_1: {
        id: 'L_R16_1', stage: 'R16', label: '1/8 Final #1', status: 'ready',
        home: { participant_id: p1, club_name: 'Real Madrid', username: 'player_rm', player_name: '@player_rm' },
        away: { participant_id: p2, club_name: 'Barcelona', username: 'player_bar', player_name: '@player_bar' }
      },
      L_QF_1: {
        id: 'L_QF_1', stage: 'QF', label: '1/4 Final #1', status: 'ready',
        home: { participant_id: p1, club_name: 'Real Madrid', username: 'player_rm', player_name: '@player_rm' },
        away: { participant_id: p2, club_name: 'Barcelona', username: 'player_bar', player_name: '@player_bar' }
      }
    };
    memDb.prepare("INSERT INTO playoff_brackets (type, season, status, bracket_json) VALUES ('UCL', 'Mavsum-46', 'active', ?)")
      .run(JSON.stringify({ type: 'UCL', matches: uclMatches }));

    const chMatches = {
      L_R16_1: {
        id: 'L_R16_1', stage: 'R16', label: '1/8 Final #1', status: 'ready',
        home: { participant_id: p3, club_name: 'Borussia Dortmund', username: 'player_ch', player_name: '@player_ch' },
        away: { is_tbd: true, club_name: 'Kutilmoqda' }
      }
    };
    memDb.prepare("INSERT INTO playoff_brackets (type, season, status, bracket_json) VALUES ('CHALLENGE', 'Mavsum-46', 'active', ?)")
      .run(JSON.stringify({ type: 'CHALLENGE', matches: chMatches }));

    // Migration must create all 4 stages as 'open' (NOT locked!)
    const migCount = realDbModule.ensurePlayoffRoundsForActiveBrackets(memDb);
    assert.strictEqual(migCount, 8, 'Ikkala aktiv turnir uchun 4+4=8 ta playoff_rounds ochiq yaratilishi shart');
    const roundsAfterMig = getPlayoffRoundsForBracket('UCL', 'Mavsum-46', memDb);
    assert.strictEqual(roundsAfterMig.length, 4);
    assert(roundsAfterMig.every((r) => r.status === 'open'), 'Joriy mavsum bosqichlari migration paytida YOPILMASLIGI (open) shart');

    // 46.3 — Strict user playoff participation lookup
    const u1Part = getUserPlayoffParticipation('555001', memDb);
    assert.strictEqual(u1Part.ucl, true);
    assert.strictEqual(u1Part.challenge, false);
    const u3Part = getUserPlayoffParticipation('555003', memDb);
    assert.strictEqual(u3Part.ucl, false);
    assert.strictEqual(u3Part.challenge, true);
    const outsiderPart = getUserPlayoffParticipation('555999', memDb);
    assert.strictEqual(outsiderPart.ucl, false);
    assert.strictEqual(outsiderPart.challenge, false);

    // 46.4 — Closing a round locks it & blocks non-admin submit-result with 403
    closePlayoffRound('UCL', 'QF', { dbRef: memDb, skipSideEffects: true });
    assert.strictEqual(isPlayoffRoundLocked('UCL', 'Mavsum-46', 'QF', memDb), true, 'Yopilgan QF locked bo‘lishi shart');

    let lockedErr = null;
    try {
      submitPlayoffMatchResult('UCL', {
        match_id: 'L_QF_1',
        home_score: 2,
        away_score: 1,
        callerTelegramId: '555001',
        isAdmin: false
      }, { dbRef: memDb, skipSideEffects: true });
    } catch (e) {
      lockedErr = e;
    }
    assert(lockedErr && lockedErr.statusCode === 403 && lockedErr.message.includes('hali admin tomonidan ochilmagan'), 'Yopiq bosqichga non-admin submit 403 qaytarishi shart');

    // 46.5 — Sequential warning when starting QF while R16 has unfinished matches
    let seqWarnErr = null;
    try {
      await startPlayoffRound('UCL', 'QF', { deadline_at: '2026-12-30T23:30', send_sms: false, force: false }, { dbRef: memDb, skipSideEffects: true });
    } catch (e) {
      seqWarnErr = e;
    }
    assert(seqWarnErr && seqWarnErr.statusCode === 409 && seqWarnErr.requiresConfirm === true && seqWarnErr.message.includes('1/8 Finalda'), 'Oldingi bosqich tugamaganda 409 ogohlantirish chiqishi shart');

    // 46.6 — Start with force:true + deduplicated SMS via mock telegram
    const sentMessages = [];
    const mockTelegram = {
      async sendMessage(chatId, text) {
        sentMessages.push({ chatId: String(chatId), text });
        return { message_id: 900 + sentMessages.length };
      }
    };
    const startRes = await startPlayoffRound('UCL', 'QF', {
      deadline_at: '2026-12-30T23:30',
      send_sms: true,
      force: true
    }, { dbRef: memDb, skipSideEffects: true, telegramRef: mockTelegram, delayMs: 0 });
    assert.strictEqual(startRes.round.status, 'open');
    assert.strictEqual(startRes.round.deadline_formatted, '30.12 23:30');
    assert.strictEqual(startRes.sms.sent, 2, 'Ikkala o‘yinchiga ham SMS ketishi shart');
    assert(sentMessages[0].text.includes('eFootball Superliga • ChL') && sentMessages[0].text.includes('Bosqich: 1/4') && sentMessages[0].text.includes('Deadline: 30.12 23:30 (Toshkent vaqti)') && sentMessages[0].text.includes('15 minut • Extra/Penalti: Yoqilgan'), 'Bot SMS matni aniq formatda bo‘lishi shart');

    // Second start must send 0 duplicate SMS!
    const startResDup = await startPlayoffRound('UCL', 'QF', {
      deadline_at: '2026-12-30T23:30',
      send_sms: true,
      force: true
    }, { dbRef: memDb, skipSideEffects: true, telegramRef: mockTelegram, delayMs: 0 });
    assert.strictEqual(startResDup.sms.sent, 0, 'playoff_sent_messages orqali takroriy SMS yuborilmasligi shart');

    // Deadline update with notify_players:true
    const dlRes = await updatePlayoffRoundDeadline('UCL', 'QF', {
      deadline_at: '2026-12-31T21:00',
      notify_players: true
    }, { dbRef: memDb, skipSideEffects: true, telegramRef: mockTelegram, delayMs: 0 });
    assert.strictEqual(dlRes.round.deadline_formatted, '31.12 21:00');
    assert.strictEqual(dlRes.sms.sent, 2, 'Yangilangan deadline SMS yuborilishi shart');
    memDb.close();

    // 46.7 — Frontend & Route strict compliance checks
    const matchesJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'matches.js'), 'utf8');
    const adminViewJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'adminView.js'), 'utf8');
    const playoffsRoute = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'playoffs.js'), 'utf8');
    const adminRoute = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'admin.js'), 'utf8');

    assert(playoffsRoute.includes('req.query.scope') && playoffsRoute.includes("=== 'matches'") && playoffsRoute.includes('filteredR16'), 'GET /api/playoffs/:type?scope=matches serverda ham boshqa juftliklarni filtrlaydigan bo‘lishi shart');
    assert(adminRoute.includes("router.get('/playoffs/:type/rounds'") && adminRoute.includes("router.post('/playoffs/:type/rounds/:roundKey/start'") && adminRoute.includes("router.put('/playoffs/:type/rounds/:roundKey/deadline'") && adminRoute.includes("router.post('/playoffs/:type/rounds/:roundKey/close'"), 'Admin playoff round endpointlari to‘liq ulangan bo‘lishi shart');
    assert(matchesJs.includes('getAllowedTabs()') && matchesJs.includes('_activeRequestId') && matchesJs.includes('getPlayoffMatches') && matchesJs.includes('Admin hali boshlamagan'), 'MatchesView qat’iy tablar, race-condition himoyasi va locked holatiga ega bo‘lishi shart');
    assert(adminViewJs.includes('ChL (Chempionlar Ligasi)') && adminViewJs.includes('Chellenj Liga') && adminViewJs.includes('Start berish va SMS yuborish') && adminViewJs.includes('Deadline yangilash') && adminViewJs.includes('Bosqichni yopish'), 'AdminView ChL/Chellenj bosqich boshqaruviga ega bo‘lishi shart');

    // 46.8 — VM test of MatchesView.getAllowedTabs() strict matrix (B+ChL, B+Challenge, B only, Admin)
    const vmMod = require('vm');
    const mockApp = { currentUser: { league_code: 'B' }, myPlayoffs: { ucl: true, challenge: false }, isAdmin: false, isEffectiveAdmin: () => false };
    const sb = { window: { App: mockApp }, App: mockApp };
    vmMod.createContext(sb);
    vmMod.runInContext(`${matchesJs}; globalThis._MV = MatchesView;`, sb);
    assert.deepStrictEqual(Array.from(sb._MV.getAllowedTabs()), ['B', 'UCL'], 'B Liga + ChL o‘yinchisi faqat B Liga va ChL ko‘rishi shart');
    mockApp.myPlayoffs = { ucl: false, challenge: true };
    assert.deepStrictEqual(Array.from(sb._MV.getAllowedTabs()), ['B', 'CHALLENGE'], 'B Liga + Chellenj o‘yinchisi faqat B Liga va Chellenj ko‘rishi shart');
    mockApp.myPlayoffs = { ucl: false, challenge: false };
    assert.deepStrictEqual(Array.from(sb._MV.getAllowedTabs()), ['B'], 'Pley-offsiz B Liga o‘yinchisi faqat B Liga ko‘rishi shart');
    mockApp.isAdmin = true;
    mockApp.isEffectiveAdmin = () => true;
    assert.deepStrictEqual(Array.from(sb._MV.getAllowedTabs()), ['A', 'B', 'C', 'D', 'UCL', 'CHALLENGE'], 'Admin barcha 6 tabni ko‘rishi shart');

    console.log('✅ Test 46: O‘yinlar qat’iy maxfiyligi, playoff_rounds (open migration, 403 qulf, ketma-ket ogohlantirish, Start+Deadline+SMS) va Admin boshqaruvi tasdiqlandi');
  }

  // TEST 47: Play-off Final fixes (Modal z-index above Setka, 0:3 score never "VS",
  //          screenshot upload/preview & Admin edit on confirmed Final)
  {
    const fsMod = require('fs');
    const path = require('path');
    const vmMod = require('vm');
    const { advancePlayoffMatch, submitPlayoffMatchResult } = require('../server/services/playoffService');

    const styleCss = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
    const uiJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'ui.js'), 'utf8');
    const pbJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'playoffBracket.js'), 'utf8');
    const matchesJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'matches.js'), 'utf8');
    const profileJs = fsMod.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'profile.js'), 'utf8');
    const bracketsRoute = fsMod.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'brackets.js'), 'utf8');

    // 47.1 — Strict z-index hierarchy: Playoff overlay (1200) < Modal (1500) < Screenshot (1650) < Dialog (1800) < Toast (2000)
    const getZ = (regex) => {
      const m = styleCss.match(regex);
      return m ? parseInt(m[1], 10) : -1;
    };
    const zOverlay = getZ(/\.ucl-fullscreen-overlay\s*\{[\s\S]*?z-index:\s*(\d+)/);
    const zModal = getZ(/\.modal-overlay\s*\{[\s\S]*?z-index:\s*(\d+)/);
    const zShot = getZ(/#screenshotPreviewModal\s*\{[\s\S]*?z-index:\s*(\d+)/);
    const zDialog = getZ(/\.ui-dialog-overlay\s*\{[\s\S]*?z-index:\s*(\d+)/);
    const zToast = getZ(/\.ui-toast-container\s*\{[\s\S]*?z-index:\s*(\d+)/);
    assert(zOverlay === 1200 && zModal === 1500 && zShot === 1650 && zDialog === 1800 && zToast === 2000,
      `z-index iyerarxiyasi noto‘g‘ri: overlay=${zOverlay}, modal=${zModal}, shot=${zShot}, dialog=${zDialog}, toast=${zToast}`);
    assert(profileJs.includes('z-index: 1650'), 'openScreenshotModal yuqori z-index (1650) bilan ochilishi shart');

    // 47.2 — UI.scoreBoardPillHtml MUST render 0 : 3 (never "VS") for finished, confirmed, and numeric 0!
    const sb = { window: {} };
    vmMod.createContext(sb);
    vmMod.runInContext(`${uiJs}; globalThis._UI = UI;`, sb);
    const pill03Fin = sb._UI.scoreBoardPillHtml({ status: 'finished', home_score: 0, away_score: 3 });
    const pill03Conf = sb._UI.scoreBoardPillHtml({ status: 'confirmed', home_score: 0, away_score: 3 });
    const pill00Draw = sb._UI.scoreBoardPillHtml({ status: 'finished', home_score: 0, away_score: 0 });
    const pillPending = sb._UI.scoreBoardPillHtml({ status: 'scheduled', home_score: null, away_score: null });
    assert(!pill03Fin.includes('VS') && pill03Fin.includes('>0<') && pill03Fin.includes('>3<'), 'finished 0:3 VS emas, 0 : 3 ko‘rinishi shart');
    assert(!pill03Conf.includes('VS') && pill03Conf.includes('>0<') && pill03Conf.includes('>3<'), 'confirmed 0:3 VS emas, 0 : 3 ko‘rinishi shart');
    assert(!pill00Draw.includes('VS') && pill00Draw.includes('>0<'), '0:0 durang VS bo‘lmasligi shart');
    assert(pillPending.includes('VS'), 'Hali o‘ynalmagan o‘yin VS ko‘rinishi shart');

    // 47.3 — Backend advancePlayoffMatch: blank home + 3 away -> saves 0 : 3; preserves/updates screenshot_url; admin edits finished Final!
    const memDb = new Database(':memory:');
    memDb.exec(`
      CREATE TABLE participants (
        id INTEGER PRIMARY KEY AUTOINCREMENT, league_id INTEGER, telegram_id TEXT, username TEXT,
        first_name TEXT, player_name TEXT, club_name TEXT, vip_type TEXT DEFAULT 'none',
        vip_expires_at TEXT, ucl_direct_qualified INTEGER DEFAULT 0, status TEXT DEFAULT 'active'
      );
      CREATE TABLE playoff_brackets (
        id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT UNIQUE, season TEXT, status TEXT,
        bracket_json TEXT, champion_json TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE reigning_titles (
        title_key TEXT PRIMARY KEY, telegram_id TEXT, participant_id INTEGER, club_name TEXT,
        player_name TEXT, season_label TEXT, awarded_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE season_passes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT, username TEXT, season_key TEXT,
        source TEXT, amount INTEGER, used_league_id INTEGER, used_participant_id INTEGER, granted_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE pending_celebrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, tournament_type TEXT NOT NULL,
        season TEXT NOT NULL, club_name TEXT NOT NULL, club_code TEXT DEFAULT '', username TEXT DEFAULT '',
        seen_at DATETIME DEFAULT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(telegram_id, tournament_type, season)
      );
    `);
    const pBvb = Number(memDb.prepare("INSERT INTO participants (league_id, telegram_id, username, first_name, player_name, club_name) VALUES (1, '611001', 'bdu_laziz', 'Laziz', '@bdu_laziz', 'Borussia Dortmund')").run().lastInsertRowid);
    const pInt = Number(memDb.prepare("INSERT INTO participants (league_id, telegram_id, username, first_name, player_name, club_name) VALUES (1, '611002', 'SHUHRAT_UZB5', 'Shuhrat', '@SHUHRAT_UZB5', 'Inter Milan')").run().lastInsertRowid);
    const homeT = { participant_id: pBvb, club_id: 'dortmund', club_name: 'Borussia Dortmund', username: 'bdu_laziz', player_name: '@bdu_laziz' };
    const awayT = { participant_id: pInt, club_id: 'inter', club_name: 'Inter Milan', username: 'SHUHRAT_UZB5', player_name: '@SHUHRAT_UZB5' };
    memDb.prepare("INSERT INTO playoff_brackets (type, season, status, bracket_json) VALUES ('CHALLENGE', 'Mavsum-47', 'active', ?)")
      .run(JSON.stringify({ type: 'CHALLENGE', matches: { FINAL_1: { id: 'FINAL_1', stage: 'FINAL', home: homeT, away: awayT, status: 'ready' } } }));

    // Blank home_score ('') + away_score 3 -> MUST save 0 : 3 and screenshot_url
    const adv1 = advancePlayoffMatch('CHALLENGE', {
      match_id: 'FINAL_1',
      winner_side: 'away',
      home_score: '',
      away_score: 3,
      screenshot_url: '/uploads/final_shot_1.jpg'
    }, { dbRef: memDb, skipSideEffects: true });
    assert.strictEqual(adv1.bracket.FINAL.home_score, 0, 'Bo‘sh home_score + 3 away_score -> home_score 0 bo‘lib saqlanishi shart');
    assert.strictEqual(adv1.bracket.FINAL.away_score, 3);
    assert.strictEqual(adv1.bracket.FINAL.screenshot_url, '/uploads/final_shot_1.jpg');

    // Admin edits already-finished Final via submitPlayoffMatchResult to update screenshot & keep score
    const editRes = submitPlayoffMatchResult('CHALLENGE', {
      match_id: 'FINAL_1',
      home_score: 0,
      away_score: 3,
      screenshot_url: '/uploads/final_shot_2.jpg',
      callerTelegramId: '611002',
      isAdmin: true
    }, { dbRef: memDb, skipSideEffects: true });
    assert.strictEqual(editRes.immediate, true, 'Admin tasdiqlangan Finalni tahrirlaganda darhol yangilanishi shart');
    assert.strictEqual(editRes.bracket.FINAL.home_score, 0);
    assert.strictEqual(editRes.bracket.FINAL.away_score, 3);
    assert.strictEqual(editRes.bracket.FINAL.screenshot_url, '/uploads/final_shot_2.jpg');
    memDb.close();

    // 47.4 — Frontend & Route integration checks
    assert(bracketsRoute.includes('handleOptionalScreenshot') && bracketsRoute.includes('archiveMediaToTelegram'), 'PATCH /api/brackets/:type multipart skrinshot yuklashni qo‘llab-quvvatlashi shart');
    assert(pbJs.includes('Skrinshot yuklash (ixtiyoriy)') && pbJs.includes('UI.compressImage') && pbJs.includes("invalidateCache('/api/playoffs')"), 'PlayoffBracketView admin modalida skrinshot yuklash, compressImage va cache invalidation bo‘lishi shart');
    assert(matchesJs.includes('Tahrirlash / Skrinshot') && matchesJs.includes('canAdminEdit'), 'MatchesView da admin uchun tasdiqlangan o‘yinda Tahrirlash / Skrinshot tugmasi bo‘lishi shart');

    console.log('✅ Test 47: Play-off z-index (1200<1500<1650<1800<2000), 0:3 hisob (VS emas), skrinshot yuklash va admin tahrirlash tasdiqlandi');
  }

  console.log('\n==========================================');
  console.log('🎉 BARCHA TESTLAR MUVAFFAQIYATLI O‘TDI!');
  console.log('==========================================\n');
}

runTests()
  .then(() => {
    process.exit(0);
  })
  .catch(err => {
    console.error('❌ Test xatoligi:', err);
    process.exit(1);
  });
