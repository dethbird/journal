import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';

export async function startCollectorWorker(userId, { source = '', triggerType = 'manual' } = {}) {
  const logPath = process.env.COLLECTOR_LOG_PATH || fileURLToPath(new URL('../../logs/collector.log', import.meta.url));
  await mkdir(path.dirname(logPath), { recursive: true });
  const log = await open(logPath, 'a', 0o600);
  try {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./run.js', import.meta.url))], {
      detached: true, stdio: ['ignore', log.fd, log.fd],
      env: { ...process.env, USER_ID: userId, COLLECTOR_SOURCE: source, COLLECTOR_TRIGGER: triggerType },
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    return { status: 'pending' };
  } finally { await log.close(); }
}
