BEGIN;
CREATE TABLE IF NOT EXISTS "TimelineUpload" (
  "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "objectKey" TEXT NOT NULL,
  "generation" TEXT,
  "processedGeneration" TEXT,
  "etag" TEXT,
  "hash" TEXT,
  "byteSize" INTEGER,
  "uploadedAt" TIMESTAMP(3),
  "pendingGeneration" TEXT,
  "pendingHash" TEXT,
  "pendingByteSize" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "lastImportedAt" TIMESTAMP(3),
  "runId" TEXT,
  "insertedCount" INTEGER NOT NULL DEFAULT 0,
  "skippedCount" INTEGER NOT NULL DEFAULT 0,
  "unsupportedCount" INTEGER NOT NULL DEFAULT 0,
  "enrichmentFailures" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Event row IDs remain stable, preserving DayEvent and enrichment references.
-- A unique collision aborts the whole transaction instead of discarding history.
UPDATE "Event" SET "externalId" = "userId" || ':' || "externalId"
WHERE "source" = 'google_timeline' AND "userId" IS NOT NULL AND "externalId" IS NOT NULL
  AND LEFT("externalId", LENGTH("userId") + 1) <> "userId" || ':';
-- Finance continues using the shared Drive table and OAuth connection.
UPDATE "GoogleDriveSource" SET "enabled" = false WHERE "sourceType" = 'timeline';
COMMIT;
