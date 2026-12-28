import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

export class TimelineValidationError extends Error {
  constructor(message) { super(message); this.statusCode = 422; }
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const date = value => typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));

export function validateTimeline(data) {
  if (!object(data) || !Array.isArray(data.semanticSegments)) {
    throw new TimelineValidationError('Choose a Google Timeline JSON export containing a semanticSegments array.');
  }
  let supported = 0;
  for (const [index, segment] of data.semanticSegments.entries()) {
    if (!object(segment) || !date(segment.startTime) || !date(segment.endTime) || Date.parse(segment.endTime) < Date.parse(segment.startTime)) {
      throw new TimelineValidationError(`Timeline segment ${index + 1} has invalid start/end times.`);
    }
    for (const key of ['visit', 'activity', 'timelineMemory']) {
      if (segment[key] !== undefined && !object(segment[key])) throw new TimelineValidationError(`Timeline segment ${index + 1} has an invalid ${key}.`);
    }
    if (segment.timelineMemory?.trip !== undefined && (!object(segment.timelineMemory.trip)
      || (segment.timelineMemory.trip.destinations !== undefined && (!Array.isArray(segment.timelineMemory.trip.destinations)
        || segment.timelineMemory.trip.destinations.some(destination => !object(destination))))
      || (segment.timelineMemory.trip.startTime !== undefined && !date(segment.timelineMemory.trip.startTime))
      || (segment.timelineMemory.trip.endTime !== undefined && !date(segment.timelineMemory.trip.endTime)))) {
      throw new TimelineValidationError(`Timeline segment ${index + 1} has an invalid trip.`);
    }
    if (segment.timelinePath !== undefined && (!Array.isArray(segment.timelinePath)
      || segment.timelinePath.some(point => !object(point) || typeof point.point !== 'string'))) {
      throw new TimelineValidationError(`Timeline segment ${index + 1} has an invalid path.`);
    }
    // Exercise the same shapes used by canonicalization without accepting arbitrary
    // nested types that would throw midway through a database import.
    const coordinates = [segment.visit?.topCandidate?.placeLocation?.latLng,
      segment.activity?.start?.latLng, segment.activity?.end?.latLng];
    if (coordinates.some(value => value != null && typeof value !== 'string')) {
      throw new TimelineValidationError(`Timeline segment ${index + 1} has invalid coordinates.`);
    }
    if (segment.visit || segment.activity || segment.timelineMemory?.trip || segment.timelinePath) supported++;
  }
  if (data.semanticSegments.length > 0 && supported === 0) throw new TimelineValidationError('This export contains no supported Timeline segments.');
  return { segments: data.semanticSegments.length, supported };
}

// Parse large exports off the web event loop with a bounded worker heap. Return
// only a summary for uploads so the server never retains a second JSON copy.
export function readTimelineFile(file, { includeData = false } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(new URL('./timelineValidationWorker.js', import.meta.url)), {
      execArgv: [], workerData: { file, includeData }, resourceLimits: { maxOldGenerationSizeMb: 768 },
    });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new TimelineValidationError('Timeline validation timed out. Try a smaller export.'));
    }, 120000);
    worker.once('message', result => {
      clearTimeout(timer);
      if (result.error) reject(new TimelineValidationError(result.error));
      else resolve(result);
    });
    worker.once('error', () => { clearTimeout(timer); reject(new TimelineValidationError('Could not read this Timeline export. Try a smaller valid JSON file.')); });
    worker.once('exit', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new TimelineValidationError('Could not validate this Timeline export.'));
    });
  });
}
