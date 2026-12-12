/**
 * One-time Official Rules Seed Script:
 * Writes DEFAULT_LEAGUE_RULES into Neon Postgres (system_settings.rules_text + all active leagues.rules)
 * and syncs local SQLite cache atomically without touching participants, matches, or media_archive_chat_id.
 */
require('dotenv').config();
const { Pool } = require('pg');
const db = require('../server/db');

async function main() {
  const officialRules = db.DEFAULT_LEAGUE_RULES;
  const rawUrl = (process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || '').trim();
  if (!rawUrl) {
    throw new Error('DATABASE_URL not configured.');
  }
  const pgUrl = rawUrl.replace(/sslmode=require\b/i, 'sslmode=verify-full');
  const pool = new Pool({ connectionString: pgUrl, ssl: { rejectUnauthorized: true } });

  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO system_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        ['rules_text', officialRules]
      );
      const upd = await client.query(
        "UPDATE leagues SET rules = $1, updated_at = NOW()::text WHERE status != 'completed' RETURNING id, code",
        [officialRules]
      );
      await client.query('COMMIT');
      console.log('NEON RULES SEEDED! Leagues updated:', JSON.stringify(upd.rows));
      console.log('Rules length:', officialRules.length, 'chars');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  db.setRulesText(officialRules);
  console.log('LOCAL SQLITE SYNCED:', db.getRulesText().split('\n')[0]);
}

main().catch((err) => {
  console.error('[SEED RULES FAILED]:', err);
  process.exit(1);
});
