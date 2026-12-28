import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import pg from 'pg';
import { PrismaClient } from '@prisma/client';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { timelineKey } from '../src/lib/r2TimelineStorage.js';

// Explicit opt-in: uses a temporary database schema and real R2 credentials to
// create/delete only the generated fixture users' objects.
test('HTTP upload -> private R2 -> scoped child collector -> journal events', { skip: !process.env.TIMELINE_E2E_DATABASE_URL, timeout: 90000 }, async t => {
  const url = new URL(process.env.TIMELINE_E2E_DATABASE_URL);
  url.searchParams.delete('schema');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  const schema = `timeline_e2e_${crypto.randomBytes(8).toString('hex')}`;
  let db, server, cleanupStorage;
  const objectKeys = [];
  t.after(async () => {
    if (server && server.exitCode === null) {
      server.kill('SIGTERM');
      await new Promise(resolve => server.once('exit', resolve));
    }
    try {
      for (const Key of objectKeys) await cleanupStorage.send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key }));
    } finally {
      cleanupStorage?.destroy();
      await db?.$disconnect();
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.end();
    }
  });
  await client.query(`CREATE SCHEMA "${schema}"`);
  await client.query(`SET search_path TO "${schema}"`);
  const { stdout } = await promisify(execFile)(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', 'prisma/schema.prisma', '--script']);
  await client.query(stdout);
  url.searchParams.set('schema', schema);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const alice = await db.user.create({ data: {} });
  const bob = await db.user.create({ data: {} });
  objectKeys.push(timelineKey(alice.id), timelineKey(bob.id));
  cleanupStorage = new S3Client({ region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } });
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const secret = crypto.randomBytes(32).toString('hex');
  const env = { ...process.env, DATABASE_URL: url.toString(), PORT: String(port), HOST: '127.0.0.1', PUBLIC_URL: base, SESSION_SECRET: secret, REDIS_CACHE_ENABLED: 'false', NODE_ENV: 'test' };
  delete env.NODE_TEST_CONTEXT;
  server = spawn(process.execPath, ['src/web/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  server.stdout.on('data', chunk => { logs = (logs + chunk).slice(-20000); });
  server.stderr.on('data', chunk => { logs = (logs + chunk).slice(-20000); });
  for (let attempt = 0; ; attempt++) {
    if (server.exitCode !== null) throw new Error(`Isolated server failed to start (${server.exitCode}); inspect startup configuration.`);
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* wait for startup */ }
    if (attempt > 100) throw new Error('Isolated server startup timed out.');
    await delay(100);
  }
  const cookie = userId => {
    const payload = Buffer.from(userId).toString('base64url');
    const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    return `journal_auth=${payload}.${signature}`;
  };
  const upload = async (user, segments) => {
    const form = new FormData();
    form.append('file', new Blob([JSON.stringify({ semanticSegments: segments })], { type: 'application/json' }), 'Timeline.json');
    const response = await fetch(`${base}/api/timeline/upload`, { method: 'POST', headers: { Origin: base, Cookie: cookie(user.id) }, body: form });
    assert.equal(response.status, 202, await response.text());
  };
  const complete = async user => {
    for (let attempt = 0; attempt < 150; attempt++) {
      const response = await fetch(`${base}/api/timeline/upload`, { headers: { Cookie: cookie(user.id) } });
      assert.equal(response.status, 200);
      const state = await response.json();
      assert.notEqual(state.upload?.status, 'failed', state.upload?.error);
      if (state.upload?.status === 'completed') return state.upload;
      await delay(200);
    }
    throw new Error('Isolated Timeline worker did not finish.');
  };
  const segment = day => ({ startTime: `${day}T10:00:00Z`, endTime: `${day}T11:00:00Z`, visit: { topCandidate: { placeId: 'fixture' } } });
  const segments = [segment('2025-12-28'), segment('2025-01-01')];
  assert.equal((await fetch(`${base}/api/timeline/upload`)).status, 401);
  await upload(alice, segments);
  assert.equal((await complete(alice)).insertedCount, 2);
  assert.equal(await db.event.count({ where: { userId: bob.id } }), 0);
  await upload(alice, [...segments, segment('2024-01-01')]);
  const second = await complete(alice);
  assert.equal(second.insertedCount, 1); assert.equal(second.skippedCount, 2);
  await upload(bob, segments);
  assert.equal((await complete(bob)).insertedCount, 2);
  assert.equal(await db.event.count(), 5);
  assert.equal(await db.connectedAccount.count(), 0);
  const runs = await db.collectorRun.findMany();
  assert.equal(runs.length, 3);
  assert(runs.every(run => run.status === 'completed' && run.triggerType === 'upload'));
});
