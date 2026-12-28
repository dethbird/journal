import 'dotenv/config';
import crypto from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { timelineStorage, timelineKey } from '../src/lib/r2TimelineStorage.js';

// Writes only a unique disposable smoke-test object, then deletes it. Never use
// a real User.id or an existing user's canonical key for connection checks.
const userId = `smoke-${crypto.randomUUID()}`;
const directory = await mkdtemp(path.join(os.tmpdir(), 'timeline-r2-smoke-'));
const cleanupClient = new S3Client({
  region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID.trim(), secretAccessKey: process.env.R2_SECRET_ACCESS_KEY.trim() }, maxAttempts: 1,
});
let attempted = false;
try {
  const file = path.join(directory, 'timeline.json');
  const first = JSON.stringify({ semanticSegments: [] });
  await writeFile(file, first);
  const hash = text => crypto.createHash('sha256').update(text).digest('hex');
  attempted = true;
  await timelineStorage.put(userId, file, { generation: 'first', hash: hash(first), size: Buffer.byteLength(first) });
  const head = await timelineStorage.head(userId);
  assert.equal(head.Metadata.generation, 'first');
  assert.equal(head.CacheControl, 'private, no-store');
  const second = JSON.stringify({ semanticSegments: [], smokeTest: 'replacement' });
  await writeFile(file, second);
  await timelineStorage.put(userId, file, { generation: 'second', hash: hash(second), size: Buffer.byteLength(second), previousEtag: head.ETag });
  const replaced = await timelineStorage.head(userId);
  assert.equal(replaced.Metadata.generation, 'second');
  const downloaded = path.join(directory, 'downloaded.json');
  await timelineStorage.download(userId, downloaded, { generation: 'second', etag: replaced.ETag });
  assert.equal(await readFile(downloaded, 'utf8'), second);
  await assert.rejects(timelineStorage.download(userId, downloaded, { generation: 'first', etag: replaced.ETag }));
  console.log('R2 write, metadata, conditional overwrite, authenticated read, and stale-generation protection: passed.');
} finally {
  try {
    if (attempted) {
      await cleanupClient.send(new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET_NAME.trim(), Key: timelineKey(userId) }), { abortSignal: AbortSignal.timeout(30000) });
      assert.equal(await timelineStorage.head(userId), null);
      console.log('Disposable smoke-test object removed.');
    }
  } finally {
    cleanupClient.destroy();
    await rm(directory, { recursive: true, force: true });
  }
}
