import multipart from '@fastify/multipart';
import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { timelineStorage, timelineUploadLimit } from '../lib/r2TimelineStorage.js';
import { withCollectorLock, CollectorBusyError } from '../lib/collectorLock.js';
import { readTimelineFile } from '../lib/timelineValidation.js';
import { reconcileTimelineUpload, serializeTimelineUpload, storeTimelineUpload } from '../lib/timelineUploads.js';
import { startCollectorWorker } from '../collector/startWorker.js';

export function assertSameOrigin(request, publicUrl = process.env.PUBLIC_URL) {
  const source = request.headers.origin || request.headers.referer;
  let valid = false;
  try {
    valid = Boolean(source) && new URL(source).origin === new URL(publicUrl || `${request.protocol}://${request.headers.host}`).origin;
  } catch { /* An invalid/missing origin cannot authorize a mutation. */ }
  if (!valid || request.headers['sec-fetch-site'] === 'cross-site') {
    const error = new Error('Please upload from the Journal screen on this site.');
    error.statusCode = 403;
    throw error;
  }
}

export async function registerTimelineRoutes(app, {
  db, getSessionUser, storage = timelineStorage, lock = withCollectorLock,
  startWorker = startCollectorWorker, validateFile = readTimelineFile, recover = true, publicUrl,
}) {
  await app.register(multipart, { limits: { fileSize: timelineUploadLimit(), files: 1, fields: 0, parts: 1 }, throwFileSizeLimit: true });
  let validating = false;
  const authenticate = async (request, reply) => {
    const user = await getSessionUser(request);
    if (!user) return reply.code(401).send({ error: 'Not authenticated' });
    request.timelineUser = user;
    if (request.method !== 'GET') assertSameOrigin(request, publicUrl);
  };
  const requireStorage = () => {
    if (!storage.configured()) {
      const error = new Error('Timeline storage is not configured.');
      error.statusCode = 503;
      throw error;
    }
  };
  const dispatch = async userId => {
    try { await startWorker(userId, { source: 'google_timeline', triggerType: 'upload' }); }
    catch {
      await db.timelineUpload.update({ where: { userId }, data: { status: 'pending', error: 'Uploaded; import could not start. Retry import or wait for automatic recovery.' } });
    }
  };
  const handleError = (error, reply) => {
    const tooLarge = error.code === 'FST_REQ_FILE_TOO_LARGE';
    const invalidParts = ['FST_FILES_LIMIT', 'FST_FIELDS_LIMIT', 'FST_PARTS_LIMIT', 'FST_INVALID_MULTIPART_CONTENT_TYPE'].includes(error.code);
    const status = tooLarge ? 413 : invalidParts ? 400 : error.statusCode || 502;
    return reply.code(status).send({ error: tooLarge ? 'Timeline file exceeds the upload size limit.'
      : invalidParts ? 'Choose exactly one Timeline JSON file.'
        : error.statusCode ? error.message : 'Timeline storage could not be reached. Please try again.' });
  };

  app.get('/api/timeline/upload', { onRequest: authenticate }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const userId = request.timelineUser.id;
    let upload = await db.timelineUpload.findUnique({ where: { userId } });
    if (storage.configured() && ['uploading', 'running'].includes(upload?.status)) {
      try { upload = await lock(userId, () => reconcileTimelineUpload(db, storage, userId)); }
      catch (error) { if (!(error instanceof CollectorBusyError)) return handleError(error, reply); }
    }
    return { available: storage.configured(), maxBytes: timelineUploadLimit(), upload: serializeTimelineUpload(upload) };
  });

  app.post('/api/timeline/upload', { onRequest: authenticate }, async (request, reply) => {
    let directory;
    try {
      requireStorage();
      const upload = await lock(request.timelineUser.id, async assertActive => {
        if (validating) {
          const error = new Error('Another export is being validated. Please try again shortly.');
          error.statusCode = 429;
          throw error;
        }
        validating = true;
        let file, size = 0;
        const hash = crypto.createHash('sha256');
        try {
          directory = await mkdtemp(path.join(os.tmpdir(), 'journal-timeline-upload-'));
          for await (const part of request.parts()) {
            if (part.type !== 'file' || part.fieldname !== 'file' || file) {
              part.file?.resume();
              const error = new Error('Choose exactly one Timeline JSON file.');
              error.statusCode = 400;
              throw error;
            }
            file = path.join(directory, 'timeline.json');
            const measure = new Transform({ transform(chunk, encoding, callback) {
              size += chunk.length;
              if (size > timelineUploadLimit()) {
                const error = new Error('Timeline file exceeds the upload size limit.');
                error.statusCode = 413;
                callback(error);
              } else { hash.update(chunk); callback(null, chunk); }
            } });
            await pipeline(part.file, measure, createWriteStream(file, { mode: 0o600 }), { signal: AbortSignal.timeout(180000) });
            if (part.file.truncated) {
              const error = new Error('Timeline file exceeds the upload size limit.');
              error.statusCode = 413;
              throw error;
            }
          }
          if (!file) {
            const error = new Error('Choose a Timeline JSON file.');
            error.statusCode = 400;
            throw error;
          }
          await validateFile(file);
        } finally { validating = false; }
        await assertActive();
        const stored = await storeTimelineUpload(db, storage, request.timelineUser.id, file, { size, hash: hash.digest('hex') }, assertActive);
        await dispatch(request.timelineUser.id);
        return stored;
      });
      return reply.code(202).send({ upload: serializeTimelineUpload(upload) });
    } catch (error) { return handleError(error, reply); }
    finally { if (directory) await rm(directory, { recursive: true, force: true }); }
  });

  app.post('/api/timeline/import', { onRequest: authenticate }, async (request, reply) => {
    try {
      requireStorage();
      const upload = await lock(request.timelineUser.id, async () => {
        let current = await reconcileTimelineUpload(db, storage, request.timelineUser.id);
        if (current?.pendingGeneration) {
          const error = new Error('Confirm the upload by selecting the same file and uploading it again first.'); error.statusCode = 409; throw error;
        }
        if (!current?.generation) {
          const error = new Error('Upload a Timeline export first.'); error.statusCode = 404; throw error;
        }
        current = await db.timelineUpload.update({ where: { userId: request.timelineUser.id }, data: { status: 'pending', processedGeneration: null, error: null } });
        await dispatch(request.timelineUser.id);
        return current;
      });
      return reply.code(202).send({ upload: serializeTimelineUpload(upload) });
    } catch (error) {
      if (error instanceof CollectorBusyError) {
        const current = await db.timelineUpload.findUnique({ where: { userId: request.timelineUser.id } });
        if (current?.status === 'running' || current?.status === 'pending') return reply.code(202).send({ upload: serializeTimelineUpload(current) });
      }
      return handleError(error, reply);
    }
  });

  // Recover durable uploads after a web/worker restart or a failed process spawn.
  // The lock skips active workers; failed imports require an explicit retry.
  let recovering = false;
  const recoverPending = async () => {
    if (recovering || !storage.configured()) return;
    recovering = true;
    try {
      const candidates = await db.timelineUpload.findMany({ where: { status: { in: ['pending', 'uploading', 'running'] } }, take: 20 });
      for (const candidate of candidates) {
        try {
          await lock(candidate.userId, async () => {
            const current = await reconcileTimelineUpload(db, storage, candidate.userId);
            if (current?.generation && current.status === 'pending') await dispatch(candidate.userId);
          });
        } catch (error) { if (!(error instanceof CollectorBusyError)) app.log.warn('Timeline recovery will retry later'); }
      }
    } catch { app.log.warn('Timeline recovery unavailable; check the database migration'); }
    finally { recovering = false; }
  };
  if (recover) {
    const timer = setInterval(recoverPending, 60000);
    timer.unref();
    app.addHook('onReady', recoverPending);
    app.addHook('onClose', async () => clearInterval(timer));
  }
}
