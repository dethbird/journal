import crypto from 'node:crypto';
import pg from 'pg';

export class CollectorBusyError extends Error {
  constructor() { super('Collection is busy. Please try again shortly.'); this.statusCode = 409; }
}

// A dedicated PostgreSQL session owns the lock. A crash releases it automatically;
// all web/CLI/scheduled processes use the same key, without a long transaction.
export async function withCollectorLock(userId, work, { connectionString = process.env.DATABASE_URL } = {}) {
  const url = new URL(connectionString);
  url.searchParams.delete('schema'); // Prisma-only connection option
  const client = new pg.Client({ connectionString: url.toString(), keepAlive: true, connectionTimeoutMillis: 10000, query_timeout: 10000 });
  let lost = false;
  client.on('error', () => { lost = true; });
  const key = crypto.createHash('sha256').update(`journal-collector:${userId}`).digest().readBigInt64BE().toString();
  await client.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1::bigint) AS locked', [key]);
    if (!rows[0].locked) throw new CollectorBusyError();
    const assertActive = async () => {
      if (lost) throw new Error('Collector lock connection was lost');
      await client.query('SELECT 1');
    };
    return await work(assertActive);
  } finally {
    // Closing the dedicated session releases the lock even if work throws.
    await client.end().catch(() => {});
  }
}
