# Approved audit remediation — 2026-09-28

The user approved all three audit remediation batches. This is an implementation
ledger, not a completion claim. Preserve the pre-existing password-eye-icon work.
No production records/provider settings have been changed. Final Google Docs QA
guide, commit/merge/push follow resolution and verification, not before.

## Batch 1 — security and financial safety

- In progress: shared profile/search visibility, suspended-account enforcement;
  revocable access-session binding; account-scoped offline wallet; narrow public
  service-worker cache; server logout integration; rate-limit response/Redis safety.
- Pending: refund lifecycle, reconciliation, original-price calculations, unsafe
  deployed provider configuration, frontend host headers, upload hardening.
- Audit correction: normal ticket-type API already forbids price/currency changes
  after issuance. The isolated price mutation probe bypassed that API. Refunds
  should nevertheless use immutable order amounts rather than live catalog data.

## Batch 2 — functional correctness

- In progress: empty successful API responses, shared attendance qualification,
  organizer decision/points/recognition transaction boundaries and replay repair.
- Pending: complete rule-tree type validation and aggregate metric integration.

## Batch 3 — feature completeness and release quality

- Pending: global/nearby search, organizer profiles, staff assignment/access,
  refunds/reconciliation UI, unpublish/cancel/revoke UI, contribution/activity
  workflows, bookmarks, profile interests/skills, discovery filters, recognition
  editing, targeted consolidation, traceability corrections and CI/browser gates.
- Final verification must include frontend build/lint/scripts, backend regression
  suites, migration safety if schemas change, browser/mobile flows, and external
  provider/deployment evidence. No production security sign-off claimed.

## Executed checks so far

- `node --test scripts/test-api-security.mjs scripts/test-service-worker.mjs
  scripts/test-offline-tickets.mjs` (frontend): 6 passed.
- First new security regression run: fixture errors because email validation
  rejects `.test` email addresses; corrected fixtures to `example.com`.
- `pytest tests/test_audit_security_regressions.py -q --tb=short`: 5 passed.
- Initial combined security/profile/refresh run: 11 existing tests passed, 4 new
  fixture errors as above. Combined rerun still required after subsequent edits.
- Changed-file Ruff passed before the attendance transaction changes; rerun needed.
- Frontend build completed successfully; performance acceptance remains outstanding
  (Mapbox chunk remains approximately 1.84 MB uncompressed).

## Continuation: upload validation and profile verification

- Implemented full JPEG/PNG/WebP verification and decoding through Pillow 12.3,
  with a 16-megapixel limit before decoding and the existing 5 MB input limit.
  Processing runs off the async request event loop. Re-encoding strips EXIF and
  trailing payloads; output remains limited to 5 MB. Animated images receive an
  explicit validation error rather than silent frame loss.
- Replaced header-only positive image fixtures with genuine PNGs, preserving
  ownership, signed delivery, replacement and deletion assertions.
- Verified interests/skills round-trip and rejection of null, empty entries and
  oversized lists without changing saved skills.
- `pytest tests/test_uploads.py tests/test_event_image_upload.py
  tests/test_profile_privacy.py -q --tb=short`: 10 passed before additional cases.
- Strengthened `pytest tests/test_profile_privacy.py -q --tb=short`: 3 passed.
  Expanded `pytest tests/test_uploads.py -q --tb=short`: 8 passed.
- Ruff passed for uploads, upload tests, profiles API and profile privacy tests.
  `git diff --check` passed (line-ending notices only). Frontend `npm run build`
  passed after profile/unpublish/ticket-state changes.
- These are local checks, not deployed/provider verification. All three batches
  remain in progress. Refund migration/reconciliation verification, remaining
  API/UI features, browser acceptance, performance and final QA guide are pending.
- Refund intents/service and migration, attendance transaction/rule validation,
  and stricter deployed provider configuration exist in the working tree; their
  presence must not be confused with final release acceptance. Preserve them.

## Interruption recovery checkpoint — 2026-09-28

- All three batches remain in progress; no publication or deployment is claimed.
- Added refund recovery UI, delegated event access and staff management, saved
  events and discovery/profile search, recognition definition maintenance and
  badge revocation UI, and contribution/activity submission/review surfaces.
- User approved contribution caps per project/cycle, adjustable by Super Admin.
  Implemented per-participant project caps, scoped authorization, durable
  submission keys, and transactional reward issuance. Historical records remain
  unassigned rather than being rewritten into a new cycle.
- Added transactional notification outbox entries for commit=False business
  operations and worker handling for external-channel delivery.
- New migrations: refund intents, bookmarks, contribution cycles/submission keys.
  Real PostgreSQL execution and populated-data rollback acceptance remain open.
- Broad backend run: 441 passed, eight failed. Corrected obsolete migration-head
  expectations, test-only throttle isolation, SMTP configuration fixture, lock
  convention coverage, and charge-webhook compatibility. Targeted rerun of all
  affected modules: 48 passed (two upstream deprecation warnings).
- Focused engagement/activity/migration run: six passed. Earlier focused refund,
  notification transaction, contribution and recognition run: 13 passed.
- Frontend lint passed. Frontend node scripts: 62 passed, two failed (oversized
  bundles and obsolete literal Verify assertion). Updated the latter to assert
  both normal verification and rejected-attendance reconsideration labels.
- Browser suite initially could not start: runner selected the stale venv rather
  than .venv, missing Google auth dependencies. Prefer .venv and support explicit
  E2E_PYTHON selection. Rerun in progress; browser acceptance is not established.
- Mapbox renderer change initially awaited approval because raster tiles change
  the provider billing basis. Approved and implemented on 2026-09-29 (see below).
  Bundle limit has not been relaxed.
- Still required: remaining security/feature negative tests, refund edge cases,
  stale-response UI protection, browser acceptance, performance, complete spec
  reconciliation, external configuration evidence and the final Google Docs QA
  guide. Do not infer release readiness from local implementation alone.

## Resumed verification and safety fixes

- Unsupported refund providers now fail before creating an intent or changing
  admission state. Focused refund/migration run: eight passed.
- Migration rollback refuses to erase submission idempotency history; populated
  activity preservation, project cap/isolation and delegated staff lifecycle
  checks: seven passed. PostgreSQL offline DDL now covers all three migrations;
  this is not evidence of real PostgreSQL execution or concurrent locking.
- Badge slug changes cannot break achievement reward references; ordinary members
  cannot edit definitions. Definition safety plus engagement tests: four passed.
- Badge revocation and its audit now commit together. Staff assignments expose
  benefit validation using the existing authorized validator. Suspended community
  assignments are excluded. Contribution UI drops outdated response results.
- Browser runner now reaches real journeys. Updated obsolete landing/sign-in,
  exact password-field, audit-details and paid-purchase selectors. Fixed the test
  provider redirect to use the frontend origin, not the API origin. Administrator
  adjustment/audit journey and paid checkout journey: two passed (53.6 seconds).
  A broader browser run is in progress; no full browser pass is claimed.
- React is independently cached: application entry about 85 KB, React vendor
  about 190 KB. Mapbox remains 1.84 MB; existing bundle threshold still fails.
- Global Ruff passed; frontend lint passed before the final explanatory legacy
  cap label update. Location integration script passed. Test traces/reports are
  ignored by Git, not included in release files.
- Browser global teardown reports a Windows temporary-database lock warning.
  It must be resolved separately; no production database is involved.

## Deployment notes

## Continuation — 2026-09-29

- Wider browser run stopped at five failures: contribution-tier labels,
  leaderboard max-entry label, workspace option ambiguity, obsolete point-source
  free-text input, and obsolete recognition editor. Three passed, 23 did not run.
- Updated tests to actual accessible controls, scoped workspace selection to its
  navigation, and seeded required platform point ceilings only in the isolated
  browser database. Browser seeding now refuses any path except repository
  `.tmp-e2e.db` before deleting a file.
- Six focused browser journeys: five passed (contribution tiers, leaderboard,
  notification rules, point rules and Super Admin project-cap adjustment); one
  recognition selector failed. Replaced the metric-label selector with its exact
  accessible combobox; rerun pending. Recognition test still exercises all four
  definitions, persistence and authenticated member 403, not a malformed-ID check.
- Reused the single-ticket cancellation service for the older cancellation path,
  locking Payment -> Order -> Tickets before recomputation, to prevent lock-order
  inversion against refunds. Free refunds audit in the same commit. Focused
  refund/lock-order/ticket-transition/payment-cancellation suite: 31 passed.
- No production database/provider operations, publication or final QA document.
  Remaining work includes the unexecuted browser journeys, real PostgreSQL
  concurrency acceptance, staged static-host security headers, Mapbox performance
  decision, final API/UI/spec reconciliation and QA guide. Existing participant
  browser test has an early-return shortcut after task submission; remove that
  shortcut and prove the complete verification/reward flow when updating it.
- Final focused recognition rerun: one passed (35.7-second journey), including
  all four definition writes, persisted reload views and authenticated participant
  denial. Corrected nested community response and allocated 60 seconds to this
  multi-account journey; assertions retained/strengthened. Together with the prior
  five passes, all six targeted admin/cycle browser journeys have passed, but the
  full browser suite has not. Existing Windows cleanup warning remains.
- `pytest tests/test_browser_seed_safety.py -q --tb=short`: one passed; an unrelated
  database sentinel survives a refused browser-seed request. Global Ruff, latest
  frontend lint and `git diff --check` passed. No live data changed.

## External deployment observations

- Read-only HEAD of https://microcbt.com during this continuation returned
  X-Content-Type-Options: nosniff, but no Content-Security-Policy,
  X-Frame-Options, Referrer-Policy, Permissions-Policy or
  Strict-Transport-Security. This is external evidence of missing frontend
  response headers, not proof about every route/CDN response. Render static-site
  response headers must be set on the frontend service, separately from API
  middleware: https://render.com/docs/static-site-headers . No live settings
  changed. Stage and exercise Google login, Mapbox, uploaded media, GPS, camera,
  payment return and PWA before enforcing CSP; do not blindly allow all origins.
- Latest complete frontend script run: 63 passed, one failed (unchanged 230 KB
  maximum chunk assertion, Mapbox chunk). No skipped tests or weakened limit.

- Deployed legacy access tokens without a session identifier will require refresh
  or sign-in. New login, registration, Google and refresh tokens are session-bound.
- Offline wallet v3 is keyed by account and deliberately does not revive the old
  unscoped cache. Users need one online wallet load after the upgrade.
- No code/credential changes may be assumed deployed from local test results.
