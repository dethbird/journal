import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

// Follow the project's explicit SQL migration workflow; no Prisma reset/db push.
const url = new URL(process.env.DATABASE_URL);
const schema = url.searchParams.get('schema') || 'public';
url.searchParams.delete('schema');
const client = new pg.Client({ connectionString: url.toString() });
try {
  await client.connect();
  await client.query('SELECT set_config(\'search_path\', $1, false)', [schema]);
  const result = await client.query(`SELECT COUNT(*)::int AS count FROM "Event" WHERE source = 'google_timeline' AND "userId" IS NULL`);
  console.log(`Timeline events without an owner: ${result.rows[0].count} (left untouched; audit ownership before reimporting their history).`);
  await client.query(await readFile(new URL('./timeline-r2-migration.sql', import.meta.url), 'utf8'));
  console.log('Timeline R2 schema and user-scoped event IDs migrated successfully.');
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('Timeline R2 migration failed:', error.code || error.name, error.message);
  process.exitCode = 1;
} finally { await client.end(); }
