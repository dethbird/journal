import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { registerTimelineRoutes } from '../src/web/timelineRoutes.js';
import { validateTimeline, readTimelineFile } from '../src/lib/timelineValidation.js';
import { timelineKey } from '../src/lib/r2TimelineStorage.js';
import { reconcileTimelineUpload } from '../src/lib/timelineUploads.js';
import { importTimeline, processSegment } from '../src/collector/timelineImporter.js';
import { CollectorBusyError } from '../src/lib/collectorLock.js';
import { collectTimelineForUser } from '../src/collector/sources/timeline.js';
import { registerCollector } from '../src/collector/registry.js';
import { runCollectorCycle } from '../src/collector/runner.js';

const segment = time => ({ startTime: `${time}T10:00:00Z`, endTime: `${time}T11:00:00Z`, visit: { topCandidate: { placeId: 'sample' } } });
const fixture = { semanticSegments: [segment('2025-12-28'), segment('2025-01-01')] };
const clone = value => value == null ? value : structuredClone(value);

function database() {
  const uploads = new Map();
  const events = new Map();
  let failBatch = false;
  const db = {
    uploads, events,
    failNextBatch: () => { failBatch = true; },
    timelineUpload: {
      async findUnique({ where }) { return clone(uploads.get(where.userId) || null); },
      async findMany() { return clone([...uploads.values()]); },
      async upsert({ where, create, update }) {
        const old = uploads.get(where.userId);
        const row = old ? { ...old, ...update } : { processedGeneration: null, insertedCount: 0, skippedCount: 0, unsupportedCount: 0, enrichmentFailures: 0, ...create };
        uploads.set(where.userId, row); return clone(row);
      },
      async update({ where, data }) {
        assert(uploads.has(where.userId));
        const row = { ...uploads.get(where.userId), ...data };
        uploads.set(where.userId, row); return clone(row);
      },
      async updateMany({ where, data }) {
        const row = uploads.get(where.userId);
        if (!row || (where.generation && row.generation !== where.generation)) return { count: 0 };
        await this.update({ where, data }); return { count: 1 };
      },
    },
    event: {
      async createMany({ data }) {
        if (failBatch) { failBatch = false; throw new Error('Database unavailable'); }
        let count = 0;
        for (const row of data) {
          const key = `${row.source}:${row.externalId}`;
          if (!events.has(key)) { events.set(key, clone({ ...row, id: `event-${events.size}` })); count++; }
        }
        return { count };
      },
      async findUnique({ where }) { const key = where.source_externalId; return clone(events.get(`${key.source}:${key.externalId}`)); },
    },
  };
  return db;
}
function storage() {
  const objects = new Map();
  let writes = 0;
  return {
    objects, configured: () => true, writes: () => writes,
    async head(userId) { return clone(objects.get(userId)?.metadata || null); },
    async put(userId, file, { generation, hash, size, previousEtag }) {
      const existing = objects.get(userId);
      assert.equal(previousEtag, existing?.metadata.ETag);
      const content = await readFile(file, 'utf8'); writes++;
      objects.set(userId, { content, metadata: { ETag: `etag-${writes}`, Metadata: { generation, sha256: hash }, LastModified: new Date(), ContentLength: size } });
    },
    async download(userId, file, { generation, etag }) {
      const object = objects.get(userId);
      assert.equal(object.metadata.Metadata.generation, generation);
      assert.equal(object.metadata.ETag, etag);
      await writeFile(file, object.content);
    },
  };
}
const form = (...files) => Buffer.from(files.map((content, index) => `--timeline-test\r\nContent-Disposition: form-data; name="file"; filename="${index ? 'another.json' : 'Timeline.json'}"\r\nContent-Type: application/json\r\n\r\n${content}\r\n`).join('') + '--timeline-test--\r\n');
const headers = user => ({ 'content-type': 'multipart/form-data; boundary=timeline-test', origin: 'https://journal.test', ...(user ? { 'x-test-user': user } : {}) });
async function appFixture(t, options = {}) {
  const db = database(); const r2 = storage(); const started = []; const locked = new Set();
  const app = Fastify();
  const lock = async (userId, work) => {
    if (locked.has(userId)) throw new CollectorBusyError();
    locked.add(userId);
    try { return await work(async () => {}); } finally { locked.delete(userId); }
  };
  await registerTimelineRoutes(app, {
    db, storage: r2, lock, recover: false, publicUrl: 'https://journal.test',
    getSessionUser: async request => request.headers['x-test-user'] ? { id: request.headers['x-test-user'] } : null,
    startWorker: async (userId, scope) => { started.push({ userId, ...scope }); }, ...options,
  });
  await app.ready(); t.after(() => app.close());
  const upload = (user = 'alice', content = JSON.stringify(fixture), extras = {}) => app.inject({ method: 'POST', url: '/api/timeline/upload', headers: headers(user), payload: form(content), ...extras });
  return { app, db, r2, started, locked, upload };
}

test('authenticated upload overwrites one canonical object and dispatches only its owner', async t => {
  const { upload, r2, db, started } = await appFixture(t);
  assert.equal((await upload()).statusCode, 202);
  const first = db.uploads.get('alice').generation;
  assert.equal((await upload()).statusCode, 202);
  assert.equal(r2.objects.size, 1);
  assert.notEqual(db.uploads.get('alice').generation, first);
  assert.equal(db.uploads.get('alice').objectKey, 'timeline/alice/timeline.json');
  assert.equal(started.length, 2);
  assert.deepEqual(started[0], { userId: 'alice', source: 'google_timeline', triggerType: 'upload' });
  assert.equal((await upload('bob')).statusCode, 202);
  assert.equal(r2.objects.size, 2);
});

test('invalid requests leave stored export and dispatch count unchanged', async t => {
  const { app, upload, r2, started } = await appFixture(t);
  await upload(); const prior = clone(r2.objects.get('alice'));
  for (const [content, expected] of [['{', 422], ['{}', 422], ['[]', 422], [JSON.stringify({ semanticSegments: [{ startTime: 'bad' }] }), 422]]) {
    assert.equal((await upload('alice', content)).statusCode, expected);
  }
  assert.equal((await upload(null)).statusCode, 401);
  assert.equal((await upload('alice', '{}', { headers: { ...headers('alice'), origin: 'https://other.test' } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/timeline/upload', headers: headers('alice'), payload: form() })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/timeline/upload', headers: headers('alice'), payload: form('{}', '{}') })).statusCode, 400);
  assert.deepEqual(r2.objects.get('alice'), prior);
  assert.equal(started.length, 1);
});

test('actual bytes enforce upload limit before storage or dispatch', async t => {
  const original = process.env.TIMELINE_UPLOAD_MAX_BYTES;
  process.env.TIMELINE_UPLOAD_MAX_BYTES = '64';
  t.after(() => { if (original === undefined) delete process.env.TIMELINE_UPLOAD_MAX_BYTES; else process.env.TIMELINE_UPLOAD_MAX_BYTES = original; });
  const { upload, r2, started } = await appFixture(t);
  assert.equal((await upload('alice', 'x'.repeat(1000))).statusCode, 413);
  assert.equal(r2.writes(), 0); assert.equal(started.length, 0);
});

test('busy user receives conflict while another user can upload', async t => {
  const { upload, locked, r2 } = await appFixture(t);
  locked.add('alice');
  assert.equal((await upload()).statusCode, 409);
  assert.equal((await upload('bob')).statusCode, 202);
  assert.equal(r2.objects.has('alice'), false);
});

test('status and retry enforce ownership and hide bucket/key/hash', async t => {
  const { upload, app, db, started } = await appFixture(t);
  await upload();
  const status = await app.inject({ url: '/api/timeline/upload', headers: { 'x-test-user': 'bob' } });
  assert.equal(status.json().upload, null);
  const retry = await app.inject({ method: 'POST', url: '/api/timeline/import', headers: { ...headers('bob'), 'content-type': undefined } });
  assert.equal(retry.statusCode, 404);
  const mine = (await app.inject({ url: '/api/timeline/upload', headers: { 'x-test-user': 'alice' } })).json().upload;
  assert(!('objectKey' in mine)); assert(!('hash' in mine)); assert(!('etag' in mine));
  assert.equal(db.uploads.size, 1); assert.equal(started.length, 1);
});

test('spawn failure preserves durable pending upload with actionable status', async t => {
  const { upload, db, r2, app } = await appFixture(t, { startWorker: async () => { throw new Error('spawn failed'); } });
  assert.equal((await upload()).statusCode, 202);
  assert.equal(r2.objects.size, 1);
  assert.equal(db.uploads.get('alice').status, 'pending');
  const state = await app.inject({ url: '/api/timeline/upload', headers: { 'x-test-user': 'alice' } });
  assert.match(state.json().upload.error, /Retry import/);
});

test('missing storage configuration does not disable status or writing', async t => {
  const { app, upload } = await appFixture(t, { storage: { configured: () => false } });
  assert.equal((await app.inject({ url: '/api/timeline/upload', headers: { 'x-test-user': 'alice' } })).json().available, false);
  assert.equal((await upload()).statusCode, 503);
});

test('empty exports are valid, unsupported exports and invalid shapes are rejected', () => {
  assert.deepEqual(validateTimeline({ semanticSegments: [] }), { segments: 0, supported: 0 });
  assert.throws(() => validateTimeline({ semanticSegments: [{ ...segment('2025-01-01'), visit: [] }] }));
  assert.throws(() => validateTimeline({ semanticSegments: [{ ...segment('2025-01-01'), visit: undefined, unknown: {} }] }));
  assert.throws(() => timelineKey('../alice'));
});

test('worker validation rejects malformed files without exposing input contents', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'timeline-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'timeline.json');
  await writeFile(file, '{"sensitive_location": "broken');
  await assert.rejects(readTimelineFile(file), error => !error.message.includes('sensitive_location'));
  await writeFile(file, JSON.stringify(fixture));
  assert.equal((await readTimelineFile(file)).supported, 2);
});

test('complete scans preserve older backfills, equal timestamps, duplicate retries and separate users', async () => {
  const db = database();
  assert.equal((await importTimeline(fixture, 'alice', { db })).inserted, 2);
  assert.equal((await importTimeline(fixture, 'alice', { db })).skipped, 2);
  assert.equal((await importTimeline(fixture, 'bob', { db })).inserted, 2);
  const extra = { ...segment('2025-01-01'), visit: { topCandidate: { placeId: 'another' } } };
  assert.equal((await importTimeline({ semanticSegments: [...fixture.semanticSegments, extra, segment('2024-01-01')] }, 'alice', { db })).inserted, 2);
  assert.equal(db.events.size, 6);
  const item = await processSegment(fixture.semanticSegments[0], 'alice');
  assert.match(item.externalId, /^alice:sha256:[a-f0-9]{64}$/);
});

test('generation recovery chooses committed R2 metadata after a database interruption', async t => {
  const { upload, db, r2 } = await appFixture(t);
  await upload();
  const original = db.uploads.get('alice');
  original.pendingGeneration = 'next-generation'; original.pendingHash = 'next-hash'; original.pendingByteSize = 12; original.status = 'uploading';
  r2.objects.get('alice').metadata.Metadata.generation = 'next-generation';
  const recovered = await reconcileTimelineUpload(db, r2, 'alice');
  assert.equal(recovered.generation, 'next-generation'); assert.equal(recovered.pendingGeneration, null); assert.equal(recovered.status, 'pending');
});

test('an uncommitted replacement does not become the imported generation', async t => {
  const { upload, db, r2 } = await appFixture(t);
  await upload();
  const original = db.uploads.get('alice');
  const generation = original.generation;
  original.processedGeneration = generation; original.pendingGeneration = 'never-written'; original.status = 'uploading';
  const recovered = await reconcileTimelineUpload(db, r2, 'alice');
  assert.equal(recovered.generation, generation); assert.equal(recovered.status, 'uploading');
  assert.equal(recovered.pendingGeneration, 'never-written');
});

test('batch failure leaves generation retryable and completion uses actual insert counts', async t => {
  const { upload, db, r2 } = await appFixture(t);
  await upload(); db.failNextBatch();
  const context = { db, storage: r2, assertActive: async () => {}, runId: 'test-run' };
  await assert.rejects(collectTimelineForUser('alice', context));
  assert.equal(db.uploads.get('alice').status, 'failed');
  const result = await collectTimelineForUser('alice', context);
  assert.equal(result.collected, 2);
  assert.equal(db.uploads.get('alice').status, 'completed');
  assert.equal(db.uploads.get('alice').processedGeneration, db.uploads.get('alice').generation);
  assert.equal((await collectTimelineForUser('alice', context)).collected, 0);
});

test('cancellation prevents a generation from being marked completed', async t => {
  const { upload, db, r2 } = await appFixture(t); await upload();
  await assert.rejects(collectTimelineForUser('alice', { db, storage: r2, runId: 'cancel-test', assertActive: async () => { throw new Error('cancelled'); } }));
  assert.equal(db.uploads.get('alice').processedGeneration, null);
  assert.equal(db.uploads.get('alice').status, 'failed');
});

test('selected source runs only the named user collector and requires a user', async () => {
  const calls = [];
  registerCollector({ source: 'scope-check', collectForUser: async userId => { calls.push(userId); return { collected: 3 }; } });
  registerCollector({ source: 'must-not-run', collectForUser: async () => { throw new Error('Unexpected collector'); } });
  assert.deepEqual(await runCollectorCycle({ userId: 'alice', source: 'scope-check' }), [{ source: 'scope-check', collected: 3 }]);
  assert.deepEqual(calls, ['alice']);
  await assert.rejects(runCollectorCycle(), /explicit user ID/);
});


test('an ambiguous storage failure retries the same generation and blocks different bytes', async t => {
  const { upload, db, r2, started } = await appFixture(t);
  const put = r2.put.bind(r2);
  r2.put = async () => { throw new Error('connection interrupted'); };
  assert.equal((await upload()).statusCode, 502);
  const pending = db.uploads.get('alice').pendingGeneration;
  assert(pending); assert.equal(started.length, 0);
  r2.put = put;
  assert.equal((await upload('alice', JSON.stringify({ semanticSegments: [] }))).statusCode, 409);
  assert.equal((await upload()).statusCode, 202);
  assert.equal(db.uploads.get('alice').generation, pending);
  assert.equal(db.uploads.get('alice').pendingGeneration, null);
  assert.equal(started.length, 1);
});
