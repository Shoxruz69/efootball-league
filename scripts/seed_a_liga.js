/**
 * One-time Seed / Migration Script: A Liga (1-14 rounds exact results + 15-26 rounds schedule)
 *
 * Guarantees:
 * 1. Hydrates from Neon Lakebase Postgres FIRST (when DATABASE_URL is configured) so
 *    B/C/D divisions and system_settings (e.g., Efootball_League_media archive) are preserved.
 * 2. Preserves any already-bound numeric telegram_id if re-run for matching LOWER(username).
 * 3. Inserts all 14 A Liga participants (13 active + Real Madrid withdrawn), 98 matches for
 *    Rounds 1-14 (94 finished + 4 cancelled, no screenshots), and 84 scheduled matches for
 *    Rounds 15-26 (reversed home/away of Rounds 2-13).
 * 4. Sets current_round = 15, total_rounds = 26, locks Rounds 1-14, keeps 15 open, and
 *    leaves 16-26 auto-locked until Round 15 completes.
 * 5. Recalculates and strictly verifies Top-3 standings:
 *    #1 Manchester United (37 pts, +42)
 *    #2 Liverpool         (37 pts, +34)
 *    #3 Al Hilol          (27 pts, +17)
 * 6. Flushes the updated snapshot atomically to Neon Lakebase Postgres.
 *
 * Usage:
 *   node scripts/seed_a_liga.js
 *   node scripts/seed_a_liga.js --dry-run   (local SQLite check without flushing to Neon)
 */

require('dotenv').config();

const db = require('../server/db');
const { getClubById } = require('../data/clubs');
const { calculateStandings } = require('../server/services/fixtureGenerator');
const { resolveLeague } = require('../server/services/leagueHelper');
const {
  initNeonSync,
  scheduleNeonSync,
  flushNeonSync,
  closeNeonPool,
  getNeonStatus
} = require('../server/services/neonSync');

const DRY_RUN = process.argv.includes('--dry-run');

const A_LIGA_PARTICIPANTS = [
  { code: 'hil', clubId: 'hil',         label: 'Al Hilol',          username: 'fcandijan_presss',       status: 'active' },
  { code: 'ars', clubId: 'arsenal',     label: 'Arsenal',           username: 'Tokhtasinov',            status: 'active' },
  { code: 'bar', clubId: 'barcelona',   label: 'Barcelona',         username: 'Kozimjonov_Muhammadjon', status: 'active' },
  { code: 'rma', clubId: null,          label: 'Chetlatilgan',      username: null,                     status: 'withdrawn' },
  { code: 'acm', clubId: 'ac_milan',    label: 'Milan',             username: 'Umar_0077',              status: 'active' },
  { code: 'gal', clubId: 'gal',         label: 'Galatasaray',       username: 'Abduazizov_A',           status: 'active' },
  { code: 'liv', clubId: 'liverpool',   label: 'Liverpool',         username: 's1_toni',                status: 'active' },
  { code: 'mun', clubId: 'man_united',  label: 'Manchester United', username: 'zaabir7',                status: 'active' },
  { code: 'san', clubId: 'san',         label: 'Santos',            username: 'aziiz0707',              status: 'active' },
  { code: 'psg', clubId: 'psg',         label: 'PSG',               username: 'MA19_S',                 status: 'active' },
  { code: 'mci', clubId: 'man_city',    label: 'Manchester City',   username: 'Muzaffarovich_021',      status: 'active' },
  { code: 'mon', clubId: 'monaco',      label: 'Monaco',            username: 'jamoldin_nurmatjonov',   status: 'active' },
  { code: 'bvb', clubId: 'dortmund',    label: 'Borussia Dortmund', username: 'bdu_laziz',              status: 'active' },
  { code: 'int', clubId: 'inter',       label: 'Inter',             username: 'SHUHRAT_UZB5',           status: 'active' }
];

// Rounds 1-14 exact results (Rounds 1-4 Nasaf recorded under 'gal'; null = cancelled)
const A_LIGA_ROUNDS_1_TO_14 = {
  1:  [['mon','liv',2,6], ['acm','rma',0,3], ['ars','mci',4,4], ['psg','bar',1,1], ['int','bvb',2,2], ['mun','gal',11,4], ['hil','san',7,2]],
  2:  [['mon','rma',0,3], ['liv','mci',2,0], ['acm','bar',1,0], ['ars','bvb',null,null], ['psg','gal',6,0], ['int','san',4,4], ['mun','hil',4,0]],
  3:  [['mon','mci',1,0], ['rma','bar',0,3], ['liv','bvb',3,1], ['acm','gal',0,3], ['ars','san',2,8], ['psg','hil',2,1], ['int','mun',2,2]],
  4:  [['mon','bar',3,2], ['mci','bvb',4,10], ['rma','gal',0,3], ['liv','san',6,2], ['acm','hil',4,0], ['ars','mun',1,6], ['psg','int',1,2]],
  5:  [['mon','bvb',3,2], ['bar','gal',3,4], ['mci','san',4,5], ['rma','hil',0,3], ['liv','mun',4,1], ['acm','int',3,1], ['ars','psg',1,7]],
  6:  [['mon','gal',7,3], ['bvb','san',4,5], ['bar','hil',1,5], ['mci','mun',5,8], ['rma','int',0,3], ['liv','psg',2,2], ['acm','ars',3,2]],
  7:  [['mon','san',7,4], ['gal','hil',0,2], ['bvb','mun',3,5], ['bar','int',3,4], ['mci','psg',4,2], ['rma','ars',0,3], ['liv','acm',6,0]],
  8:  [['mon','hil',0,3], ['san','mun',2,8], ['gal','int',6,5], ['bvb','psg',3,1], ['bar','ars',3,0], ['mci','acm',1,2], ['rma','liv',0,3]],
  9:  [['mon','mun',0,6], ['hil','int',0,1], ['san','psg',1,0], ['gal','ars',4,3], ['bvb','acm',3,4], ['bar','liv',2,6], ['mci','rma',3,0]],
  10: [['mon','int',3,4], ['mun','psg',3,0], ['hil','ars',3,0], ['san','acm',5,1], ['gal','liv',3,5], ['bvb','rma',3,0], ['bar','mci',3,5]],
  11: [['mon','psg',null,null], ['int','ars',3,1], ['mun','acm',4,1], ['hil','liv',1,2], ['san','rma',3,0], ['gal','mci',3,1], ['bvb','bar',null,null]],
  12: [['psg','acm',3,5], ['int','liv',3,0], ['mun','rma',5,1], ['hil','mci',5,1], ['san','bar',5,0], ['gal','bvb',3,6], ['mon','ars',null,null]],
  13: [['mon','acm',0,1], ['ars','liv',0,3], ['psg','rma',3,0], ['int','mci',2,1], ['mun','bar',1,0], ['hil','bvb',3,0], ['san','gal',5,6]],
  14: [['liv','mon',5,2], ['rma','acm',0,3], ['mci','ars',3,2], ['bar','psg',3,3], ['bvb','int',5,2], ['gal','mun',3,4], ['san','hil',2,3]]
};

async function runSeed() {
  console.log(`\n=== A LIGA SEED / MIGRATION ${DRY_RUN ? '(DRY RUN)' : '(LIVE)'} ===`);

  // 1. Hydrate from Neon first so we NEVER lose system_settings (media archive) or B/C/D leagues
  const hasNeonUrl = Boolean((process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED || '').trim());
  if (!DRY_RUN && hasNeonUrl) {
    console.log('1. Hydrating current live state from Neon Lakebase Postgres...');
    await initNeonSync(db);
    const mediaRow = db.prepare("SELECT value FROM system_settings WHERE key = 'media_archive_chat_title'").get();
    console.log(`   Media Archive preserved: ${mediaRow ? mediaRow.value : '(not configured)'}`);
  } else {
    console.log('1. Running against local SQLite only.');
  }

  db.ensureFourLeagues();
  const leagueA = resolveLeague('A');
  if (!leagueA) {
    throw new Error('A Liga record could not be resolved!');
  }
  console.log(`2. Target League: #${leagueA.id} (${leagueA.code} - ${leagueA.name}, ${leagueA.season})`);

  // Verify every club exists in data/clubs.js before touching DB
  for (const item of A_LIGA_PARTICIPANTS) {
    if (!item.clubId) continue;
    const club = getClubById(item.clubId);
    if (!club) {
      throw new Error(`Club "${item.clubId}" (${item.code}) not found in data/clubs.js!`);
    }
  }

  // Preserve any already-linked real numeric telegram_id / first_name for matching usernames in A Liga
  const existingLinked = new Map();
  const prevRows = db.prepare(`
    SELECT username, telegram_id, first_name, vip_type, vip_expires_at
    FROM participants
    WHERE league_id = ? AND username IS NOT NULL AND TRIM(username) != ''
  `).all(leagueA.id);
  for (const r of prevRows) {
    if (r.telegram_id && /^\d+$/.test(String(r.telegram_id).trim())) {
      const key = String(r.username).trim().replace(/^@+/, '').toLowerCase();
      existingLinked.set(key, {
        telegram_id: String(r.telegram_id).trim(),
        first_name: r.first_name || null,
        vip_type: r.vip_type || 'none',
        vip_expires_at: r.vip_expires_at || null
      });
    }
  }

  // Build Round Locks: explicitly lock completed Rounds 1..14;
  // leave Round 15 open (current_round = 15) and Rounds 16..26 unlocked in JSON so
  // isRoundLockedForLeague() locks them automatically (> current_round) AND auto-advance works!
  const roundLocks = {};
  for (let r = 1; r <= 14; r++) {
    roundLocks[String(r)] = true;
  }
  const deadlineIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  let insertedParticipants = 0;
  let finishedCount = 0;
  let cancelledCount = 0;
  let scheduledCount = 0;

  const seedTx = db.transaction(() => {
    // Clear ONLY A Liga's old match/participant data (leave B/C/D and system_settings untouched!)
    db.prepare('DELETE FROM predictions WHERE match_id IN (SELECT id FROM matches WHERE league_id = ?)').run(leagueA.id);
    db.prepare('DELETE FROM motw_votes WHERE league_id = ?').run(leagueA.id);
    db.prepare('DELETE FROM postpone_requests WHERE league_id = ?').run(leagueA.id);
    db.prepare('DELETE FROM reminder_logs WHERE league_id = ?').run(leagueA.id);
    db.prepare('DELETE FROM matches WHERE league_id = ?').run(leagueA.id);
    db.prepare('DELETE FROM participants WHERE league_id = ?').run(leagueA.id);

    // Insert 14 A Liga participants
    const codeToParticipantId = new Map();
    const insertParticipant = db.prepare(`
      INSERT INTO participants (
        league_id, telegram_id, username, first_name, player_name,
        club_id, club_name, club_badge_color, avatar_url,
        vip_type, vip_expires_at, tech_losses,
        base_played, base_won, base_drawn, base_lost, base_gf, base_ga, base_points,
        status, waitlist_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?, 0)
    `);

    for (const p of A_LIGA_PARTICIPANTS) {
      const club = p.clubId ? getClubById(p.clubId) : null;
      const cleanU = p.username ? String(p.username).trim().replace(/^@+/, '') : null;
      const linked = cleanU ? existingLinked.get(cleanU.toLowerCase()) : null;

      const tgId = linked
        ? linked.telegram_id
        : (cleanU ? `pending_${cleanU.toLowerCase()}` : `withdrawn_${p.code}`);
      const playerName = cleanU ? `@${cleanU}` : (club ? club.name : (p.label || 'Chetlatilgan'));
      const firstName = linked ? linked.first_name : null;
      const vipType = linked ? linked.vip_type : 'none';
      const vipExpires = linked ? linked.vip_expires_at : null;

      const info = insertParticipant.run(
        leagueA.id,
        tgId,
        cleanU,
        firstName,
        playerName,
        club ? club.id : null,
        club ? club.name : (p.label || 'Chetlatilgan'),
        club ? club.color : '#6b7280',
        vipType,
        vipExpires,
        p.status
      );
      codeToParticipantId.set(p.code, Number(info.lastInsertRowid));
      insertedParticipants++;
    }

    const insertMatch = db.prepare(`
      INSERT INTO matches (
        league_id, round, home_participant_id, away_participant_id,
        home_score, away_score, status, screenshot_url,
        home_confirmed, away_confirmed, dispute_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    `);

    // Insert Rounds 1..14 exact results
    for (let round = 1; round <= 14; round++) {
      const list = A_LIGA_ROUNDS_1_TO_14[round];
      if (!Array.isArray(list) || list.length !== 7) {
        throw new Error(`Round ${round} must have exactly 7 matches.`);
      }
      for (const [homeCode, awayCode, hs, as] of list) {
        const homeId = codeToParticipantId.get(homeCode);
        const awayId = codeToParticipantId.get(awayCode);
        if (!homeId || !awayId) {
          throw new Error(`Unknown club code in Round ${round}: ${homeCode} vs ${awayCode}`);
        }
        if (hs === null || as === null) {
          insertMatch.run(leagueA.id, round, homeId, awayId, null, null, 'cancelled', 0, 0, 'Bekor qilingan uchrashuv');
          cancelledCount++;
        } else {
          insertMatch.run(leagueA.id, round, homeId, awayId, hs, as, 'finished', 1, 1, null);
          finishedCount++;
        }
      }
    }

    // Generate Rounds 15..26 by reversing home/away of Rounds 2..13
    for (let srcRound = 2; srcRound <= 13; srcRound++) {
      const targetRound = srcRound + 13; // 2 -> 15, ..., 13 -> 26
      const srcMatches = A_LIGA_ROUNDS_1_TO_14[srcRound];
      for (const [origHome, origAway] of srcMatches) {
        const homeId = codeToParticipantId.get(origAway); // Reversed!
        const awayId = codeToParticipantId.get(origHome);
        insertMatch.run(leagueA.id, targetRound, homeId, awayId, null, null, 'scheduled', 0, 0, null);
        scheduledCount++;
      }
    }

    // Update A Liga metadata: current_round = 15, total_rounds = 26, Rounds 1..14 locked
    db.prepare(`
      UPDATE leagues
      SET status = 'active',
          participant_limit = 14,
          current_round = 15,
          total_rounds = 26,
          registration_open = 1,
          round_locks_json = ?,
          round_deadline_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(JSON.stringify(roundLocks), deadlineIso, leagueA.id);
  });

  seedTx();

  console.log(`3. Seeded A Liga: ${insertedParticipants} participants, ${finishedCount} finished + ${cancelledCount} cancelled (Rounds 1-14), ${scheduledCount} scheduled (Rounds 15-26).`);

  // 4. Recalculate and strictly verify standings
  const participants = db.prepare(
    "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn')"
  ).all(leagueA.id);
  const matches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(leagueA.id);
  const standings = calculateStandings(participants, matches);

  console.log('\n4. Verified A Liga Standings (after Rounds 1-14):');
  console.log('   #  | Klub                 | Username                  | O  | G  | D  | M  | UG:OG  | +/-  | Och | Status');
  console.log('   ---+----------------------+---------------------------+----+----+----+----+--------+------+-----+----------');
  for (const s of standings) {
    const gdStr = (s.goal_diff >= 0 ? '+' : '') + String(s.goal_diff);
    console.log(
      `   ${String(s.rank).padStart(2)} | ${s.club_name.padEnd(20)} | ${String(s.player_name).padEnd(25)} | ${String(s.played).padStart(2)} | ${String(s.won).padStart(2)} | ${String(s.drawn).padStart(2)} | ${String(s.lost).padStart(2)} | ${String(s.goals_for).padStart(2)}:${String(s.goals_against).padEnd(3)} | ${gdStr.padStart(4)} | ${String(s.points).padStart(3)} | ${s.status}`
    );
  }

  // Strict Assertions
  if (standings.length !== 14) {
    throw new Error(`Expected 14 teams in standings, got ${standings.length}`);
  }
  const [first, second, third] = standings;
  if (first.club_id !== 'man_united' || first.points !== 37 || first.goal_diff !== 42) {
    throw new Error(`#1 verification failed! Got ${first.club_name} (${first.points} pts, GD ${first.goal_diff})`);
  }
  if (second.club_id !== 'liverpool' || second.points !== 37 || second.goal_diff !== 34) {
    throw new Error(`#2 verification failed! Got ${second.club_name} (${second.points} pts, GD ${second.goal_diff})`);
  }
  if (third.club_id !== 'hil' || third.points !== 27 || third.goal_diff !== 17) {
    throw new Error(`#3 verification failed! Got ${third.club_name} (${third.points} pts, GD ${third.goal_diff})`);
  }

  const r15Matches = db.prepare(`
    SELECT m.round, h.club_name as hclub, a.club_name as aclub, m.status
    FROM matches m
    JOIN participants h ON m.home_participant_id = h.id
    JOIN participants a ON m.away_participant_id = a.id
    WHERE m.league_id = ? AND m.round = 15
    ORDER BY m.id ASC
  `).all(leagueA.id);
  console.log('\n5. Round 15 Preview (Current Active Round):');
  for (const m of r15Matches) {
    console.log(`   ${m.round}-tur: ${m.hclub} vs ${m.aclub} [${m.status}]`);
  }

  // 6. Flush atomically to Neon Lakebase Postgres
  if (!DRY_RUN && getNeonStatus().enabled) {
    console.log('\n6. Syncing A Liga seed atomically to Neon Lakebase Postgres...');
    scheduleNeonSync('seed_a_liga_rounds_1_to_26');
    await flushNeonSync();
    await closeNeonPool();
    console.log('   Neon Lakebase Postgres sync COMPLETED!');
  } else {
    console.log('\n6. Skipped Neon sync (dry-run or DATABASE_URL unset).');
  }

  console.log('\n=== A LIGA SEED SUCCESSFUL ===\n');
}

runSeed().catch(async (err) => {
  console.error('\n[SEED FAILED]:', err);
  try { await closeNeonPool(); } catch (e) {}
  process.exit(1);
});
