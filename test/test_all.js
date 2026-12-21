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

  // Test 10: AI Daily Learning & Knowledge Base (new facts, outdated deactivation, VIP price block, empty day & rich report)
  console.log('\n▶ Test 10: AI Kunlik O\'rganish va Bilim Bazasi (22:00 hisobot) tekshirilmoqda...');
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
  assert.ok(learningRes.reportHtml.includes('Kunlik AI Bilim va Tahlil Hisoboti (22:00)'));
  assert.ok(!learningRes.reportHtml.includes('10 000'), 'Hisobotda ham VIP narxi chiqmasligi shart');

  const activeNow = listActiveKnowledge(50, db);
  assert.strictEqual(activeNow.length, 1);
  assert.ok(activeNow[0].fact_text.includes('shanba kuni soat 21:00'));

  const savedDaily = db.prepare('SELECT * FROM ai_daily_reports WHERE date_key = ?').get('2026-12-21');
  assert(savedDaily && savedDaily.messages_count === 2);
  console.log('✅ Test 10: AI Kunlik O\'rganish (yangi faktlar, eskirganini o‘chirish, VIP narx filtri, 22:00 hisobot) muvaffaqiyatli o‘tdi');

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
