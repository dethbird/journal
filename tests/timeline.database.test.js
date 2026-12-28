import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { PrismaClient } from '@prisma/client';
import { withCollectorLock, CollectorBusyError } from '../src/lib/collectorLock.js';
import { processSegment, importTimeline } from '../src/collector/timelineImporter.js';

// Set an explicit URL to opt in. Every table and fixture lives in a temporary
// schema; no production rows or objects are read/changed by this suite.
test('PostgreSQL migration, real uniqueness and shared collector locks', { skip: !process.env.TIMELINE_TEST_DATABASE_URL }, async t => {
  const connectionString = process.env.TIMELINE_TEST_DATABASE_URL;
  const url = new URL(connectionString);
  const schema = `timeline_test_${crypto.randomBytes(8).toString('hex')}`;
  url.searchParams.delete('schema');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  let db;
  t.after(async () => {
    await db?.$disconnect();
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET search_path TO "${schema}"`);
  const { stdout: ddl } = await promisify(execFile)(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', 'prisma/schema.prisma', '--script']);
  await client.query(ddl);
  url.searchParams.set('schema', schema);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const alice = await db.user.create({ data: {} });
  const bob = await db.user.create({ data: {} });
  const segment = { startTime: '2025-12-28T10:00:00Z', endTime: '2025-12-28T11:00:00Z', visit: { topCandidate: { placeId: 'fixture' } } };
  const event = await processSegment(segment, alice.id);
  const existing = await db.event.create({ data: { ...event, externalId: event.externalId.slice(alice.id.length + 1) } });
  const enrichment = await db.eventEnrichment.create({ data: { eventId: existing.id, source: 'google_timeline', enrichmentType: 'fixture', data: {} } });
  const account = await db.connectedAccount.create({ data: { userId: alice.id, provider: 'google', providerAccountId: 'fixture' } });
  const timelineSource = await db.googleDriveSource.create({ data: { connectedAccountId: account.id, sourceType: 'timeline' } });
  const financeSource = await db.googleDriveSource.create({ data: { connectedAccountId: account.id, sourceType: 'finance' } });
  await client.query('DROP TABLE "TimelineUpload"');
  const sql = await readFile(new URL('../scripts/timeline-r2-migration.sql', import.meta.url), 'utf8');
  await client.query(sql);
  await client.query(sql); // Safe to deploy/retry more than once.
  assert.equal((await db.event.findUnique({ where: { id: existing.id } })).externalId, event.externalId);
  assert.equal((await db.eventEnrichment.findUnique({ where: { id: enrichment.id } })).eventId, existing.id);
  assert.equal((await db.googleDriveSource.findUnique({ where: { id: timelineSource.id } })).enabled, false);
  assert.equal((await db.googleDriveSource.findUnique({ where: { id: financeSource.id } })).enabled, true);
  const fixture = { semanticSegments: [segment] };
  assert.equal((await importTimeline(fixture, alice.id, { db })).inserted, 0);
  assert.equal((await importTimeline(fixture, bob.id, { db })).inserted, 1);
  assert.equal(await db.event.count(), 2);
  await db.timelineUpload.create({ data: { userId: alice.id, objectKey: `timeline/${alice.id}/timeline.json` } });
  assert.equal(await db.timelineUpload.count(), 1);
  await withCollectorLock(alice.id, async check => {
    await check();
    await assert.rejects(withCollectorLock(alice.id, async () => {}, { connectionString }), CollectorBusyError);
    await withCollectorLock(bob.id, async checkOther => { await checkOther(); }, { connectionString });
  }, { connectionString });
  await assert.rejects(withCollectorLock(alice.id, async () => { throw new Error('interrupted'); }, { connectionString }));
  await withCollectorLock(alice.id, async check => { await check(); }, { connectionString });
});
