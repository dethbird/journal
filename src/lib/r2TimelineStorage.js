import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { createReadStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

export const timelineUploadLimit = () => {
  const value = Number(process.env.TIMELINE_UPLOAD_MAX_BYTES || 104857600);
  return Number.isSafeInteger(value) && value > 0 ? value : 104857600;
};
export const timelineKey = (userId) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(userId)) throw new Error('Invalid Timeline owner');
  return `timeline/${userId}/timeline.json`;
};
export const isTimelineStorageConfigured = () => ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME']
  .every(key => Boolean(process.env[key]?.trim()));

let client;
function getClient() {
  if (!isTimelineStorageConfigured()) throw new Error('Timeline storage is not configured');
  client ??= new S3Client({
    region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID.trim(), secretAccessKey: process.env.R2_SECRET_ACCESS_KEY.trim() },
    maxAttempts: 1,
  });
  return client;
}
const bucket = () => process.env.R2_BUCKET_NAME.trim();

export const timelineStorage = {
  configured: isTimelineStorageConfigured,
  async head(userId) {
    try {
      return await getClient().send(new HeadObjectCommand({ Bucket: bucket(), Key: timelineKey(userId) }), { abortSignal: AbortSignal.timeout(30000) });
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 404) return null;
      throw error;
    }
  },
  async put(userId, file, { generation, hash, size, previousEtag }) {
    return getClient().send(new PutObjectCommand({
      Bucket: bucket(), Key: timelineKey(userId), Body: createReadStream(file), ContentLength: size,
      ContentType: 'application/json', CacheControl: 'private, no-store',
      Metadata: { generation, sha256: hash },
      ...(previousEtag ? { IfMatch: previousEtag } : { IfNoneMatch: '*' }),
    }), { abortSignal: AbortSignal.timeout(120000) });
  },
  async download(userId, file, { generation, etag }) {
    const object = await getClient().send(new GetObjectCommand({
      Bucket: bucket(), Key: timelineKey(userId), IfMatch: etag,
    }), { abortSignal: AbortSignal.timeout(30000) });
    if (object.Metadata?.generation !== generation) {
      object.Body?.destroy();
      throw new Error('Timeline export changed; retry the import');
    }
    let size = 0;
    const limit = new Transform({ transform(chunk, encoding, callback) {
      size += chunk.length;
      callback(size > timelineUploadLimit() ? new Error('Stored Timeline exceeds the upload limit') : null, chunk);
    } });
    await pipeline(object.Body, limit, createWriteStream(file, { mode: 0o600 }), { signal: AbortSignal.timeout(120000) });
  },
};
