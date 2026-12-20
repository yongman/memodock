import { readFile } from 'node:fs/promises';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

const databaseUrl = process.env.DATABASE_URL ?? 'postgres://memodock:memodock@localhost:5432/memodock';
const pool = new pg.Pool({ connectionString: databaseUrl });
const migrationsDir = path.resolve('db/migrations');

try {
  const client = await pool.connect();
  try {
    // Serialize concurrent deployment/manual migration runners on this database.
    await client.query('SELECT pg_advisory_lock(741274)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied = new Set((await client.query('SELECT filename FROM schema_migrations')).rows.map((row) => row.filename));
    const files = (await readdir(migrationsDir)).filter((file) => file.endsWith('.sql')).sort();
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await readFile(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`Applied ${file}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    console.log('Database migrations are up to date.');
  } finally {
    await client.query('SELECT pg_advisory_unlock(741274)');
    client.release();
  }
} finally {
  await pool.end();
}
