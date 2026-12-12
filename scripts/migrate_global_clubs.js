/**
 * One-time Live Migration:
 * 1. Atomically updates live Neon Lakebase Postgres directly inside a transaction:
 *    - A Liga withdrawn Real Madrid row -> player_name='Chetlatilgan', club_name='Chetlatilgan',
 *      club_id=NULL, club_badge_color='#6b7280', status='withdrawn' (keeping all 14 matches & 6 pts).
 *    - Removes erroneous duplicate Barcelona participant from B Liga (preserving B Liga Real Madrid).
 *    - Creates global UNIQUE(club_id) partial index on active participants.
 * 2. Hydrates local SQLite from Neon via initNeonSync(db) and verifies every assertion
 *    (14 teams in A Liga, #13 Chetlatilgan 6 pts, Real Madrid in B Liga, 52 global clubs).
 */
require('dotenv').config();

const { Pool } = require('pg');
const db = require('../server/db');
const { resolveLeague, getClubsAvailability } = require('../server/services/leagueHelper');
const { calculateStandings } = require('../server/services/fixtureGenerator');
const { initNeonSync, closeNeonPool } = require('../server/services/neonSync');

async function migrate() {
  console.log('\n=== GLOBAL CLUBS + CHETLATILGAN MIGRATION ===');

  const rawUrl = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || '').trim();
  if (!rawUrl) {
    throw new Error('DATABASE_URL is not configured.');
  }
  const pgUrl = rawUrl.replace(/sslmode=require\b/i, 'sslmode=verify-full');
  const pool = new Pool({ connectionString: pgUrl, ssl: { rejectUnauthorized: true } });

  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const leagueARow = (await client.query("SELECT id FROM leagues WHERE UPPER(COALESCE(code, 'A')) = 'A' AND status != 'completed' ORDER BY id DESC LIMIT 1")).rows[0];
      const leagueBRow = (await client.query("SELECT id FROM leagues WHERE UPPER(COALESCE(code, '')) = 'B' AND status != 'completed' ORDER BY id DESC LIMIT 1")).rows[0];
      if (!leagueARow || !leagueBRow) {
        throw new Error('Could not locate active A or B Liga in Neon!');
      }

      // 1. Update A Liga withdrawn Real Madrid -> Chetlatilgan (club_id = NULL)
      const rmaUpd = await client.query(`
        UPDATE participants
        SET player_name = 'Chetlatilgan',
            club_name = 'Chetlatilgan',
            club_id = NULL,
            club_badge_color = '#6b7280',
            username = NULL,
            status = 'withdrawn'
        WHERE league_id = $1
          AND (status = 'withdrawn' OR telegram_id = 'withdrawn_rma' OR LOWER(COALESCE(club_id, '')) = 'real_madrid')
        RETURNING id, player_name, club_id, status
      `, [leagueARow.id]);
      console.log('1. Neon A Liga withdrawn updated:', JSON.stringify(rmaUpd.rows));

      // 2. Remove erroneous Barcelona participant from B Liga (Barcelona is active in A Liga)
      const barcaRows = (await client.query(`
        SELECT id, player_name, username, telegram_id
        FROM participants
        WHERE league_id = $1 AND LOWER(COALESCE(club_id, '')) = 'barcelona'
      `, [leagueBRow.id])).rows;

      for (const row of barcaRows) {
        await client.query('DELETE FROM predictions WHERE match_id IN (SELECT id FROM matches WHERE home_participant_id = $1 OR away_participant_id = $1)', [row.id]);
        await client.query('DELETE FROM postpone_requests WHERE participant_id = $1', [row.id]);
        await client.query('DELETE FROM matches WHERE home_participant_id = $1 OR away_participant_id = $1', [row.id]);
        await client.query('DELETE FROM participants WHERE id = $1', [row.id]);
        console.log(`2. Neon B Liga erroneous Barcelona removed: #${row.id} (${row.player_name}, tg=${row.telegram_id})`);
      }

      // 3. Enforce global UNIQUE(club_id) on active participants in Neon Postgres
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_global_active_club
        ON participants(club_id)
        WHERE status = 'active' AND club_id IS NOT NULL AND club_id != '';
      `);
      console.log('3. Neon Postgres global index idx_unique_global_active_club verified!');

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  // 4. Hydrate local SQLite from clean Neon and verify every single assertion
  console.log('4. Hydrating local SQLite from clean Neon...');
  await initNeonSync(db);

  const leagueA = resolveLeague('A');
  const leagueB = resolveLeague('B');

  const partsA = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn')").all(leagueA.id);
  const matchesA = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(leagueA.id);
  const standingsA = calculateStandings(partsA, matchesA);
  const chetRow = standingsA.find(s => s.status === 'withdrawn');

  console.log(`5. A Liga verified: ${standingsA.length} teams | #1 ${standingsA[0].club_name} (${standingsA[0].points}, +${standingsA[0].goal_diff}) | #2 ${standingsA[1].club_name} (${standingsA[1].points}, +${standingsA[1].goal_diff}) | #${chetRow.rank} ${chetRow.club_name} (club_id=${chetRow.club_id}, pts=${chetRow.points}, played=${chetRow.played})`);

  if (standingsA.length !== 14) throw new Error(`Expected 14 teams in A Liga, got ${standingsA.length}`);
  if (!chetRow || chetRow.club_id !== null || chetRow.club_name !== 'Chetlatilgan' || chetRow.points !== 6 || chetRow.played !== 14) {
    throw new Error('A Liga Chetlatilgan verification failed!');
  }

  const partsB = db.prepare("SELECT id, player_name, username, club_id, status FROM participants WHERE league_id = ? AND status != 'removed'").all(leagueB.id);
  console.log('6. B Liga verified:', JSON.stringify(partsB));
  if (partsB.some(p => p.club_id === 'barcelona')) throw new Error('Barcelona must NOT be in B Liga!');
  if (!partsB.some(p => p.club_id === 'real_madrid')) throw new Error('Real Madrid must stay in B Liga!');

  const clubs = getClubsAvailability();
  const barcaClub = clubs.find(c => c.id === 'barcelona');
  const rmaClub = clubs.find(c => c.id === 'real_madrid');
  console.log(`7. Global clubs (${clubs.length} total): barcelona=${barcaClub.taken_badge_text} (${barcaClub.taken_by_name}), real_madrid=${rmaClub.taken_badge_text} (${rmaClub.taken_by_name})`);

  if (clubs.length !== 52) throw new Error(`Expected 52 clubs, got ${clubs.length}`);
  if (barcaClub.taken_in_league !== 'A') throw new Error('Barcelona must be taken in A Liga!');
  if (rmaClub.taken_in_league !== 'B') throw new Error('Real Madrid must be taken in B Liga!');

  await closeNeonPool();
  console.log('\n=== MIGRATION COMPLETED & VERIFIED 100% ===\n');
}

migrate().catch(async (err) => {
  console.error('[MIGRATION FAILED]:', err);
  try { await closeNeonPool(); } catch (e) {}
  process.exit(1);
});
