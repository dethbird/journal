import crypto from 'node:crypto';
import buildWeatherEnrichment from './enrichers/weather.js';

const source = 'google_timeline';

/**
 * Parse lat/lng from Google Timeline format: "39.1085173°, -84.515728°"
 */
const parseLatLng = (str) => {
  if (!str) return null;
  const match = str.match(/([-\d.]+)°?,\s*([-\d.]+)°?/);
  if (!match) return null;
  return { lat: parseFloat(match[1]), lng: parseFloat(match[2]) };
};

/**
 * Round lat/lng to 5 decimal places for canonical ID
 */
const roundCoord = (val, decimals = 5) => {
  if (val == null || isNaN(val)) return '';
  return val.toFixed(decimals);
};

/**
 * Generate SHA256 hash of a canonical string
 */
const hashCanonical = (canonical) => {
  return 'sha256:' + crypto.createHash('sha256').update(canonical).digest('hex');
};

/**
 * Build canonical externalId for a visit event
 */
const buildVisitExternalId = (segment) => {
  const startTime = segment.startTime || '';
  const endTime = segment.endTime || '';
  const visit = segment.visit || {};
  const placeId = visit.topCandidate?.placeId || 'unknown';
  const hierarchyLevel = visit.hierarchyLevel ?? '';
  const canonical = `visit|${startTime}|${endTime}|${placeId}|${hierarchyLevel}`;
  return { externalId: hashCanonical(canonical), canonical };
};

/**
 * Build canonical externalId for an activity event
 */
const buildActivityExternalId = (segment) => {
  const startTime = segment.startTime || '';
  const endTime = segment.endTime || '';
  const activity = segment.activity || {};
  const topType = activity.topCandidate?.type || 'UNKNOWN';
  
  const startCoord = parseLatLng(activity.start?.latLng);
  const endCoord = parseLatLng(activity.end?.latLng);
  const startStr = startCoord ? `${roundCoord(startCoord.lat)},${roundCoord(startCoord.lng)}` : '';
  const endStr = endCoord ? `${roundCoord(endCoord.lat)},${roundCoord(endCoord.lng)}` : '';
  const distance = Math.round(activity.distanceMeters || 0);
  
  const canonical = `activity|${startTime}|${endTime}|${topType}|${startStr}|${endStr}|${distance}`;
  return { externalId: hashCanonical(canonical), canonical };
};

/**
 * Build canonical externalId for a trip event (timelineMemory)
 */
const buildTripExternalId = (segment) => {
  const memory = segment.timelineMemory || {};
  const trip = memory.trip || {};
  const startTime = trip.startTime || segment.startTime || '';
  const endTime = trip.endTime || segment.endTime || '';
  const distanceKm = Math.round(trip.distanceFromOriginKms || 0);
  
  // Get sorted place IDs from destinations
  const placeIds = (trip.destinations || [])
    .map(d => d.identifier?.placeId)
    .filter(Boolean)
    .sort()
    .join(',');
  
  const canonical = `trip|${startTime}|${endTime}|${distanceKm}|${placeIds}`;
  return { externalId: hashCanonical(canonical), canonical };
};

/**
 * Build canonical externalId for a path (timelinePath) event
 */
const buildPathExternalId = (segment) => {
  const startTime = segment.startTime || '';
  const endTime = segment.endTime || '';
  const path = segment.timelinePath || [];
  
  // Use first point for approximate location
  const firstPoint = path[0];
  const coord = firstPoint?.point ? parseLatLng(firstPoint.point) : null;
  const coordStr = coord ? `${roundCoord(coord.lat)},${roundCoord(coord.lng)}` : '';
  
  const canonical = `path|${startTime}|${endTime}|${coordStr}`;
  return { externalId: hashCanonical(canonical), canonical };
};

/**
 * Normalize a visit segment into Event payload
 */
const normalizeVisit = (segment) => {
  const visit = segment.visit || {};
  const candidate = visit.topCandidate || {};
  const location = parseLatLng(candidate.placeLocation?.latLng);
  
  return {
    eventType: 'visit',
    startTime: segment.startTime,
    endTime: segment.endTime,
    durationMinutes: getDurationMinutes(segment.startTime, segment.endTime),
    placeId: candidate.placeId || null,
    semanticType: candidate.semanticType || null,
    placeProbability: candidate.probability || null,
    hierarchyLevel: visit.hierarchyLevel ?? null,
    location,
    raw: {
      visit,
      timezoneOffsetMinutes: segment.startTimeTimezoneUtcOffsetMinutes,
    },
  };
};

/**
 * Normalize an activity segment into Event payload
 */
const normalizeActivity = (segment) => {
  const activity = segment.activity || {};
  const candidate = activity.topCandidate || {};
  const startLocation = parseLatLng(activity.start?.latLng);
  const endLocation = parseLatLng(activity.end?.latLng);
  
  return {
    eventType: 'activity',
    startTime: segment.startTime,
    endTime: segment.endTime,
    durationMinutes: getDurationMinutes(segment.startTime, segment.endTime),
    activityType: candidate.type || 'UNKNOWN',
    activityProbability: candidate.probability || null,
    distanceMeters: activity.distanceMeters || null,
    startLocation,
    endLocation,
    raw: {
      activity,
      timezoneOffsetMinutes: segment.startTimeTimezoneUtcOffsetMinutes,
    },
  };
};

/**
 * Normalize a trip (timelineMemory) segment into Event payload
 */
const normalizeTrip = (segment) => {
  const memory = segment.timelineMemory || {};
  const trip = memory.trip || {};
  
  const destinations = (trip.destinations || []).map(d => ({
    placeId: d.identifier?.placeId || null,
    name: d.name || null,
  }));
  
  return {
    eventType: 'trip',
    startTime: trip.startTime || segment.startTime,
    endTime: trip.endTime || segment.endTime,
    durationMinutes: getDurationMinutes(trip.startTime || segment.startTime, trip.endTime || segment.endTime),
    distanceFromOriginKms: trip.distanceFromOriginKms || null,
    destinations,
    raw: {
      timelineMemory: memory,
    },
  };
};

/**
 * Normalize a path (timelinePath) segment into Event payload
 * These are GPS tracking segments - we keep them minimal for weather enrichment
 */
const normalizePath = (segment) => {
  const path = segment.timelinePath || [];
  // timelinePath is an array of {point: "lat°, lng°", time: "..."}
  const firstPoint = path[0];
  const location = firstPoint?.point ? parseLatLng(firstPoint.point) : null;
  
  return {
    eventType: 'path',
    startTime: segment.startTime,
    endTime: segment.endTime,
    durationMinutes: getDurationMinutes(segment.startTime, segment.endTime),
    location,
    pointCount: path.length || 0,
    raw: {
      timelinePath: { pointCount: path.length || 0 },
      timezoneOffsetMinutes: segment.startTimeTimezoneUtcOffsetMinutes,
    },
  };
};

/**
 * Calculate duration in minutes between two ISO timestamps
 */
const getDurationMinutes = (start, end) => {
  if (!start || !end) return null;
  try {
    const ms = new Date(end).getTime() - new Date(start).getTime();
    return Math.round(ms / 60000);
  } catch {
    return null;
  }
};

/**
 * Determine segment type and process accordingly
 */
export const processSegment = async (segment, userId) => {
  let payload, externalIdData;
  
  if (segment.visit) {
    payload = normalizeVisit(segment);
    externalIdData = buildVisitExternalId(segment);
  } else if (segment.activity) {
    payload = normalizeActivity(segment);
    externalIdData = buildActivityExternalId(segment);
  } else if (segment.timelineMemory?.trip) {
    payload = normalizeTrip(segment);
    externalIdData = buildTripExternalId(segment);
  } else if (segment.timelinePath) {
    payload = normalizePath(segment);
    externalIdData = buildPathExternalId(segment);
  } else {
    // Skip unknown segment types
    return null;
  }
  
  // Store canonical string in payload for debugging
  payload.canonical = externalIdData.canonical;
  
  // Note: Weather enrichment is now done via backfill script (scripts/backfill-weather.js)
  // to avoid blocking the collector on external API calls for every segment
  
  return {
    source,
    eventType: payload.eventType,
    occurredAt: new Date(segment.startTime),
    externalId: `${userId}:${externalIdData.externalId}`,
    payload,
    userId,
  };
};


// Full generation scans deliberately ignore the old timestamp cursor. New exports
// may contain older segments, and a retry may follow partially committed batches.
export async function importTimeline(data, userId, { db, assertActive = async () => {}, weather = buildWeatherEnrichment }) {
  let inserted = 0;
  let skipped = 0;
  let unsupported = 0;
  let enrichmentFailures = 0;
  for (let offset = 0; offset < data.semanticSegments.length; offset += 500) {
    await assertActive();
    const items = [];
    for (const segment of data.semanticSegments.slice(offset, offset + 500)) {
      const item = await processSegment(segment, userId);
      if (item) items.push(item);
      else unsupported++;
    }
    const result = await db.event.createMany({ data: items, skipDuplicates: true });
    inserted += result.count;
    skipped += items.length - result.count;
  }
  // Enrichment is best effort and does not invalidate a committed generation.
  // Retry/backfill scripts can fill gaps independently of the raw import.
  for (const segment of data.semanticSegments) {
    await assertActive();
    const item = await processSegment(segment, userId);
    const location = item?.payload.location ?? item?.payload.startLocation;
    if (location?.lat == null || location?.lng == null) continue;
    try {
      const event = await db.event.findUnique({ where: { source_externalId: { source, externalId: item.externalId } }, select: { id: true } });
      if (!event) continue;
      const existing = await db.eventEnrichment.findUnique({ where: { eventId_enrichmentType: { eventId: event.id, enrichmentType: 'weather_v1' } } });
      if (existing) continue;
      const enrichment = await weather({
        id: event.id, payload: { latitude: location.lat, longitude: location.lng, timezone: segment.timeZone ?? 'UTC' }, occurredAt: item.occurredAt,
      });
      await assertActive();
      if (!enrichment) { enrichmentFailures++; continue; }
      await db.eventEnrichment.upsert({
        where: { eventId_enrichmentType: { eventId: event.id, enrichmentType: enrichment.enrichmentType } },
        create: { eventId: event.id, source, enrichmentType: enrichment.enrichmentType, data: enrichment.data },
        update: { data: enrichment.data },
      });
    } catch (error) {
      // Lost ownership/cancellation must still abort; weather outages need not.
      await assertActive();
      enrichmentFailures++;
    }
  }
  return { inserted, skipped, unsupported, enrichmentFailures };
}
