import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { registerCollector } from '../registry.js';
import prisma from '../../lib/prismaClient.js';
import { timelineStorage } from '../../lib/r2TimelineStorage.js';
import { reconcileTimelineUpload } from '../../lib/timelineUploads.js';
import { readTimelineFile } from '../../lib/timelineValidation.js';
import { importTimeline } from '../timelineImporter.js';

// Caller holds the user's shared collector lock for the entire import.
export async function collectTimelineForUser(userId, { assertActive, runId, db = prisma, storage = timelineStorage }) {
  if (!storage.configured()) return { collected: 0 };
  const upload = await reconcileTimelineUpload(db, storage, userId);
  if (!upload?.generation || upload.pendingGeneration || upload.processedGeneration === upload.generation) return { collected: 0 };
  const generation = upload.generation;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'journal-timeline-import-'));
  try {
    await assertActive();
    await db.timelineUpload.update({ where: { userId }, data: { status: 'running', runId, error: null } });
    const file = path.join(directory, 'timeline.json');
    await storage.download(userId, file, { generation, etag: upload.etag });
    const { data } = await readTimelineFile(file, { includeData: true });
    const counts = await importTimeline(data, userId, { db, assertActive });
    await assertActive();
    const updated = await db.timelineUpload.updateMany({ where: { userId, generation }, data: {
      status: 'completed', processedGeneration: generation, lastImportedAt: new Date(), error: null,
      insertedCount: counts.inserted, skippedCount: counts.skipped,
      unsupportedCount: counts.unsupported, enrichmentFailures: counts.enrichmentFailures,
    } });
    if (!updated.count) throw new Error('Timeline generation changed');
    return { collected: counts.inserted, ...counts };
  } catch (error) {
    await db.timelineUpload.updateMany({ where: { userId, generation }, data: {
      status: 'failed', error: 'Timeline import stopped before completion. Retry the stored export.',
    } });
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

registerCollector({ source: 'google_timeline', collectForUser: collectTimelineForUser });
export default collectTimelineForUser;
