# Phase 2: Google login only and Finance deprecation

Status: implemented and deployed. The design below records the phase 2 scope; implementation, deployment, and operations are described at the end.

Deployment verified on 2026-12-28. A private database backup was created at `dumps/db_dump_2026-12-28T16-02-07-623Z.sql`. One legacy Google account was mapped to its existing Journal user, all Drive sources are disabled, and only `evidence-journal` was reloaded. The owner confirmed the Google Cloud project is dedicated to Journal. Google confirmed retirement of the old grant; all 1,373 stored Google token rows were removed, with zero cleanup failures. User, event, Finance history, source, enrichment, journal, goal, and other-provider credential counts were preserved. All 36 tests passed, including signed-token verification, isolated PostgreSQL/HTTP checks, and real R2 regressions. Live checks verified the identity-only authorization request, preserved session/mapping, retired API responses, Timeline storage availability, and zero remaining Google tokens.

Remaining console-only cleanup: remove Drive from the Google Auth Platform consent/data-access configuration and disable unused Drive/Picker setup. No Google Cloud administration credential is connected to Journal. Application sign-in already requests only identity scopes, and the legacy grant has been revoked. The Google account owner completes the next interactive sign-in in their browser; automated checks do not impersonate a Google account.

## Product decision

Google will authenticate users into Journal and have no role in collecting or storing their data. Remove all Google Drive requirements. Finance is deprecated because the owner uses RocketMoney and does not use Journal's Finance feature. Retire Finance from the active product without deleting its stored history.

Timeline stays on the private R2 upload workflow delivered in [phase 1](TIMELINE_R2_MIGRATION.md). A possible R2-based Finance import is [parked on the roadmap](ROADMAP.md#future-finance-imports-through-r2), with no committed schedule. Phase 2 does not depend on building that replacement.

## Target behavior

| Area | Phase 2 result |
| --- | --- |
| Google login | Keep **Sign in with Google** using only `openid email profile` |
| Google Drive | No scopes, folder picker, browser token endpoint, file discovery, downloads, or background refresh |
| Google tokens | Use credentials transiently to complete sign-in; retain no Google access/refresh tokens for collection |
| Finance | Remove active settings, collection, dashboard/digest sections, and archive navigation |
| Existing Finance history | Preserve events, relationships, and disabled source metadata in the database and backups |
| Other integrations | Keep GitHub, Spotify, Steam, email, and Trello behavior unchanged |
| User identity | Keep the same Journal `User.id`, journal entries, goals, events, and R2 paths after Google reauthentication |

## Current dependencies to remove

- `src/web/server.js`: Google defaults include `drive.readonly`; authorization requests set `access_type=offline`, `prompt=consent`, and `include_granted_scopes=true`. The callback saves Google OAuth tokens and carries an older refresh token forward. `/api/google/access-token`, `/api/google/client-id`, and `/api/finance-sources` support the remaining Drive UI.
- `src/ui/src/components/Settings.jsx`: `FinanceSourcesForm`, Google Picker setup, client-ID loading, and the Finance tab require Google connection state.
- `src/ui/src/constants.js`: Google is offered as a collector connection alongside activity providers, although it should become a login method.
- `src/collector/run.js` and `src/collector/runner.js`: Finance is registered and selected through Google accounts with enabled Drive sources. Google-only login accounts can also make a user eligible for scheduled collection.
- `src/collector/sources/finance.js`: parser code and bank-specific mappings are mixed with Drive fetching, token refresh, and collection.
- `src/digest/viewModel.js`, `src/web/server.js`, `src/ui/src/components/Digest.jsx`, `src/ui/src/components/Archive.jsx`, and digest renderers: Finance can appear in daily views, archives, and outgoing digests even after collection stops.
- `prisma/schema.prisma`: `AuthIdentity` is available, but the current Google callback resolves a user using the shared email-based helper and creates a `ConnectedAccount`. Identity migration must precede token cleanup.

## Implementation sequence

### 1. Retire Finance across the product

Remove the Finance settings tab/form and its Google Picker dependencies. Remove Finance cards and links from Journal's active dashboard, browser and email digests, source filters, and archive navigation. Invalidate cached digest views containing Finance so retired sections do not linger after deployment.

Remove Finance collector registration/imports and the Finance-specific Google-account branch in the runner. Reject an explicit `COLLECTOR_SOURCE=finance` request with a clear retired-source error. A Google login by itself must not schedule activity collection; users with Timeline uploads or another active integration must remain eligible.

Retire `/api/finance-sources` and its mutations with an authenticated `410 Gone` response explaining that Finance is deprecated. Apply the same response to the old Google Picker helper endpoints. Ensure retired API GETs return JSON rather than falling through to the SPA's HTML response. An old `/archive/finance` link should show a short retirement notice without requesting Google access or exposing a broken view.

Separate reusable Finance parsers from the Drive transport if that is straightforward; otherwise keep their source as inactive legacy code referenced by the roadmap. There must be no import-time registration, timer, token refresh, or reachable Drive collector left behind. Remove dependencies used solely by the retired transport/UI after checking their other consumers.

### 2. Make Google an identity provider only

Use a fixed login scope allowlist of `openid email profile`. Remove the Drive-bearing default and reject or retire `GOOGLE_SCOPES` overrides that could reintroduce API permissions. Retain the client ID, client secret, and callback URL needed for Google login; no R2 or collector setting should depend on them.

Stop requesting offline access, forced consent on every login, and incremental aggregation of previously granted scopes. Preserve authorization-code flow, state validation, and PKCE. Add an OIDC nonce and validate the returned ID token using an established library, including issuer, audience, expiry, and nonce. Google's documentation describes these login scopes and the stable `sub` identity claim. [Google OpenID Connect documentation](https://developers.google.com/identity/openid-connect/openid-connect).

Resolve returning users by verified provider subject through `AuthIdentity`, preserving the existing `User.id`. Backfill Google identity mappings from legacy Google accounts only after checking their subject mapping and uniqueness. Handle ambiguous matches through an authenticated linking step, adding that step if needed; do not merge accounts solely because an email string matches. Test users whose email changes and users with Google as their only login method.

Do not persist new Google access tokens, refresh tokens, or raw token responses in `OAuthToken`; do not copy the old refresh token into new login responses. A short-lived token, if needed for a login-time profile request, stays on the server for that request only. Continue issuing Journal's own authenticated session after identity validation.

Keep Google visible as **Sign in with Google**. Remove its **Authorize Google** collector connection and collector-style disconnect control. If login methods are shown in Settings, distinguish them from data integrations and prevent removal of the last usable login method.

### 3. Preserve history and retire old grants

Back up the database and record pre-change counts for users, identity mappings, Finance events, and related enrichments. Disable all remaining Drive sources without deleting their rows, Finance events, or event relationships. Leave the legacy schema in place for now; dropping tables is a separate future cleanup decision.

After identity mappings work, retire legacy Google collector accounts from collection eligibility. Retain any account rows needed by disabled source foreign keys. Keep their historical scope metadata clearly historical; it must not be presented as an active grant or used to authorize collection.

Changing requested scopes and deleting local tokens do not revoke the permission previously granted at Google. Provide a controlled cutover to revoke the old grant and sign in again with only the identity scopes. Check whether other apps share the Google Cloud project before revocation: Google's revocation behavior can affect grants and tokens across clients in that project. Preserve Journal identity records and a usable sign-in path during this step. [Google token revocation documentation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).

Attempt revocation before discarding the token needed for that operation, or direct the account owner through Google's account permission controls. Record failures without logging token values and keep cleanup retryable; do not claim an old grant is gone merely because a local row was deleted. Once the old grant is retired, remove all corresponding persisted Google OAuth tokens, including old access tokens and raw token JSON. Keep other providers' tokens intact.

Update the Google consent configuration to list identity scopes only. Remove Journal's Drive API/Picker setup after checking for other applications sharing the project. Existing database backups retain historical credentials according to their retention policy; protect them and avoid restoring retired grants/tokens into active use during rollback.

### 4. Verify and deploy

Run targeted authentication, deprecation, and collector regression checks, then build the UI. Apply the backed-up identity/source migration before removing legacy login dependencies, deploy the login-only code, and verify Google sign-in interactively. Revoke legacy grants only after the new sign-in path and any shared-project impact are confirmed.

Update `.env.example`, README setup instructions, consent configuration instructions, and deployment documentation. Remove Drive setup instructions from active documentation and keep [the old Finance migration guide](FINANCE_MIGRATION.md) explicitly historical.

If rollback is needed, retain the new subject-to-user mapping and existing data. Do not automatically reactivate Drive sources, restore broad tokens, or request Drive scopes. Google login must remain usable while a deployment problem is corrected.

## Acceptance criteria

- A fresh Google login requests exactly the identity scopes and no offline/Drive permissions. A stale broad-scope environment override cannot expand the request.
- Valid Google-only users retain the same `User.id`, Timeline object key, entries, goals, and event history after reauthentication. Invalid state, nonce, issuer, audience, expired tokens, and ambiguous identity links fail safely.
- New Google logins create/update identity records without persisting Google OAuth tokens. Retired grants and local credential cleanup have explicit success/failure outcomes.
- Manual, scheduled, and explicitly scoped collection make no Google Drive or Finance requests. Identity-only users do not trigger empty collector cycles; Timeline-only users still collect normally.
- Finance settings, cards, archive navigation, and browser/email digest sections are absent. Retired routes respond predictably, including for cached clients and direct links.
- Existing Finance event/source counts and event relationships remain intact; the disabled source metadata is sufficient to map a future importer to legacy history.
- Timeline upload/overwrite/retry and other provider integrations still pass their existing checks. No Google token is exposed to the browser or logged during sign-in/cleanup.

Completion of these criteria closes phase 2. Restoring Finance is optional future work and does not reopen the Drive dependency.


## Deployment and operations

The implementation uses `src/auth/googleLogin.js` and `src/web/googleLoginRoutes.js` for fixed-scope authorization, nonce/state/PKCE handling, Google-library ID-token verification, stable identity resolution, and explicit account linking. Normal Google login never stores Google tokens. Legacy Google collector rows remain retired so their disabled source foreign keys and history stay intact.

No schema changes are required: `AuthIdentity` already exists. Back up the database, finish active collectors, and run:

```bash
npm ci
npm run db:dump
npm run google:login-migrate
npm run ui:build
npm run pm2:restart
```

The migration is transactional and repeatable. It backfills only unambiguous numeric legacy Google subjects, refuses conflicting ownership/fallback identifiers, disables Drive sources, and retires Google collection accounts. It preserves user IDs, event IDs, relationships, source rows, and inactive credentials pending grant retirement. It never changes other providers' credentials.

After checking the new login endpoint and confirming the Google Cloud project is dedicated, revoke legacy grants and remove the associated local credentials:

```bash
npm run google:retire-grants -- --confirm-project-is-dedicated
```

A failed remote revocation retains inactive credential rows for retry and is reported separately. Settings → **Login methods** also provides an explicit, same-origin cleanup action when a linked Google identity still has old credentials. Revocation does not remove the Journal identity mapping or local session. Reauthenticate through Google to receive only the new identity grant.

Update the project's Google Auth Platform data-access/consent configuration to list identity scopes only, and remove Drive API/Picker setup. This is a Google Cloud console task; the application does not have a Cloud administration credential. Keep the client ID/secret and existing authorized callback URL. `GOOGLE_SCOPES` is ignored in code; remove obsolete overrides/refresh-token settings from deployment configuration.

The Finance settings and cards are removed, historical archive links show a retirement notice, and authenticated retired APIs return `410` JSON. Finance is excluded from active event/date-range/digest queries. Digest caches use a new namespace and older cached payloads are cleared on upgrade. Inactive parsers are retained in `src/legacy/financeParsers.js`; no Drive transport or collector registration is retained.

For rollback, keep the stable identities and retired source statuses, and correct the application deployment. Reinstating old Google tokens or Drive consent is not a recovery step. Backups predate grant retirement and can contain old credential values; keep them private.

## Verification commands

```bash
npm run test:phase2
npm run test:timeline
npx prisma validate
npm run ui:build
# Explicit opt-in: temporary schemas and fixture rows only; no Google grants revoked.
PHASE2_TEST_DATABASE_URL=<test-database-url> node --test tests/phase2*.test.js
```

Login tests verify actual signed fixture tokens using Google's library and local test certificates. They cover invalid issuer/audience/signature/expiry/nonce, state and cancellation, transient credentials, linking ownership, and revocation success/failure. PostgreSQL tests cover repeatable migration, retained history/relationships, changed emails, ambiguous identities, and Google-only versus Timeline collector eligibility. HTTP tests cover retired routes, hidden credential metadata, the reduced authorization request, digest suppression, and last-login-method protection. Timeline regressions retain the real R2 upload/overwrite/worker checks in disposable test schemas/keys.
