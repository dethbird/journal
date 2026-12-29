# Journal roadmap

This roadmap records agreed direction and optional future ideas. A planned item is not a deployed feature, and parked items have no delivery commitment.

| Item | Status | Direction |
| --- | --- | --- |
| Timeline uploads through private R2 | Delivered | One current export per user, uploaded from the Journal screen and imported automatically |
| Google login only; retire Drive and Finance | Implemented | Identity scopes only; stop Finance collection and hide its product surfaces while preserving stored history |
| Timeline map links and importer quality | Proposed | Clickable visit pins/endpoints, corrected archive ownership/display, then normalization and enrichment improvements |
| Finance imports through private R2 | Parked, low priority | Consider only if the owner later wants Finance inside Journal again |

## Delivered: Timeline through R2

Timeline uses `timeline/<userId>/timeline.json` in a private bucket. Uploads replace the current file and trigger the owner's collector. Imports deduplicate existing events and support status, retry, and interrupted-upload recovery. Google Drive is no longer involved in Timeline.

Implementation and deployment details: [Timeline R2 migration](TIMELINE_R2_MIGRATION.md).

## Delivered: Google login only

The owner uses RocketMoney and does not need Journal's Finance feature. Deprecate Finance instead of maintaining Drive permissions for an unused collector.

The [phase 2 implementation](PHASE_2_GOOGLE_LOGIN_ONLY.md) keeps Google sign-in with `openid email profile`, retires Drive/Picker endpoints and background token refresh, removes Finance UI and collection, and preserves user IDs through stable login identity mappings. Existing Finance history and disabled source metadata are retained. Grant retirement has explicit success/failure results and deletes inactive local tokens only after confirmed revocation.

Google is now an authentication method only and Journal has no active Google Drive dependency. A replacement Finance feature is not required.

## Proposed: Timeline locations and map links

The [Timeline location upgrade plan](TIMELINE_MAPS_AND_IMPORTER_IMPROVEMENTS.md) starts with clickable pins and location labels using coordinates/place IDs already stored in events. Correct the archive's user filter and mismatched display contract first. These browser map links need no Maps API key or extra Google OAuth permission.

Follow with validated coordinates/numbers, better labels from available data, consistent local-day handling, an explicit historical-payload backfill, and enrichment work that can finish independently of imports. Embedded maps, full recorded routes, and external place-name lookup remain optional follow-ups.

## Future: Finance imports through R2

Status: parked; low priority, no ETA. The owner expects to continue using RocketMoney, so this is a record of a possible direction rather than a commitment to build or maintain another finance tracker. No RocketMoney API integration or automatic export capability is assumed.

If Finance becomes useful again, restore it using manual statement uploads to private R2 storage. Keep Google limited to login.

### Tentative design

- Add user-owned Finance sources independent of `ConnectedAccount` and Google Drive. A source represents an account and its parser/currency metadata.
- Store one current statement/export per source, for example `finance/<userId>/<sourceId>/statement`, with content type and original extension in metadata. Replacing a source's file does not overwrite another account's export. This key layout is provisional.
- Reuse Timeline's authenticated uploads, private bucket configuration, file limits, generation/ETag tracking, per-user collector locks, import status, and retry/recovery behavior. Keep bank-specific validation and import logic separate from Timeline.
- Port reusable CSV/PDF parsers from the legacy Finance implementation only when supported by representative fixtures. Recheck date interpretation, currency, decimal precision, debit/credit signs, malformed statements, and overlapping exports before enabling a format.
- Automatically run only the owner's Finance importer after a successful upload. Deduplicate transactions using stable user/source identities; replacing a statement must preserve previously imported transactions and ingest older transactions from overlapping exports.
- Map legacy Finance source IDs and transaction identities before the first reimport, preserving historical event relationships and avoiding duplicates against retained Drive-era data. Keep parsing independent of the original storage transport.
- Restore Finance settings, archive views, and digest sections only after the new importer is ready and explicitly wanted. No feature should silently reactivate because old source rows still exist.

### Conditions for reconsidering it

1. The owner identifies a concrete need that their existing workflow does not cover.
2. Representative user-provided exports and desired formats are available.
3. The scope is small enough to support reliably without adding Google permissions or bank account connectivity.
4. Ownership, statement validation, duplicate handling, interrupted imports, historical-data compatibility, and privacy are verified before enabling the UI.

Reusable parser reference: `src/legacy/financeParsers.js` contains parser and legacy transaction-identity helpers without Drive/OAuth/database transport. Historical setup reference: [legacy Finance migration guide](FINANCE_MIGRATION.md). Its Drive-based setup is deprecated and is not the design for a future revival.
