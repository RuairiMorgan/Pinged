# Pinged MVP development log

## 2026-10-14 — Dashboard and draft workflow

- Replaced URL/keyword-only prototype screen with responsive Apple-inspired Home, Inbox and Account navigation.
- Connected rule-based natural-language planner to a two-step review and save-draft flow.
- Source suggestions show their actual unconnected status; no fake verified source integrations.
- Added local draft persistence, editing, deletion, export and migration from the old browser schema.
- Added Node unit tests for draft creation and migration.
- Next: secure verified-source monitoring connector and scheduled backend, then persistence and notifications.

**Verification:** 10 Node tests passed locally. JSX transpilation syntax check and CSS parsing passed. A full Vite build could not run in the isolated workspace because npm dependencies were not installed. Browser interaction remains unverified.

**Launch status:** not deployed; no accounts, live monitoring or notifications.

## 2026-10-14 — Allowlisted RSS/Atom checker security pass

- Replaced URL-accepting feed checker with server-only source-ID lookup and a single configured, unverified BBC RSS URL.
- Enforced HTTPS, rejected redirects and credentials, required RSS/Atom XML MIME types, limited streamed responses to 1 MB, capped parsed entries at 250, and validated keywords.
- Added source-scoped stable IDs, within-batch deduplication, seen-ID filtering, safe article URL handling and explicit successful-check metadata. Failures throw instead of appearing as zero discoveries.
- Added six mock-HTTP Node tests for allowlist/SSRF boundary, request options, RSS/Atom parsing, deduplication and error/size limits.

**Verification:** six new tests passed using Node.js 22.16.0 (`node --test tests/monitor.test.mjs`) in an isolated local test directory. The previous ten frontend/planner tests were not rerun in this pass. No live network feed, full Vite build, or browser workflow was verified.

**Remaining blockers:** source is not live-verified; no DNS/IP egress filtering, scheduler, persistent seen IDs, UI/backend bridge or notifications. No deployment.

## 2026-10-14 — Durable single-process polling prototype

- Added `FilePollStore` for atomic local JSON state writes, serialized in-process transactions and fail-closed corrupt-state handling.
- Added `pollAlert` that accepts only allowlisted source IDs, retains discoveries and deduplicates across process restarts, preserves historical inbox entries on check failure and records truthful last-check statuses.
- Bounded retained seen IDs (2,000) and inbox entries (100), rejected unsafe alert IDs and configuration mutation under the same alert ID.
- Added five isolated mocked-checker tests; `data/` is gitignored.

**Verification:** five new tests passed under Node.js 22.16.0 in an isolated directory with an injected checker and a stub import for `server/monitor.mjs`. Existing repository tests, full Vite build, live feed requests and browser checks were **not** rerun in this pass.

**Limitations:** single process only; no scheduler, source verification, IP/DNS egress controls, authenticated API, UI wiring, cloud persistence or notifications. No public deployment.

## 2026-10-14 — Pinned HTTPS feed transport security increment

- Added `server/safeFeedFetch.mjs` as the default transport for allowlisted feed checks, pinning DNS-validated public IPv4 addresses to the HTTPS socket while preserving original-host TLS verification.
- Rejected unsafe/reserved/mixed DNS answers, literal IP hostnames, non-HTTPS URLs, credentials, nonstandard ports, fragments and redirects. IPv6-only sources fail closed; the request abort signal also covers DNS resolution.
- Added six focused transport tests for IP filtering, DNS failure, request policy, pinned lookup, redirects and abort behavior.

**Verification:** six new Node 22.16.0 tests passed locally (`node --test tests/safeFeedFetch.test.mjs`); initial test assertion/fixture failures were corrected before commit. The full repository test suite, Vite build, live HTTPS feed availability and browser experience were not verified in this run.

**Remaining blockers:** live source verification, infrastructure egress rules, authenticated API, scheduler, draft-to-monitor activation, notifications and end-to-end QA. No deployment.

## 2026-10-14 — Opt-in scheduler prototype

Added bounded, operator-configured polling scheduler with explicit start/stop, 15-minute minimum interval, no overlapping runs and exponential error backoff. Six isolated Node.js tests passed using mocked pollers and fake clocks. No real feed, full build or browser testing was performed. Scheduler is not running, is not connected to the UI, and keeps timing state in memory. Next: verify source availability, add authenticated backend and durable scheduling.

## 2026-10-15 — Feed envelope validator staged

Added `server/feedEnvelope.mjs`, a conservative RSS 2.0 / Atom envelope validator, with five isolated Node tests. It recognizes expected feed shapes and rejects mislabeled HTML, XML declarations for DTD/entities, and unbalanced item/entry tags. **This is a staged utility, not yet integrated into `checkFeed`**: the existing monitoring behavior is unchanged. The connector blocked writing the modified `server/monitor.mjs`, so the integration was intentionally not claimed. The validator is not a standards-compliant XML parser.

**Verification:** five isolated Node.js 22.16.0 unit tests passed; module syntax check passed. No live source request, complete repository test suite, Vite build, browser QA, or deployment was performed. Next: integrate the validator, rerun the entire monitoring suite, verify the configured feed live, and connect scheduler persistence.


## 2026-10-15 — Integrate conservative feed envelope validation

- Wired `validateFeedEnvelope(xml)` into `checkFeed` after the bounded body read and before item extraction.
- Added a checker-level regression test to reject HTML disguised as XML, unbalanced item tags and DTD/entity declarations rather than returning a successful empty discovery list.
- Preserved existing allowlist, HTTPS transport, persistence and scheduler behavior. No monitoring service was started.

**Verification:** Node.js 22.16.0 syntax checks passed for the integrated checker and validator in an isolated local reproduction. Four focused Node tests passed using injected RSS/Atom responses, including malformed-envelope rejection. The isolated reproduction used a stub HTTPS transport and was manually reconstructed from the committed source; it is **not** a complete repository checkout or proof that the committed GitHub test suite passes. The previous five validator unit tests passed in the preceding run. The complete repository suite, Vite build, browser QA and live feed availability remain unverified. Next: execute all Node tests in a local checkout, verify an approved live feed, then wire scheduler results to an authenticated backend.

## 2026-10-15 — Consolidated local monitoring/dashboard path

Branch `mvp-connected-dashboard-20261015` starts from the full feed-envelope branch, preserving that dashboard and all server security work. Main's three-active-Ping requirement is implemented transactionally in the new service rather than copying its older URL-only UI.

- Recovered product decisions in `docs/product-decisions.md`, including free 3 active / 3 sources, unlimited saved ideas, silent/push choice, no advertising, restrained Pro, optional reviewable learning and accepted experience backlog.
- Added loopback-only HTTP API and dashboard integration: explicit exact-keyword setup, persistent active Pings, pause/resume/remove, truthful source health, silent inbox folders, saved discoveries and useful/not-useful feedback. Saved-idea setup preserves the original request and asks for exact RSS matching criteria; unsupported filters are disclosed.
- Enforced active limits in serialized storage transactions (including concurrent creates and resume), source allowlist and unavailable-delivery rejection. No arbitrary URL fetching endpoint.
- Durable due times and exponential backoff survive restart; checks do not hold the store transaction during network I/O, and pause/delete during a fetch discards that arrival. Local retention is bounded and disclosed.
- Preserved minimal teal design and approved headline. Added lockfile for reproducible dependency installation.

**Verification:** complete checkout test suite passes (46 tests), including real loopback HTTP API integration, restart deduplication, concurrency/limit enforcement, pause during fetch, failure/backoff persistence and HTTP → actual RSS parser → persistent inbox with injected feed bytes. `npm run build` passes with Vite 5.4.21. `git diff --check` passes. A real BBC feed attempt failed at DNS (`queryA ECONNREFUSED feeds.bbci.co.uk`), so source availability remains unverified. Browser visual/interaction QA was not available; no public deployment, production accounts, push or email delivered.

**Next:** verify the source and UI in a permitted runtime, add production account-isolated database storage/job scheduling and genuine push/email, integrate supported marketplace/source APIs, complete remaining accepted experience controls and deployment QA. Do not present the local service as a finished MVP.

### Stable MVP progress rubric

Estimate progress against these release outcomes; preserve weights between updates. Percentages reflect acceptance evidence, not files or commits. Initial estimate for this increment: **30%**, with substantial uncertainty until live/browser testing.

| Outcome | Weight | Evidence credit |
| --- | ---: | ---: |
| Responsive approved dashboard and creation/review experience | 15 | 10 |
| Supported-source coverage and exact verified matching | 15 | 3 |
| Persistent scheduling, deduplication, pause and recovery | 15 | 10 |
| Accounts, user isolation and production data controls | 15 | 0 |
| Inbox, folders and genuine notification delivery | 15 | 5 |
| Free/Pro entitlements and restrained upgrade experience | 10 | 2 |
| Suggestions, preference controls and agreed discovery experience | 5 | 0 |
| Live/browser QA, deployment and operational readiness | 10 | 0 |
| Total | 100 | 30 |

## 2026-10-15 — Activation race safety

- Fixed a pause → resume race: a check started before pausing can no longer write stale discoveries or failure/backoff metadata into a newly resumed Ping. Each enable-state transition increments an activation revision, checked before applying network results.
- Added `tests/activationRevision.test.mjs` covering an in-flight result returned after pause/resume.
- **Verification:** GitHub accepted the code and test commits. The new test and full suite have **not** been executed in this run; build, live feeds, browser QA and deployment remain unverified here. The previous verified 46-test/build result belongs to the preceding increment.
- **Progress rubric:** unchanged at **30% estimated** until the regression test and full suite are run; this is a safety fix, not a newly satisfied release gate.
- Next: run full suite/build in a checkout, verify feed reachability and browser interaction, then implement authenticated account isolation and genuine notifications.

## 2026-10-15 — Verified active-Ping editing

- Added dashboard editing for an active or paused Ping's description, exact phrase, source and folder, backed by a dedicated `PUT /api/pings/:id` route and transactional service update.
- Monitoring changes invalidate in-flight results from the previous criteria, clear obsolete source health, reset failure backoff and make an enabled Ping due immediately. Existing inbox history is retained.
- Added service/API regression coverage for persistence and the edit-during-fetch race.

**Verification:** the complete repository suite passes with **48 tests** on Node.js 22, including the previously unexecuted activation-revision test and the new edit path. `npm run build` passes with Vite 5.4.21 and `git diff --check` passes. Live feed availability, browser visual/interaction QA, production accounts, genuine push/email and deployment remain unverified.

**Progress rubric:** **31% estimated**. Dashboard/creation-review evidence increases from 10/15 to 11/15 because a running Ping can now be edited through the UI/API with persisted, race-safe monitoring criteria. No credit changed for accounts, live sources, genuine notifications or deployment.

Next: add authenticated account isolation, then genuine notification delivery and live/browser QA.

## 2026-10-15 — Opt-in local accounts and isolated workspaces

- Added local username/password registration, sign-in and sign-out. Passwords use salted scrypt derivation; only hashes of random session tokens are stored. Sessions expire after seven days, survive restart and are revoked on sign-out. Cookies are HttpOnly and SameSite=Strict on the existing loopback-only server.
- Authenticated API requests resolve the account from the session, never a client-supplied account ID. Each account has its own store, active-Ping allowance, inbox and scheduled monitoring. Unauthenticated reads/writes return 401; another account's Ping IDs return 404 for edit, pause, delete and feedback.
- Added sign-in/create-account screens, sign-out in Account, session-expiry handling and account-scoped browser draft keys. Existing single-owner preview data is left in its original workspace and is not silently imported into a new account.
- Added bounded password-work concurrency and sign-in/registration throttling. This remains an explicitly enabled **local, single-process preview**, not production authentication: no recovery, verified email, hosted database, distributed rate limiting, HTTPS hosting or public deployment.

**Verification:** all **53 Node tests pass**, including real HTTP registration/session cookies, unauthenticated denial, cross-account reads/mutations, independent slot limits, scheduler/inbox persistence, restart, password/token-at-rest checks, logout and expiry. Vite production build and `git diff --check` pass. Browser QA was attempted, but no Chromium executable was installed and browser downloads returned invalid archives; therefore the React account flow remains **browser-unverified**. RSS responses in these tests are mocked; no live source or real notification success is claimed.

**Progress rubric:** **35% estimated**: accounts/isolation evidence receives 4/15 for the verified local path (previously 0/15); other credits stay unchanged, including live/browser QA at 0/10. Production accounts remain a release gate.

Next: run browser QA in a browser-capable runtime, move isolated storage/session handling to production infrastructure, verify a real source, implement genuine chosen notification delivery and complete release testing.

## 2026-10-15 — Configurable Web Push path and account-switch protection

- Added optional per-Ping push delivery alongside the default silent inbox. Push is gated on operator VAPID configuration, account mode, an explicit browser-permission action and a saved device subscription; unavailable push cannot be selected as if connected.
- Added `web-push` for actual encrypted/VAPID-authenticated request generation, using a custom HTTPS transport with exact provider hosts, public DNS pinning, original-host TLS, a ten-second deadline and no redirects. No VAPID keys were generated/activated, no real provider was contacted and no notification was delivered to a real device.
- New inbox discoveries and push events persist in one transaction. The outbox survives restart, has bounded retry/backoff, removes retired endpoints and cancels stale events after pause, deletion, edits, silent preference, disconnect or session expiry. Inbox data survives failed notification delivery. Provider acceptance is explicitly distinct from confirmed device display.
- Added a service worker with generic lock-screen text, current-account checks and same-origin inbox navigation. It does not cache private pages. Signed-out, stale-account and offline events are suppressed rather than showing another account's notification.
- Added browser subscription controls, push status and safe account switching across tabs. Dashboard mutations and sign-out from stale account views are rejected by the server; cross-tab session changes refresh the mounted workspace.
- Resource bounds: five devices per account, 900 pending events plus 100 terminal history records, 24-hour job expiry, five send attempts and 20 sends per tick. Queue overflow is reported without evicting pending jobs or rolling back inbox discoveries. In-flight provider requests cannot be recalled; crash recovery uses at-least-once delivery and stable browser tags.

**Verification:** 11 new focused tests pass: silent/push opt-in and deduplication; durable retries/restart; permanent/retired endpoint failures; cancellation after pause/delete/edit/silent/disconnect; lease recovery; subscription/provider/key validation; real encryption and pinned request construction; real HTTP registration → subscription → Ping creation → actual RSS parser → inbox/outbox → injected provider acceptance; session/account ownership and expiry; stale-tab mutation/logout rejection; isolated worker privacy/navigation; retry exhaustion and queue bounds. Feed/provider network responses are injected. Complete-suite/build results are recorded at the final checkpoint below. Real browser subscription, live provider acceptance, device display, live RSS and hosted deployment remain unverified.

**Progress rubric:** **37% estimated**. Inbox/notification evidence increases from 5/15 to 7/15 for the tested durable/configurable path. Accounts/isolation stays at 4/15, dashboard at 11/15, sources at 3/15, persistence at 10/15, entitlements at 2/10, suggestions at 0/5 and live/browser/deployment at 0/10. No credit is assigned for a real push delivery or deployed production service.

**Final checkpoint verification:** the complete **64-test** Node suite passes, `npm run build` passes with Vite 5.4.21, and `git diff --check` passes. Tests ran on Node.js 24.19.0. No browser, live feed or actual push-provider/device success is claimed. Estimated release completion remains **37%**.

## 2026-10-15 — Private, reviewable interest learning controls

- Added opt-in interest learning driven only by explicit Useful / Not useful discovery feedback. Learning is off by default and never modifies a Ping's request, exact keyword, sources, folder or delivery.
- Added an account screen that shows the complete learned profile as useful/not-useful counts by keyword, folder and source, with controls to disable learning or erase it completely.
- Added account-scoped API controls and persisted profiles. Separate accounts cannot read or alter one another's learning preferences.
- The UI explicitly states that new suggested Pings will still require approval. No automatic Ping creation or criteria mutation was added.

**Verification:** the complete **65-test** Node suite passes, including opt-in behavior, feedback replacement, criteria immutability, reset and HTTP account isolation. `npm run build` passes with Vite 5.4.21 and `git diff --check` passes. Browser interaction, live sources, actual push delivery and deployment remain unverified.

**Progress rubric:** **39% estimated**. Suggestions/preference-controls evidence increases from 0/5 to 2/5 for the persisted, account-isolated review/reset path. No credit is claimed for generated suggestions because that feature is not implemented; all other rubric values remain unchanged.

Next: generate conservative reviewable suggestions without activating them, then verify the complete experience in a real browser and live-source environment.

## 2026-10-15 — Evidence-based suggestions with explicit approval

- Added conservative suggestion generation from repeated terms across at least two discoveries the user explicitly marked Useful. Existing Ping keywords, common filler words and one-off signals are excluded.
- Suggestions explain their evidence, are capped at five, and can be dismissed persistently. Dismissal and suggestion data remain account-scoped.
- Choosing Review idea only copies the proposed request into the existing review flow. It does not save, activate, change or consume an active-Ping slot; the user must still review sources and explicitly save or start it.
- No external AI, paid integration or unverified related-interest claim was introduced.

**Verification:** the complete **66-test** Node suite passes, including repeated-evidence thresholds, dismissal persistence, unchanged existing criteria and no automatic Ping creation. `npm run build` passes with Vite 5.4.21 and `git diff --check` passes. Browser interaction, live sources, actual device notification delivery and deployment remain unverified.

**Progress rubric:** **41% estimated**. Suggestions/preference-controls evidence increases from 2/5 to 4/5 for the generated, explainable, dismissible and approval-gated flow. No other rubric credit changes.

Next: prioritize real browser/live-source verification, production account infrastructure and deployed end-to-end QA.

## 2026-10-15 — Complete private account-data export

- Replaced the browser-drafts-only export with one JSON export containing active and paused Pings, exact criteria, source-check history, inbox discoveries, explicit feedback, learning preferences and browser-local saved ideas.
- The authenticated endpoint resolves the workspace from the server session and preserves account isolation. Cross-account export coverage verifies that one account cannot receive another account's Pings or inbox.
- Credentials, sessions, push subscriptions/endpoints, delivery jobs, deduplication history, activation revisions, failure counters and scheduler due times are deliberately excluded. Exporting does not mutate or pause monitoring.
- Updated the Account screen and privacy documentation to describe precisely what is and is not included.

**Verification:** the focused account/service suite passes with **16 tests**. The complete **67-test** Node suite passes, `npm run build` passes with Vite 5.4.21, and `git diff --check` passes. The hosted browser could not reach the loopback preview and timed out, so no browser interaction or visual QA is claimed. Live RSS, actual device notification display and deployment also remain unverified.

**Progress rubric:** **42% estimated**. Accounts, user isolation and production data controls increase from 4/15 to 5/15 for a tested, account-isolated user-data export. This remains local JSON storage and is not credited as production account infrastructure. All other rubric credits are unchanged, including live/browser/deployment at 0/10.

Next: browser QA in a runtime that can reach the preview, live supported-source verification, production account/storage/job infrastructure and real device-notification testing.

## 2026-12-19 — eBay-only vertical slice

Recovered and hash-verified all 44 files at parent `9691dffd` despite directory
retrieval failures in the scheduled runs. Replaced the old RSS-oriented planner
and activation/editing form with one eBay-specific review flow. Persisted typed
marketplace/currency, minimum/maximum listing price, buying option, item-country
and condition filters through the HTTP service, account mode, Browse client,
restart and export. Legacy RSS Pings retain history but stop polling; old
notification jobs fail their activation revision check.

The monitor scans up to 250 newly listed results across five bounded pages,
silently baselines each new or changed/resumed Ping, rejects known older
timestamps and out-of-range prices, and fails the entire check if a page fails.
The scan cap and missing-timestamp limitations are disclosed. Grade/year remain
unverified query terms. No paid or public services were enabled.

Verification: 81 Node tests passed, including HTTP → real adapter with mocked
eBay network → durable state → baseline → later match → deduplication → filter
edit. The Vite production build passed. Local Chromium UI automation was
attempted but the browser executable was missing; browser/device QA remains
unverified. A manual read-only operator probe (`npm run verify:ebay`) provides
a direct next gate; live credentials are not present in this execution
environment. Actual eBay API access and actual browser push remain unverified.

Next: run the authorized live probe, confirm Browse filters with production
responses and API quota, finish real browser/device acceptance, then prepare
production hosting and account/storage/scheduler architecture. Preserve the
original branches and current live V30 deployment.

### Follow-up browser verification

GitHub Actions run #4 succeeded on `9c9bb6ef`. Installed a standalone headless
Chromium in a temporary directory (no project dependency or paid service).
The isolated local browser smoke test passed: desktop natural-language review
populates price/Buy It Now/item-country filters; create, edit, reload,
pause/resume, and mobile save-draft all work. The 390px viewport had no
horizontal overflow and the tested flow produced no page errors. The repeatable
script is `scripts/browser-smoke.py`. This does not verify every mobile device,
screen reader, real provider API response or push notification display.

### 2026-12-19 — Polling resilience and private-beta acceptance sprint

Verified the full 48-file working snapshot against branch head `2b9e31db`,
then implemented shared operator-configured request budgets (default local
caps of 1,000/24h and 30/min, not provider quotas). OAuth, Browse and retry
requests are counted before network access in a durable, process-shared ledger.
Provider 429/503 responses set a shared persisted cooldown respecting valid
Retry-After values; blocked checks are marked deferred, not successful or
empty, and do not mutate baselines or discoveries. Previously successful check
timestamps remain available after failures. Local single-writer storage remains
a limitation; distributed quota coordination is a production gate.

The account scheduler now coalesces overlapping ticks and rotates the leading
account on real work; Pings are checked oldest-due-first. The default 15-minute
cadence is unchanged, but the operator can explicitly configure 1–60 minutes
subject to the confirmed provider quota and local budget. No polling schedule
was accelerated against live eBay and no API calls were made with real keys.

Incomplete or malformed pages fail the whole scan. Listings without verified
creation timestamps are skipped after the initial baseline to avoid falsely
alerting on old inventory; the dashboard reports those omissions and scan
limits. Partial throttled scans never establish a baseline. Restart, filter
changes, account isolation and backlog preservation are covered. The existing
2,000-ID retention and 250-listing scan cap remain limits.

**Verification:** all **91 Node tests** passed, production Vite build passed,
and `git diff --check` passed. Real headless Chromium desktop/mobile smoke test
passed with a simulated rate-limit status, edited/reloaded filters, pause/resume,
and a saved idea; no page errors or mobile horizontal overflow. New real HTTP
account → mocked eBay Browse → silent baseline → subsequent listing → durable
outbox → actual encrypted VAPID request with injected provider transport test
proves deduplication and push retry independent of eBay fetches. This is not
an actual provider or device delivery. The credential-free probe safely
reported missing keys and made no provider request.

See `docs/ebay-private-beta.md` for explicit live verification and launch
acceptance steps. Next gates: operator-authorized eBay production access and
quota, actual listing/price/coverage acceptance, optional actual push display,
then approval for production storage/auth/hosting infrastructure. No public
deployment, paid service, or changes to the original branch or V30.

### 2026-12-19 — Monitoring health, retention and discovery accuracy

Starting at verified branch head `b2fedeab`, added a real in-flight check
state tied to the current activation revision, the last successful scan and
coverage totals, next eligible check time, explicit baseline state, and concise
scan-limit/missing-date/price-skip warnings. Previous coverage is preserved
when a check fails or is deferred; it is never presented as fresh. Creation
timestamps in the future are treated as unreliable after baseline. Dashboard
refreshes are sequenced so late responses cannot overwrite newer state;
a successful mutation is not reclassified as failed if dashboard refresh fails.

Each Ping now retains its latest 100 unsaved discoveries **plus up to 100 saved**
discoveries. Saving beyond that cap returns a clear error rather than silently
evicting a saved item. Batch results preserve source ordering. New discoveries
retain their original matched keyword and eBay criteria, so later edits cannot
mislabel old discoveries. Earlier historical records without provenance are
explicitly marked as such.

Persisted date evidence for the bounded 2,000-ID cache allows a conservative
deduplication floor to advance when dated IDs are evicted. An evicted listing
cannot become a new alert merely by reappearing in search results. The floor
survives restart but resets with a new baseline. On dense searches it can omit
delayed older results; the dashboard warns about this trade-off. Undated
historical records or listings evicted before this change cannot be reconstructed.
The existing 250-listing scan cap remains.

**Verification:** 96 Node tests passed, production Vite build passed, and
`git diff --check` passed. Added tests using mocked eBay results for preserved
last-success coverage after deferral/restart, truthful in-flight status and
stale-criteria rejection, future/undated timestamps, 2,250 dense results with
cache eviction and restart, saved-item retention/cap, and historical discovery
criteria. Real Chromium desktop/mobile smoke passed with both an injected rate
limit and a later successful silent baseline with visible scan coverage.
No real eBay credential, provider acceptance, device notification or
production deployment is claimed. No spending or changes to V30.

The recurring development task remains active until the owner says stop.
Next: user-visible listing quality and responsive/accessibility refinements,
test hardening, and operational gates in the private beta runbook.

### 2026-12-19 — Free-only product and duplicate-scan efficiency

Starting from verified branch head `3fa2959f` (all 54 tracked local files
matched its Git blob hashes; preceding CI run 50413193178 passed), reconciled
the product contract with Ruairi's free-only decision. Removed the obsolete
nonfunctional Pro planner tier, clarified a uniform provisional three-active-
Ping beta limit, and kept search, inbox and optional push free. Referral
monetization is evaluation only, with no live links, enrollment or billing.

Implemented a bounded, process-local pool for identical keyword and normalized
provider-filter scans. A complete bounded scan can be shared within 30
seconds of its request start; the pool holds at most 32 entries, expires them
automatically, and discards failures/partial scans. Distinct marketplace,
price, condition, item-country, buying option or keyword queries cannot share
results. Each Ping independently applies its baseline, date cutoff, seen
IDs, price checks, inbox and push decision. No account data is pooled.
Check status represents local processing of provider results; a shared scan
can be slightly older than the local check. The operator must confirm
authorized provider terms before setting `PINGED_EBAY_SHARE_SCANS=1`;
sharing is disabled by default. Real savings depend on overlapping searches.

**Verification:** 102 Node tests, locked npm install, Vite production build,
desktop/mobile Chromium smoke (including free status and active-slot counter),
and diff check passed. Mocked Browse through the actual client and local
quota ledger showed three identical two-page scans consumed two Browse
requests plus one token request instead of six Browse requests plus one
token request. A two-account integration test confirms independent baselines,
discoveries and saved state. Tests also verify distinct filters, concurrency,
expiry, bounded retention, and rejection of a failed second page. No real
provider access, device push, affiliate enrollment, public deployment or costs
were incurred. Existing V30 and original branches remain unchanged.

Next: reduce false positives and improve collector-specific search review;
measure authorized provider quota and costs before increasing fair-use capacity.

### 2026-12-20 — Collector request review and safe unsupported constraints

Started from branch head `db4fc143` (55 verified local blob hashes; CI run
50424464721 passed). Introduced a small shared, rule-based request reviewer
for common grading population/low-pop and delivery/landed-budget phrases.
A population count cannot become a listing price in the recognized cases.
When delivery-related language is present, proposed price bounds are withheld:
the user may choose an explicit listing-price bound, after reviewing the
keywords and marketplace. Shipping destinations must not be treated as item
locations. Unknown wording may remain in the proposed keywords and requires
manual review; this is not general natural-language intelligence or a
grading/landed-cost integration.

Review warnings appear in the draft, setup form, active Ping and discovery
history. Activation and edit require a checked acknowledgment; the server
independently derives the limitation codes from the request and rejects
unacknowledged requests even if submitted outside the UI. Older matching
unreviewed Pings pause before provider checks or queued push delivery and
retain history. Editing rebuilds the proposed filters for that migration;
resume is explicit and creates a silent baseline. Saved ideas are reparsed
with the current planner at setup. New discoveries retain the original
request and limitation codes even after criteria edits. Mobile capacity
counter is now visible.

**Verification:** locked npm install, 110 Node tests, Vite production build,
desktop/mobile Chromium smoke, and diff check passed. Tests cover explicit
population counts and adjectives, ambiguous count wording, combined
population/delivery requests, delivery budget and destination, ordinary
product names, actual HTTP validation and acknowledgment, migration pause/
resume, persistence of original discovery limitations, and mobile confirmation
before start and edit. Provider responses are mocked. No live eBay access,
device delivery, public deployment, referral activation or spending; V30 and
original branches unchanged. Population, delivery availability, tax, shipping
price, grade and authenticity remain unverified.

Next: verify CI and improve evidence-based local filtering of explicit
provider fields, then inbox navigation and private-beta operational readiness.

### 2026-12-20 — Search-first interface (owner design A)

Started from verified branch head `7791d46e` (57 matching blob hashes;
CI run 50569447318 passed). Home now opens directly into a search card:
eBay keywords, marketplace, buying option, min/max listing price, item
location and notification delivery, with optional condition IDs, folder
and original request under More filters. Start Ping explicitly activates
monitoring; Save search keeps exact editable criteria locally, without
using an active slot. Reopening a manual draft preserves the entered
keyword and normalized filters, while the optional natural-language helper
continues to propose a reviewed search. The server and browser derive
recognized unsupported-requirement notices from both original request and
actual search keywords; manually entered keywords cannot bypass review.
No paid features; the three-active-Ping beta capacity remains provisional.

**Verification:** locked npm install, all 113 Node tests, Vite production
build, Chromium desktop/mobile smoke and diff check passed. The smoke test
starts with direct filters, saves/reopens them after refresh, creates and
edits a Ping, exercises rate-limit and successful coverage status, pause/
resume, draft creation and acknowledgment of complex collector requests.
The browser test uses simulated provider data; actual eBay authorization,
live discoveries and device delivery remain unverified. No public deployment,
credential changes, referral activation or spending; original/V30 unchanged.

Next: improve inbox search/sort and listing evidence matching; prepare
authorized provider and device acceptance, then evaluate affordable hosted
private beta infrastructure without compromising free access.


### 2026-12-20 — Evidence-checked listing filters and searchable inbox

Started from verified branch head `dc648837` (57 matching local blob
hashes, latest GitHub Actions successful). eBay's documented default is
Buy It Now; corrected the misleading Any label without silently broadening
existing filters. Added an explicit Buy It Now + auction selection plus the
documented lower-bound-only price syntax. Browse summary buying options,
condition ID and item-location country are normalized and checked locally
when explicitly selected. A listing with unknown evidence or conflicting
fields is skipped; counters distinguish those cases and survive later
deferrals. Price validation also rejects blank, negative or nondecimal
amounts. Captured listing evidence remains in the discovery after criteria
changes. It is not independently authenticated, and auction prices may
change. No extra provider calls. Relevant official reference:
https://www.developer.ebay.com/api-docs/buy/ref-buy-browse-filters.html

Inbox now has local multi-term text search, exact folder selection (including
a folder literally named All), saved-only filtering, newest/oldest discovery
sort, result count, clear/reset, distinct empty-filter state, and batches
of 30. Discovery cards show evidence at discovery, not current facts.
All features remain free; original branches and V30 unchanged.

**Verification:** 119 Node tests, Vite build, desktop/mobile Chromium
smoke including 33 simulated inbox entries, filtering combinations, save
persistence, show more and no overflow/page errors. Actual HTTP test
exercises mismatched country, buying option, missing condition, over-price
and successful discovery; only exact evidenced matches enter the inbox.
No real eBay calls, device delivery, public hosting, affiliate changes
or spending. The private beta still requires authorized production API
verification, actual newer listing discovery and device acceptance.

Next: strengthen deployment readiness and precise matching, evaluate real
API access with the owner, and review accessibility/operational safeguards.

### 2026-12-21 — Local writer safety and resilient Browse response handling

Started from verified branch head `d8f31175`: all 59 local tracked files
matched the GitHub tree blob hashes, and preceding CI run 50571298010 passed.
The local server and authorized live probe now acquire the same exclusive
`data/.pinged-writer.lock` before accessing their shared durable state or
making requests. Ownership lasts until process exit. A second writer fails
closed; abrupt process termination leaves a lock requiring manual,
verified stopped-process recovery. The quota ledger and discoveries are not
reset; lock replacement is guarded. This protects supported CLI entrypoints
using the same local data directory, not arbitrary writers, separate
directories, distributed jobs, or multiple hosts.

Bounded eBay JSON reads to 64 KiB for OAuth and 4 MiB for Browse, counting
actual decoded bytes and cancelling oversized streams. Invalid UTF-8/JSON,
oversized required listing fields and an unexpectedly short page (including
a nonempty terminal page) fail the check rather than setting a silent
baseline. Listing creation times must be unambiguous calendar timestamps
with timezone evidence, normalized to UTC. Unbounded searches retain
otherwise valid matches but omit malformed or missing price/currency pairs
and label them unavailable at discovery. No additional provider requests.
The conservative limits and strict pagination must still be verified with
real eBay responses; changing listing totals may cause safe deferrals/errors
rather than partial success.

**Verification:** all 132 Node tests passed, Vite production build passed,
and diff check passed. New tests exercise concurrent command refusal before
network access, normal exit and crash lock behavior, quota preservation,
replacement lock safety, malformed/oversized provider data, incomplete
terminal pages, date/price evidence, and actual adapter -> failed baseline
-> recovered baseline -> later discovery using simulated provider responses.
An offline fresh npm install could not retrieve a missing cached package;
reused the prior installed dependency tree (79 installed package lock
entries verified to match version and integrity metadata; npm ls passed).
The latest browser rerun could not launch because the Chromium executable
is absent in this environment; the preceding checkpoint's desktop/mobile
smoke result remains the last valid browser evidence. No real keys, live
eBay requests, device notifications, hosting, paid services or deployment.
Original branches and V30 remain unchanged.

Next: rerun CI and Chromium on this revision; arrange owner-authorized live
Browse probe, real new-listing acceptance and optional device push, then
plan production persistence/authentication and private hosting.

### 2026-12-21 — Optional private title matching for precise collector searches

Started from authenticated GitHub head `78cd2e48` (all 61 local file blob
hashes matched, previous CI run 50753916189 passed). Added optional
Title must include / Title must exclude under More filters. All required
phrases must appear and no excluded phrase may appear as contiguous whole
words in the normalized listing title. Unicode normalization, case folding,
and punctuation-separated words handle e.g. PSA-10 versus PSA 10 without
matching PSA 100. Canonical ordering/deduplication prevents a no-op edit
from resetting the baseline. Contradictory, missing, oversized, and
punctuation-only phrases are rejected. Both fields support up to eight
phrases, each at most 80 characters. Matching is literal title evidence only;
it is not verified authenticity, grade, language, population, or a match
against the full listing description or translations. Tight phrases can
exclude relevant results.

The local rules survive saved draft reload, account persistence, edits,
restart and export; each discovery retains the historical rules. Actual
changes restart the silent baseline while preserving previous discoveries.
The monitoring panel shows an otherwise-eligible title skip count from
the last successful scan. Rules never enter the provider request or
shared scan key/results; Pings with identical provider filters but different
local title rules can share the underlying scan, then match independently.
No additional eBay calls or paid feature.

**Verification:** 137 Node tests pass, production Vite build passes and
diff check passes. New tests verify normalized matching, whole-word
boundaries, negative terms and contradictory input, independent local
filters on a shared scan with no extra provider requests, and real local
HTTP -> simulated Browse -> silent baseline -> new title matches -> edit
-> historical/current criteria and export. Saved-search tests cover
title-rule round-trip. Existing dependencies were reused with all 79
installed version/integrity metadata entries matching the lockfile.
Extended browser smoke script covers title rule save/reload, editing and
390px mobile visibility. Python syntax check passed; the system Chromium
wrapper has no underlying executable and Playwright Chromium is absent,
so browser execution remains unverified on this revision. Live provider,
push, hosting and required owner authorization remain unverified. No
public deployment or spending; original branches and V30 unchanged.

Next: obtain a usable Chromium runtime, rerun smoke tests and new CI,
improve beta setup and operational recovery/persistence, and verify real
eBay access when the owner authorizes the production application.

### 2026-12-21 — Offline private-beta readiness and push keypair validation

Started from committed title-filter revision `6732cde7`; CI run
50756983248 passed. Added `npm run doctor` with optional
`--require-live`. The read-only preflight distinguishes local startup
prerequisites from prerequisites for the explicitly authorized live probe.
Checks Node/dependency resolution, built index presence (not freshness),
data directory access and lock presence (no lock acquisition/removal),
operator budgets/polling, flag syntax, eBay credential presence and
optional VAPID configuration. Exit status reflects the selected
prerequisites, never provider access. It never reads account or quota
contents, writes state, opens a network connection, starts the service,
or outputs secret values/contact subjects. A missing credential remains
missing and a present key is unverified. This is not a port reservation,
storage-integrity check, hosted beta, or provider approval.

Shared numeric quota and poll validation with production CLI entrypoints
to avoid divergent preflight bounds. Validate the actual VAPID P-256
public/private keypair by deriving its public key locally; malformed,
noncanonical or mismatched keys and invalid contact subjects fail with
a sanitized message before signing/advertising push capability.
Provider/device acceptance still requires authorized real testing.

**Verification:** 143 Node tests, Vite build, and diff check passed on
Node 24 with the verified installed dependency tree. Six new targeted
tests exercise local vs live preflight status, missing build, invalid
settings, lock/quota preservation, non-directory/broken symlink data
paths, mismatched push keys, credential/contact redaction, and CLI
exit status without network/data writes. Ran the offline doctor in
the workspace: local prerequisites met, live-probe prerequisites not
met (eBay credentials missing), push disabled. Title-filter browser
smoke remains pending because Chromium is unavailable; no browser
or real provider or device acceptance is claimed. Original branches
and V30 preserved; no new spending, live calls, or deployment.

Next: run the new CI checkpoint, obtain authorized production Browse
access and device acceptance, and continue accessibility and
offline backup/production persistence design while live gates remain
blocked.

### 2026-12-22 — Offline local backup and staged recovery

Started from branch head `9040789a` (all 65 local source blob hashes verified,
CI run 50757684455 passed). Added `npm run backup:local` and
`npm run restore:local` with an explicitly selected new destination.
Backup uses the same exclusive local writer lock as server/probe, validates
known committed JSON store shapes, bounds file/bundle sizes, omits session
tokens/hashes, device subscriptions and queued push jobs, and writes a
private non-overwriting recovery bundle. Retains account password hashes,
Pings, discoveries and quota history. SHA-256 content/manifest checks detect
accidental corruption, not malicious tampering. Bundles are unencrypted and
must remain private on encrypted storage outside version control; this is
not a complete data-schema audit. Browser-local saved searches and environment
secrets are not included.

Restore validates the bundle before creating a new staging directory, never
overwrites or activates the live store, rejects traversal/duplicate paths,
and pauses all recovered Pings with silent delivery. Old login sessions
and devices must be reconnected. A full 24-hour local quota recovery hold
covers unknown later requests, while retaining longer recorded provider
cooldowns. Operator must review more recent provider cooldowns before live
resumption. An incomplete recovery marker prevents server/probe/backup
startup and is reported by doctor. No network or live data migration.

**Verification:** 149 Node tests, Vite production build, dependency metadata
verification, npm ls, offline doctor, and browser smoke Python syntax passed.
Six additional tests use synthetic data, including real local account login
and actual CLI backup/restore, saved record persistence, writer refusal,
existing-path safety, checksums and traversal, missing/linked files,
incomplete recovery, and quota hold preservation. No live user data was
backed up, restored or transferred. Chromium wrapper still lacks its
underlying executable and Playwright Chromium is absent; no new browser
execution claimed. Offline doctor sees local readiness but missing eBay
credentials and disabled push. No real provider/device calls, public
deployment, costs or affiliate changes. Original branches and V30 unchanged.

Next: verify CI, rerun Chromium when available, obtain owner-authorized
production Browse access and device acceptance, and continue secure
hosted private-beta persistence/deployment design.
