# Timeline uploads to Cloudflare R2

Status: implementation plan. This change prepares documentation and environment placeholders; the upload and collector changes below still need implementation.

## Intended behavior

Replace Timeline's Google Drive folder import with a `timeline.json` upload on the Journal writing screen reached from the pencil icon. This screen already contains Goals and Journal Log in `src/ui/src/components/Journal.jsx`.

Each user has exactly one current export in R2:

```text
Bucket: <private journal bucket>
Key:    timeline/<userId>/timeline.json
```

The displayed path can be `/timeline/<userId>/timeline.json`, but the S3 object key has no leading slash. Use the authenticated database `User.id`, never an email, filename, or user ID supplied by the browser. Accept names such as `Timeline.json`, but always store under the lowercase canonical key.

Every successful upload replaces that user's object and automatically requests a Timeline collector run. There is no export history, timestamped key, or public download URL. Existing imported events remain in the journal; replacing an export does not delete previously imported events. For the first implementation, canonical event duplicates are skipped, and edits that change an event's canonical identity can appear as new events. Reconciliation of corrected/deleted Google history is outside this migration.

Timeline must work for an authenticated user without a Google connected account or any other connected accounts. Google authentication and Drive access remain available for Finance and existing login flows.

## Findings in the current application

| Area | Current behavior | Planned change |
| --- | --- | --- |
| `src/collector/sources/timeline.js` | Resolves Google OAuth, searches Drive, parses `semanticSegments`, inserts batches, enriches weather, and updates Drive sync metadata | Separate parsing/import from transport; read the user's R2 object |
| `src/collector/runner.js` | Enumerates Google connected accounts for Timeline and Finance; cursors belong to accounts | Enumerate user-owned Timeline uploads independently; allow explicit user/source selection |
| `src/collector/run.js` | Creates scheduled runs for users with active connected accounts and runs all collectors | Include users with pending Timeline imports; support an existing run ID and explicit scope |
| `src/web/server.js` | `/api/collector/start` spawns the collector with `USER_ID`, but the runner does not apply that variable | Implement and enforce scope before using this path for uploads |
| `src/ui/src/components/Settings.jsx` | `GoogleTimelineSettingsForm` requires a Google connection and Drive folder | Remove the Timeline folder form/tab; point users to the Journal upload section |
| `prisma/schema.prisma` | Events are unique on `(source, externalId)` globally; Timeline canonical IDs do not include the user | Namespace Timeline IDs by user, including existing rows, to allow identical exports for different users |

The CDN reference uses `@aws-sdk/client-s3`, `region: 'auto'`, and an account-derived endpoint with four R2 environment variables. Follow that connection pattern in a Journal-owned service. See [CDN R2 service](https://github.com/dethbird/cdn/blob/main/lib/r2-service.js) and [CDN setup](https://github.com/dethbird/cdn/blob/main/README.md).

## Configuration

The following empty placeholders are prepared in `.env.example` and added to the local ignored `.env` when absent:

```dotenv
# Private Timeline storage; same variable names as the CDN app
R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET_NAME=
```

The user supplies the values in `.env`. Derive the endpoint as `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com` and use region `auto`, matching the CDN service. These are S3 access credentials, rather than a general Cloudflare API bearer token.

Use a dedicated private Journal bucket with public access disabled, including any public custom domain. The CDN builds public URLs using `R2_PUBLIC_URL`; Timeline must not use that behavior or put location exports in the CDN's public bucket. The same Cloudflare account and configuration names can be used; credentials must have access to the chosen private bucket. No `R2_PUBLIC_URL` is needed. Keep credentials on the server and out of Vite/browser configuration.

Add a configurable server upload limit, proposed as `TIMELINE_UPLOAD_MAX_BYTES=104857600` (100 MiB default), during implementation. Confirm against a representative export before release, and align reverse-proxy limits/timeouts. Leave unrelated features operational when R2 is unconfigured; the upload/status UI should explain that storage is unavailable, and the upload endpoint should return `503`.

## Upload section and API

Add `TimelineUpload.jsx` below the Journal Log section, with its own state independent of journal drafts and the selected journal date. This upload applies to the user's entire timeline, regardless of the date being viewed.

Show a JSON file picker, selected filename and size, an **Upload timeline.json** button, last upload time, and import status. Suggested helper text: “Upload your Google Timeline export. This replaces your previous file and imports new timeline activity automatically.” Support uploading and importing states, success counts, actionable errors, and a **Retry import** action after an import failure. Disable duplicate submissions and keep unsaved journal/goal content intact.

Proposed authenticated endpoints in `src/web/server.js`:

| Endpoint | Behavior |
| --- | --- |
| `GET /api/timeline/upload` | Return storage availability, current upload metadata, import status, latest run ID/counts, and a safe error message; return a clear empty state before the first upload |
| `POST /api/timeline/upload` | Accept exactly one multipart `file`, validate, overwrite the canonical R2 object, persist a pending import, and launch a scoped worker; respond `202` with upload/import status and run ID when available |
| `POST /api/timeline/import` | Retry the current stored export without uploading it again; return the existing run when already queued/running |

Use `getSessionUser(request)` and return `401` before accepting file data for unauthenticated requests. Apply same-origin/CSRF protection to mutations. Never accept a bucket, object key, or ownership override from the request. Status and retry queries must always filter by session user.

Add a Fastify-4-compatible multipart plugin and `@aws-sdk/client-s3`. Stream the multipart file to a bounded temporary file outside the public directory, enforce the actual byte limit, and delete the temporary file on every exit path. Validate JSON before changing R2: require a top-level object containing a `semanticSegments` array, and validate the supported segment shapes/timestamps sufficiently to reject unusable exports. An empty array is valid and imports zero events. Reject malformed JSON and unsupported exports explicitly; do not reuse the current partial-JSON recovery as upload validation. Extension and MIME hints alone are insufficient. Bound parsing memory/concurrency for the configured maximum size.

Return `400` for missing/multiple files, `413` for oversized uploads, `422` for invalid JSON/schema, and `409` for a user whose collector lock is busy. Validation/storage failures must leave the previous object usable and must not launch collection. Map R2 failures to a safe server error without credentials or raw payloads.

## R2 service and user-owned metadata

Create `src/lib/r2TimelineStorage.js` with lazy configuration validation, deterministic key construction, `PutObject`, `GetObject`, and optionally `HeadObject` helpers. Set `ContentType: application/json` and private/no-store cache metadata. Do not add bucket listing, signed public downloads, or historical copies.

Add a one-to-one `TimelineUpload` model related to `User`, with these proposed fields:

- `userId` (unique), deterministic `objectKey`, byte size, content hash, R2 ETag, and `uploadedAt`.
- A new `generation` identifier for each accepted replacement, `processedGeneration`, status (`pending`, `running`, `completed`, `failed`), `lastImportedAt`, latest run ID, inserted/skipped counts, and a safe error message.
- Worker lease/claim timestamps sufficient to recover interrupted imports. This is metadata for the current object, not export history.

Use the existing `CollectorRun` table for visible execution history, adding source/scope and `triggerType: 'upload'` support as needed. Execution records can remain even though old uploaded files are discarded.

Serialize replacement and import per user with a shared database-backed lock/lease used by upload, retry, manual collection, and scheduled Timeline workers. An active import must prevent another upload from overwriting its input; a competing upload returns `409` with a retry message. Different users can proceed independently. Do not rely on an in-process boolean or the existing non-atomic “find running run, then create” check.

Persist a pending generation before the R2 write and attach that generation to object metadata. After successful storage, record the returned ETag/hash and mark the generation ready to import. Reconcile interrupted uploads using object metadata/HEAD: matching generation means finish the metadata transition; a failed replacement must not schedule the previous object as the new generation. R2 and PostgreSQL cannot participate in one transaction, so this recovery is part of the implementation.

Start the worker only after storage succeeds. If spawning fails, retain the stored object and durable pending work, show “Uploaded; import pending/retry required,” and let retry or the scheduled worker recover it. Do not report a storage failure after the object has already been replaced. Use a generation/ETag check on reads and completion so stale workers cannot mark a newer upload completed. Clean up expired worker leases after crashes and expose recoverable status.

## Collector changes

1. Extract the existing segment normalization, canonical identities, batch inserts, and weather enrichment from `timeline.js` into an import function that accepts parsed data and a user ID. Keep event source `google_timeline` so Archive, Digest, and existing links continue working.
2. Add a user-scoped R2 collection path that reads only `timeline/<userId>/timeline.json`, without resolving Google tokens or creating a fake Google account. Scheduled/manual runs discover Timeline users from upload metadata, rather than `ConnectedAccount`.
3. Apply explicit user/source scope in both entry point and runner. An upload runs Timeline only for its owner; it must not invoke other users or unrelated collectors. Manual and scheduled collection must share the same Timeline claim/locking rules.
4. Reuse the upload-created run ID in the worker and have one component own its lifecycle. The current server and CLI both create/update runs; prevent duplicate run records and handle spawn errors, cancellation, nonzero exits, and restarts consistently. Drain child stdout/stderr and preserve safe progress logs.
5. Scan every supported segment in each replacement export and deduplicate by user plus canonical event identity. Do not carry forward the current timestamp cursor: exports can be unordered and contain newly added older entries. Track generation completion instead. If `TIMELINE_MAX_SEGMENTS` is retained, implement resumable progress within that generation and never mark a partially processed export complete.
6. Prefix Timeline external IDs with the user ID while preserving the existing canonical hash. Migrate existing owned `google_timeline` rows to the same format before enabling imports. Do not rewrite already prefixed IDs; audit null-owned rows and collisions explicitly. Event IDs and enrichment relationships remain stable. Keep the global event uniqueness constraint for other sources. Existing events previously lost through cross-user deduplication can be recovered by reimporting each user's export.
7. Report exact inserted/skipped/unsupported counts from the importer. Propagate storage, parsing, and batch insert failures; the existing Timeline collector catches some failures and still advances the cursor. A failed generation must remain retryable. Successful batches can remain committed because retries are idempotent.
8. Preserve weather enrichment, but report enrichment failures separately from core import results so a weather service outage does not cause endless raw-file imports. Retry enrichment independently where needed. Avoid logging raw location payloads.

## Drive cutover and delivery order

1. Add dependencies, R2 service, schema/ID migration, and scoped collector support, with migration instructions compatible with the deployment's existing database workflow. Back up the database before applying ID/schema changes.
2. Implement upload validation, durable metadata/claims, recovery, status, and retry endpoints.
3. Add the Journal upload component and integrate status with the existing collection indicator. Import success should refresh relevant archive/digest views when next opened without reloading away unsaved writing.
4. Populate R2 values in local/deployed `.env`, provision the private bucket, apply migrations, generate Prisma, build the UI, and restart the web process. Ensure CLI/systemd/PM2 collector processes receive the same configuration.
5. Verify a real export through the complete upload/import path. Then remove Timeline's Drive fetching/token-refresh code, the Timeline settings form/tab, and `/api/google-timeline/settings` routes. Point outdated Timeline instructions to the new upload workflow. Retire Timeline-only Drive sources/cursors without dropping the shared `GoogleDriveSource` table or Finance settings. Do not automatically disconnect Google accounts.

The user can upload their existing exported file for the first R2 import; no automatic Drive download or historical-file migration is required. At cutover, disable Timeline's Drive path so both transports cannot run simultaneously. Existing journal events remain available before the first R2 upload. If rollback is necessary, restore compatible code/database state and explicitly choose one Timeline transport.

## Acceptance and verification

- A signed-in user with no Google connection can upload from the pencil/Journal screen and see imported `google_timeline` events in Archive and Digest.
- Two users uploading identical exports each receive their own complete events and separate R2 keys; one user cannot select, inspect, replace, or collect another user's file.
- A second valid upload leaves one canonical object for that user, starts collection automatically, and preserves prior imported events. Reuploading identical data inserts zero duplicates.
- Unordered exports, older newly added segments, equal timestamps, and limited/resumed batches do not lose events. Existing pre-migration events do not duplicate after the ID migration.
- Invalid, unsupported, oversized, extra-file, and unauthenticated requests do not replace the object or launch a collector. An empty valid export completes with zero inserts.
- Concurrent uploads/imports/manual/scheduled runs honor one per-user claim. Busy submissions return a useful retry state; another user's work can proceed.
- R2 failures, interrupted storage/metadata updates, failed worker startup, worker crash, database batch failure, and cancellation produce truthful status and can recover using the current object without another upload. A stale generation cannot complete a newer one.
- Missing R2 configuration leaves writing and other collectors operational. The bucket has no anonymous read path, and browser responses/build output contain no R2 secrets or raw location data.
- Finance's Drive sources and Google login still work after removal of Timeline's Drive UI/routes.
- Add focused integration coverage for ownership, overwrite ordering, generation recovery, scoped execution, canonical deduplication/migration, and backfilled segments; use a test bucket for the real storage smoke test. Run Prisma validation, the relevant tests, and `npm run ui:build` during implementation.

No live R2 calls, migrations, dependency installs, or application behavior changes are required for this planning step.
