# Journal roadmap

This roadmap records agreed direction and optional future ideas. A planned item is not a deployed feature, and parked items have no delivery commitment.

| Item | Status | Direction |
| --- | --- | --- |
| Timeline uploads through private R2 | Delivered | One current export per user, uploaded from the Journal screen and imported automatically |
| Google login only; retire Drive and Finance | Phase 2, planned | Identity scopes only; stop Finance collection and hide its product surfaces while preserving stored history |
| Finance imports through private R2 | Parked, low priority | Consider only if the owner later wants Finance inside Journal again |

## Delivered: Timeline through R2

Timeline uses `timeline/<userId>/timeline.json` in a private bucket. Uploads replace the current file and trigger the owner's collector. Imports deduplicate existing events and support status, retry, and interrupted-upload recovery. Google Drive is no longer involved in Timeline.

Implementation and deployment details: [Timeline R2 migration](TIMELINE_R2_MIGRATION.md).

## Next: Google login only

The owner uses RocketMoney and does not need Journal's Finance feature. Deprecate Finance instead of maintaining Drive permissions for an unused collector.

Deliver the [phase 2 plan](PHASE_2_GOOGLE_LOGIN_ONLY.md): keep Google sign-in with `openid email profile`, remove Drive/Picker endpoints and background token refresh, retire Finance UI and collection, migrate login identities without changing user IDs, and clean up legacy grants/tokens. Preserve existing Finance data and disabled source metadata.

Phase 2 is complete when Google is an authentication method only and Journal has no active Google Drive dependency. It does not require a replacement Finance feature.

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

Historical reference: [legacy Finance migration guide](FINANCE_MIGRATION.md). Its Drive-based setup is deprecated and is not the design for a future revival.
