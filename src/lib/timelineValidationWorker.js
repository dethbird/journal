import { parentPort, workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { validateTimeline, TimelineValidationError } from './timelineValidation.js';

try {
  const data = JSON.parse(await readFile(workerData.file, 'utf8'));
  const summary = validateTimeline(data);
  parentPort.postMessage({ ...summary, ...(workerData.includeData ? { data } : {}) });
} catch (error) {
  parentPort.postMessage({ error: error instanceof TimelineValidationError ? error.message : 'This file is not valid Timeline JSON. Please export it again.' });
}
