import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import prisma from '../lib/prismaClient.js';
import { disconnectRedis } from '../lib/redisClient.js';
import { withCollectorLock, CollectorBusyError } from '../lib/collectorLock.js';
import './sources/github.js';
import './sources/emailBookmarks.js';
import './sources/spotify.js';
import './sources/steam.js';
import './sources/timeline.js';
import './sources/trello.js';
import './sources/finance.js';
import { runCollectorCycle } from './runner.js';
import { listCollectors } from './registry.js';

const entryFile = fileURLToPath(import.meta.url);

export async function handleRun() {
  let cancelled = false;
  const cancel = () => { cancelled = true; };
  process.on('SIGTERM', cancel);
  process.on('SIGINT', cancel);
  try {
    const selectedSource = process.env.COLLECTOR_SOURCE || null;
    if (selectedSource && !listCollectors().some(item => item.source === selectedSource)) throw new Error('Unknown collector source');
    const users = await prisma.user.findMany({
      where: process.env.USER_ID ? { id: process.env.USER_ID } : { OR: [
        { connectedAccounts: { some: { status: 'active' } } },
        { timelineUpload: { isNot: null } },
        { trelloSettings: { is: { enabled: true } } },
      ] }, select: { id: true },
    });
    for (const user of users) {
      const runUser = () => withCollectorLock(user.id, async checkLock => {
        // A held lock proves any earlier run is no longer collecting this user.
        await prisma.collectorRun.updateMany({ where: { userId: user.id, status: 'running' }, data: {
          status: 'failed', finishedAt: new Date(), pid: null, error: 'Previous collection was interrupted.',
        } });
        const run = await prisma.collectorRun.create({ data: {
          userId: user.id, status: 'running', triggerType: process.env.COLLECTOR_TRIGGER || 'scheduled',
          pid: process.pid,
        } });
        const assertActive = async () => {
          await checkLock();
          if (cancelled) throw new Error('Collection cancelled');
          const current = await prisma.collectorRun.findUnique({ where: { id: run.id }, select: { status: true } });
          if (current?.status !== 'running') throw new Error('Collection cancelled');
        };
        try {
          const summary = await runCollectorCycle({ userId: user.id, source: selectedSource, assertActive, runId: run.id });
          await assertActive();
          await prisma.collectorRun.updateMany({ where: { id: run.id, status: 'running' }, data: {
            status: 'completed', finishedAt: new Date(), pid: null,
            eventCount: summary.reduce((total, item) => total + (item.collected || 0), 0),
          } });
          console.log('[collector] Completed run:', run.id, summary);
        } catch (error) {
          await prisma.collectorRun.updateMany({ where: { id: run.id, status: 'running' }, data: {
            status: cancelled ? 'cancelled' : 'failed', finishedAt: new Date(), pid: null,
            error: cancelled ? 'Collection cancelled.' : 'Collection failed. Check the integration and retry.',
          } });
          console.error('[collector] Run failed:', run.id, error.name);
          process.exitCode = 1;
        }
      });
      // Upload dispatch may race the short-lived upload request lock. Give that
      // lock time to release; an existing import still prevents duplicate work.
      for (let attempt = 0; ; attempt++) {
        try { await runUser(); break; }
        catch (error) {
          if (!(error instanceof CollectorBusyError)) throw error;
          if (!process.env.USER_ID || attempt >= 9 || cancelled) break;
          await delay(500);
        }
      }
      if (cancelled) break;
    }
  } finally {
    process.off('SIGTERM', cancel);
    process.off('SIGINT', cancel);
    await prisma.$disconnect();
    await disconnectRedis();
  }
}

if (path.resolve(process.argv[1] ?? '') === entryFile) {
  handleRun().then(() => { process.exit(process.exitCode || 0); }).catch(error => {
    console.error('[collector] Could not run collection:', error.name);
    process.exit(1);
  });
}
export default handleRun;
