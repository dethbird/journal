import crypto from 'node:crypto';
import { timelineKey } from './r2TimelineStorage.js';

export function serializeTimelineUpload(upload) {
  if (!upload) return null;
  return {
    uploadedAt: upload.uploadedAt, byteSize: upload.byteSize, status: upload.status,
    generation: upload.generation, processedGeneration: upload.processedGeneration,
    lastImportedAt: upload.lastImportedAt, runId: upload.runId,
    insertedCount: upload.insertedCount, skippedCount: upload.skippedCount,
    unsupportedCount: upload.unsupportedCount, enrichmentFailures: upload.enrichmentFailures, error: upload.error,
  };
}

// Call only while holding the user's collector lock. A pending generation is
// written before PUT so a crash between R2 and PostgreSQL is recoverable.
export async function reconcileTimelineUpload(db, storage, userId) {
  let upload = await db.timelineUpload.findUnique({ where: { userId } });
  if (!upload) return null;
  if (upload.pendingGeneration) {
    const object = await storage.head(userId);
    const committed = object?.Metadata?.generation === upload.pendingGeneration;
    if (!committed) {
      // A negative HEAD cannot prove an in-flight/timed-out PUT will never
      // commit. Retain the write ID and retry that same generation/file.
      return db.timelineUpload.update({ where: { userId }, data: {
        status: 'uploading', error: 'Upload could not be confirmed. Select the same file and upload it again to retry safely.',
      } });
    }
    upload = await db.timelineUpload.update({ where: { userId }, data: {
        generation: upload.pendingGeneration, hash: upload.pendingHash, byteSize: upload.pendingByteSize,
        etag: object.ETag, uploadedAt: object.LastModified ?? new Date(), status: 'pending',
        insertedCount: 0, skippedCount: 0, unsupportedCount: 0, enrichmentFailures: 0, error: null,
      pendingGeneration: null, pendingHash: null, pendingByteSize: null,
    } });
  }
  if (upload.status === 'running') {
    upload = await db.timelineUpload.update({ where: { userId }, data: {
      status: 'pending', error: 'The previous import was interrupted. It can be retried.',
    } });
  }
  return upload;
}

export async function storeTimelineUpload(db, storage, userId, file, { hash, size }, assertActive) {
  const current = await reconcileTimelineUpload(db, storage, userId);
  if (current?.pendingGeneration && current.pendingHash !== hash) {
    const error = new Error('The previous upload is unconfirmed. Upload that same file again before replacing it with a different export.');
    error.statusCode = 409;
    throw error;
  }
  const previous = await storage.head(userId);
  const generation = current?.pendingGeneration || crypto.randomUUID();
  await assertActive();
  await db.timelineUpload.upsert({ where: { userId },
    create: { userId, objectKey: timelineKey(userId), pendingGeneration: generation, pendingHash: hash, pendingByteSize: size, status: 'uploading' },
    update: { pendingGeneration: generation, pendingHash: hash, pendingByteSize: size, status: 'uploading', error: null },
  });
  try {
    await storage.put(userId, file, { generation, hash, size, previousEtag: previous?.ETag });
    await assertActive();
    return await reconcileTimelineUpload(db, storage, userId);
  } catch (cause) {
    const status = cause.$metadata?.httpStatusCode;
    if (status >= 400 && status < 500 && status !== 408) {
      // An explicit rejected write has a known outcome; allow another export.
      await db.timelineUpload.update({ where: { userId }, data: {
        pendingGeneration: null, pendingHash: null, pendingByteSize: null,
        status: current?.generation ? (current.processedGeneration === current.generation ? 'completed' : 'pending') : 'failed',
        error: 'Storage rejected the upload. Check the R2 bucket permissions and try again.',
      } });
    }
    // A timed-out PUT may have committed. Recovery checks object metadata before
    // choosing the next generation, rather than importing old bytes as a new file.
    const error = new Error('Could not confirm the upload. Check its status, or select the same file and upload it again.');
    error.statusCode = 502;
    throw error;
  }
}
