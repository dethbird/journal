# Timeline locations: map links and importer improvements

Status: proposed implementation plan, based on a code review. No application, importer, database, or deployed behavior changes are made by this document.

## Recommendation

Start by making individual visit pins and location labels open Google Maps. The importer already retains visit coordinates/place IDs and activity endpoints, so this can benefit existing history without another upload or a storage migration. Fix the archive's ownership filter and display contract in the same first release.

Then improve normalization, labels, local-day handling, and importer throughput. Keep Google authentication limited to login, keep raw exports private in R2, and preserve existing event identities. Do not make a Places/geocoding API, embedded map, or complete GPS route viewer a prerequisite for useful links.

## Findings in the current code

| Area | Finding | Effect |
| --- | --- | --- |
| `src/collector/timelineImporter.js` | Visits retain `location`, `placeId`, `semanticType`, probability, timestamps, and raw visit data | Enough information exists for many map links today |
| `src/digest/sections/timeline.js` | Maps semantic categories to labels such as Home; an unknown visit is displayed as just `📍` | The pin is a fallback category label, rather than a resolved place name |
| `src/ui/src/components/Digest.jsx` | Renders the label as plain text despite receiving visit coordinates/place IDs and activity endpoints | Available map targets are unused |
| `src/ui/src/components/Archive.jsx` | Timeline expects `summary.places` and `section.weather`; the section builder returns `items` and different summary fields | Archive can show “No location data” even when imported visits exist |
| `src/web/server.js` | `/api/archive/:source` authenticates the caller, but its event query omits `userId` | The archive needs an ownership filter before exposing precise location links; its shared route also serves other sources |
| `src/digest/sections/timeline.js` | Trip items flatten destinations into names and omit their retained place IDs | Trip destinations lose useful link targets between storage and display |
| `src/collector/timelineImporter.js` | Path events retain only the first coordinate and point count; the section builder omits paths | A complete recorded route is unavailable from these existing event rows |
| Import/update behavior | `createMany({ skipDuplicates: true })` inserts new events but does not refresh existing payloads; completed generations are skipped | Adding normalization fields alone will not improve older rows |
| Import performance | All events are normalized twice, followed by per-location database lookups and weather calls before import completion | A large export can spend substantial time on enrichment after its events are stored |

These are code findings, not an audit of the contents of a particular user's export. Names, addresses, and additional coordinate formats must be confirmed using representative user-provided fixtures before promising support.

## First release: clickable locations and a working archive

### 1. Fix ownership and the display contract

Add the authenticated `userId` to the archive event query. Check the year boundaries/date grouping during the later timezone work, and regression-test other archive sources because this endpoint is shared.

Have Digest and the Timeline archive consume the same `section.items` contract. Extract a small shared Timeline item/row component so Home, Walking, unknown visits, durations, and map actions behave consistently. The archive should show the day's events and summaries using fields the builder actually emits. Only show weather when a defined builder field supplies it; do not keep reading nonexistent `section.weather` or fabricate weather from location data.

Include a stable event ID in each item for React keys and future place actions. Preserve the current compact dashboard limit, with an explicit “View all in archive” link; the archive must show the full day's items rather than reusing the dashboard's first-20 truncation.

### 2. Build map targets centrally

Add a pure helper, for example `src/lib/mapsLinks.js`, shared with the section builder and any future email renderer. Return a URL only when there is a meaningful target. Generate links from trusted fields; never accept an arbitrary URL embedded in an export.

Use the documented Google Maps search URL:

```text
https://www.google.com/maps/search/?api=1&query=<latitude,longitude>
```

Construct it with `URL` and `URLSearchParams`, including URL encoding. Google documents that these links need no Maps API key, work across browser/mobile platforms, and require `api=1`. They are ordinary outbound links and add no Google OAuth scope to Journal. [Google Maps URL documentation](https://developers.google.com/maps/documentation/urls/get-started).

Target rules:

1. Use valid stored coordinates as the reliable fallback target.
2. When an export supplies an identifier known to represent a supported Google Place ID, optionally include `query_place_id`. Keep a valid `query` using coordinates or an actual exported place name/address; Google's search URL requires `query` even with a Place ID. Do not assume every opaque exported identifier is a Maps Place ID. [Google Maps search parameters](https://developers.google.com/maps/documentation/urls/get-started#search).
3. A specific exported name/address can be a fallback search when no coordinate exists, with wording such as “Search this address in Maps.” A category or private alias such as Home, Work, Shopping, or Location is not a geographic search target.
4. If only an unresolved ID or category is available, render the location as text with “Map location unavailable.” Do not silently search for the word Home or invent coordinates.

Validate finite latitude/longitude and their ranges (`-90..90`, `-180..180`) before generating any URL. Reject nulls, empty values, NaN, Infinity, and malformed coordinates without turning them into zero. Treat legitimate zero coordinates as valid. Set a sensible URL length limit and allow only the intended HTTPS Maps host/path.

### 3. Define the click behavior

| Item | Display/action |
| --- | --- |
| Home or another visit with coordinates | Make the pin and location label one link, e.g. “🏠 Home ↗” |
| Unknown visit with coordinates | Show “📍 Location ↗” instead of an isolated emoji |
| Walking/driving/etc. with endpoints | Keep the activity label; add separate “Start” and “End” map links for available endpoints |
| Trip destinations | Preserve destination objects/place IDs through the view model; make each destination linkable when it has a valid target |
| Missing/invalid target | Keep the event readable with a non-clickable label; retain its time and duration |
| Summary badges/counts | Keep them as aggregates unless they represent a single explicitly selected place |

Use actual anchors with keyboard support, clear focus styling, and accessible names such as “Open Home in Google Maps.” For browser links use `target="_blank"`, `rel="noopener noreferrer"`, and a no-referrer policy. Do not make duration text or an entire expandable day card an ambiguous navigation target.

An optional later “Directions between endpoints” action can use recorded start/end coordinates and a supported travel mode. Explain that it opens a newly calculated route between those endpoints. Do not label it a replay of the original walk/drive; current stored activity data does not establish the traveled route. [Google Maps directions parameters](https://developers.google.com/maps/documentation/urls/get-started#directions).

Keep this release focused on browser Digest and Archive. Opening Maps shares the selected target with the map provider. Do not add embedded tiles, automatic location lookups, prefetching, or new map-provider requests on page load. Email map links can be a separate opt-in: their coordinate-bearing URLs would also be visible to mail services and link scanners. Existing weather enrichment remains a separate integration.

### 4. Deliver it without reimporting history

Derive links at read time from existing payloads. No extra R2 upload, event rewrite, API key, or change to Google login is needed for visits/endpoints whose stored targets are usable. Keep compatibility with older payloads that lack optional fields.

Invalidate/version Timeline digest caches when deploying the new view model. Verify the change using synthetic coordinates and test users rather than copying a user's Home coordinates into snapshots, screenshots, or docs.

## Second release: importer and presentation quality

### Validate and normalize location data

Add a normalization helper separate from the frozen canonical-ID logic. Support current exported coordinate forms and additional forms only when confirmed by fixtures. Validate complete strings, finite ranges, optional numeric fields, durations, and nested destination shapes. Preserve valid zero distance/probability values; existing expressions such as `candidate.probability || null` lose zero.

Keep temporally valid events even when an optional coordinate is unusable: retain the event and omit its map target. Distinguish an invalid location from an unsupported segment and report bounded quality counts instead of logging raw coordinates.

Normalize distances/probabilities to finite numbers before formatting and summing. The current stats builder can concatenate numeric strings, and trip distance formatting assumes `.toFixed()` is available. Use explicit missing-value handling and do not let one incomplete payload break a day's display.

For trips, use the validated effective trip start/end consistently. Currently the payload can use nested trip times while `Event.occurredAt` still uses the parent segment's start. Preserve and expose source offsets for diagnosis.

### Improve place labels using available information

Choose a display label from a user alias, an actual exported name/address when present, a known semantic label, then Location. Keep Home/Work categories separate from physical location coordinates. Do not infer an address or business name from an opaque ID.

Normalize confirmed semantic/activity enum variants and retain unknown original values for diagnostics. Show inferred categories or low-confidence information honestly in details. Exclude both HOME and INFERRED_HOME consistently from a summary intended to show non-home visits.

An optional later user-owned place alias can turn a recurring pin into “Coffee shop” without geocoding. Scope aliases to the user and stable place identity, keep the exported label available, and leave canonical event hashes unchanged. Do not automatically merge repeated visits into one event or remove the user's separate arrival/departure history.

### Align day grouping and timestamps

Use the configured Journal timezone consistently for Timeline day selection, archive grouping, and display; show start/end times and duration instead of a lone start timestamp where useful. Preserve original timestamps and export offsets for travel details.

The archive currently groups by UTC while the browser formats in its own timezone. Correct year query boundaries as well as grouping, including daylight saving changes and events near midnight/New Year. Use inclusive start/exclusive end boundaries; do not assume every local day is 24 hours. Cross-midnight events can remain on their start day for this release with a clear end-day indicator, avoiding artificial duplicate events.

### Make enrichment independent of import completion

Normalize once per batch and bulk-load existing location events/enrichments rather than issuing lookup pairs for every event. Commit and report the base import before expensive weather work. Use separate durable enrichment status, bounded concurrency/timeouts, cancellation, and retry/backfill so a weather outage does not hold an import open or require rescanning all raw events.

If weather results are reused, choose a documented coordinate/time cache granularity that preserves their meaning. Place-name lookup is a separate future decision; no geocoding/Places integration or new Google permission belongs in this release.

## Existing history and compatibility

Leave source `google_timeline`, event row IDs, user prefixes, canonical strings/hashes, and enrichment relationships intact. A stricter coordinate parser must not silently change hash inputs and create duplicates for previously imported events. Freeze the current identity algorithm unless a separately planned identity migration is necessary.

For importer-added fields, provide an explicit, user-scoped payload-normalization/backfill operation. The current “Retry import” path rescans but skips duplicate inserts, so it cannot update historical payloads by itself. Update existing rows in place, merge only intended normalization fields, preserve aliases/enrichments, record a normalization version, and make reruns idempotent.

Use existing raw payload fields where sufficient. Read the user's current R2 export only when additional source material is needed, under the same user lock and generation checks as imports. Keep preview counts and a backup before mutating history. A full path cannot be reconstructed from an old event that retained only one coordinate; recover additional points only if the current export still contains them. Do not restore Drive access or fetch missing history from Google.

Paths should stay out of the main visit list unless explicitly requested; adding every GPS sample would create noise. A future route feature needs an explicit retention/sampling design, accuracy handling, and separate UI before changing this behavior.

## Delivery order and checks

1. Add the archive ownership regression test and fix the `userId` filter. Verify a second user's events and map targets never appear in another archive.
2. Align the Timeline archive with `section.items`, introduce the shared item component, and add the URL helper/actions. Test old payloads without reuploading.
3. Build and deploy the first release, version caches, and verify desktop/mobile anchor behavior and accessible labels. Keep Google scopes exactly `openid email profile`.
4. Implement normalization, useful labels, and timezone fixes with representative fixtures and canonical-ID regression cases.
5. Add a previewable history backfill and independent enrichment jobs only when their status/retry design is ready. Keep full-route maps and external place resolution as optional roadmap items.

Acceptance cases include valid zero/boundary coordinates, malformed/out-of-range coordinates, missing targets, supported Place IDs with fallback queries, category-only names, Unicode labels, walking with one/both endpoints, trip destinations, inferred Home, more than 20 events, two users, historical payloads, DST/New Year boundaries, duplicate reimports, interrupted backfills, and failed enrichment. Verify map clicks cause navigation only after deliberate interaction and do not submit a journal draft or toggle an archive day unexpectedly.

During implementation, add focused helper/view-model/HTTP tests, run existing Timeline and Google-login regression suites, and run `npm run ui:build`. This planning change needs documentation/link checks only.
