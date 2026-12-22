# Pinged — eBay-only V1

Pinged starts with an editable eBay search (or optionally turns a shopping
request into proposed filters), checks for newly
listed matches and collects discoveries in an inbox. This branch is a **local,
single-process development preview**, not a public or multi-user production
deployment. Original branches retain the broader concept.

## Run locally

Requires Node.js 20+.

```sh
npm ci
npm test
npm run build
npm run doctor
npm start
# http://127.0.0.1:8787
```

Set `PINGED_EBAY_CLIENT_ID` and `PINGED_EBAY_CLIENT_SECRET` in the server environment
using an authorized eBay production developer application. Never commit
credentials, paste them into the UI, or include them in logs. Without credentials,
Pinged can save and edit Pings but source checks cannot succeed; the dashboard
discloses this state. Configuration alone is not proof of access.

### Offline readiness check

Run `npm run doctor` before starting a local preview, or
`npm run doctor -- --require-live` before the separate authorized eBay
probe. This command makes **no network requests and writes no state**.
It reports Node/dependency resolution, the presence (not freshness) of
the built index, the data directory's apparent accessibility and writer
lock, local numeric budget/polling settings, account/sharing flags,
credential presence, and local VAPID keypair validity. It prints no
credentials, account data, contact subject, provider responses, or
lock-file contents. `--require-live` returns a nonzero exit status when
local live-probe prerequisites are missing; it does not test real API
authorization, scope, quotas, or notifications. A passing local start
check does not reserve the port, validate stored data, or establish that
the dashboard works in a browser. Fix reported partial/invalid
configuration rather than treating the unused fields as connected.

For an operator-authorized, read-only live probe, after configuring the
credentials **stop the local server first**, then run:

```sh
npm run verify:ebay -- "Pikachu PSA 10"
```

This requests an OAuth token and one search page, reports only the count/status,
and fails on errors. It does not create a Ping, send a notification, or buy
anything. Use only within the application's approved API access and quota.
The probe shares the durable budget with the server, so the two must not be
run at the same time. Both commands now acquire an exclusive writer lock in
the local data directory before opening stores or making requests. The probe
has not yet been run against real eBay credentials.

### Recovering a local writer lock

Run both commands from the same project directory. If the app says the data
is locked, stop the existing server/probe and wait for it to exit. A clean
exit removes `data/.pinged-writer.lock`; an abrupt crash may leave it behind.
The file contains only the process ID, operation and start time. Before
manually removing **only that lock file**, confirm that the recorded process
and any other server/probe using that data directory are completely stopped
(a PID may have been reused). Never delete the quota ledger or other data to
clear a lock, and never remove a lock while a writer is active. If unsure,
leave it intact. The lock guards these local CLI commands sharing this
directory, not separate copies of the project, other concurrent writers,
network storage or multiple hosts.

## Offline local backup and recovery

Stop the server and live probe completely before making a backup. Choose an
existing private parent directory **outside the project and any synced or
shared folder**. Never commit, attach, or publish a recovery bundle.

```sh
npm run backup:local -- /private/path/pinged-backup.json
npm run restore:local -- /private/path/pinged-backup.json /private/path/recovered-data
```

The backup takes the exclusive writer lock, reads only known committed JSON
stores (local Pings, account records, per-account Pings and the quota ledger),
and never overwrites the destination or edits the source. The bundle is
**sensitive and not encrypted**: it includes search/inbox history and password
hashes. It uses owner-only permissions where supported, SHA-256 checksums for
accidental corruption (not authentication), and bounded input/output sizes.
Keep it private; use encrypted storage and verified, trusted copies.
It does not back up browser-local saved searches, app code, environment
credentials, VAPID keys, or restart a server. Old sessions, device subscriptions,
queued push jobs and push delivery are intentionally excluded.

Restore validates the bundle before creating a new directory. It refuses
existing destinations (including the live `data` directory); all recovered
Pings are paused and set to silent inbox delivery. Sign in again, inspect
the retained searches and discoveries, reconnect any preferred push devices,
and manually resume appropriate Pings. A recovery hold conservatively defers
provider calls for at least 24 hours from restoration, retaining longer
recorded provider cooldowns: the backup cannot know about later usage or
cooldowns. Confirm application quota and any more recent provider limits
before resuming live access. Never use a backup to reset a provider budget.

Only after a successful restore, with all processes stopped and the original
data safely retained, may an authorized operator manually move the staged
directory into the project's `data` location. Do not use a staging directory
containing `.recovery-incomplete`; rerun recovery to a fresh destination.
Both writer entrypoints and the offline doctor refuse incomplete recovery.
This is a local offline recovery drill, not a production backup service,
full schema audit, encrypted backup, or multi-host disaster-recovery design.

## Inbox browsing

Search retained discoveries locally by title, matched keyword, original
request or folder. Combine folder and saved-only filters with discovery
date sorting; show more in groups of 30. No extra eBay requests or automatic
criteria changes occur. The discovery card shows available listing evidence
at capture time and original search filters separately.

## Monitoring and scope

- eBay is the sole selectable source; the earlier RSS implementation is retained
  for compatibility tests, and legacy Pings are paused (not deleted).
- A rule-based planner proposes query terms, marketplace, currency-aware price
  range, buying option and explicit item-location country. Grade, card language,
  year and authenticity are **not independently verified**; they are search terms.
  Ambiguous or unsupported currencies need manual review. Common grading
  population limits, low-pop counts and delivery/landed-cost language are
  recognized locally as unverified requirements, not inferred price bounds.
  If delivery-related language is present, the draft does not infer any
  listing-price bounds; the user may explicitly enter them. Recognition is
  rule-based and incomplete; review the keyword and marketplace. The server
  requires explicit acknowledgment before activation or edit, and earlier
  unreviewed Pings containing recognized limitations pause before checking.
  Natural-language saved ideas are reparsed on setup; explicitly saved manual
  searches reopen with their exact filters. New discoveries retain the original
  request and limitation codes at the time of discovery.
- The home screen puts keyword, marketplace, buying option, min/max listing
  price, item location and delivery first. Save search stores editable filters
  in the current browser account namespace, without consuming an active slot.
  Start Ping explicitly activates monitoring. The user reviews and confirms
  the actual keyword and filters; filter settings
  survive edit, restart and data export. Condition IDs can be provided by an
  experienced user. The supported values may vary by eBay category.
  The eBay default is Buy It Now; choosing Buy It Now + auction explicitly
  requests both formats. An explicit buying option, condition or item country
  must agree with returned listing-summary evidence. Missing or conflicting
  evidence is skipped and separately counted; no extra detail calls are used.
  Optional **Title must include / Title must exclude** rules under More
  filters run locally against the returned title. Use up to eight
  comma-separated phrases per field (80 characters per phrase). All
  required phrases must match and none of the excluded phrases may match.
  Matching is case-insensitive, with Unicode normalization and whole
  contiguous words; punctuation separates words. For example, the required
  phrase `PSA 10` matches `PSA-10`, not `PSA 100` or `PSA10`. Excluding
  `proxy, reprint` skips titles with those words but does not authenticate
  a card or detect descriptions, misspellings, or other synonyms. Highly
  specific phrases can omit relevant listings, especially in languages
  without spaces. Title rules are saved with the Ping, its discoveries and
  saved searches; changing a rule creates a new silent baseline. The last
  successful scan reports how many otherwise eligible titles were skipped.
  They are not sent to eBay or stored in the shared scan pool: two Pings
  using different title rules can safely share the same complete provider
  scan when authorized sharing is enabled.
  Evidence is captured at discovery, not independently authenticated or
  refreshed. Auction prices may change, and price excludes tax and shipping.
  See [eBay's field filter documentation](https://www.developer.ebay.com/api-docs/buy/ref-buy-browse-filters.html).
- A silent baseline on creation, criteria edits and resume prevents a flood of
  existing listings. Later scans use listing IDs and available creation
  timestamps to suppress repeats and older results. The 2,000-ID cache now
  persists a conservative date cutoff when dated IDs are evicted, preventing
  those old listings from resurfacing as new after restart. On high-volume
  searches this may omit delayed older listings; the dashboard explains it.
  Existing historical undated/evicted records cannot be reconstructed.
- The scheduler ticks every 30 seconds; each Ping is eligible at most every 15
  minutes by default, with durable scheduling and exponential failure backoff.
  Operators can set `PINGED_EBAY_POLL_MINUTES` from 1 to 60 after confirming
  the app's quota and workload; a faster interval does not bypass the budget. Scans are
  limited to five pages (250 items); broad searches can miss results. Listings
  without a valid creation timestamp are skipped after baselining rather than
  incorrectly claimed as new. The UI reports both the scan cap and skipped
  undated results. Narrow keywords improve coverage. The dashboard shows
  current in-flight status, last successful scan, next eligible check, scanned
  listings, reported total and new matches; a failed or deferred attempt never
  replaces the last successful coverage data.
- All production client requests (including OAuth and retry attempts) consume a
  shared rolling budget persisted in `data/ebay-quota.json`. By default this
  local operator cap is 1,000 requests per 24 hours and 30 per minute, **not
  a statement of eBay's actual quota**. Set `PINGED_EBAY_DAILY_BUDGET` and
  `PINGED_EBAY_MINUTE_BUDGET` only after checking the authorized app's limits.
  HTTP 429/503 applies a shared, durable cooldown honoring valid Retry-After;
  otherwise a five-minute fallback is used. No partial scan is committed.
  A page shorter than its reported remaining total is treated as incomplete,
  including a short first or final page. OAuth responses are limited to 64 KiB
  and Browse responses to 4 MiB of decoded bytes; malformed JSON/UTF-8 and
  oversized responses fail checks rather than creating an empty baseline.
  These conservative local limits are subject to validation with real Browse
  responses. Listing dates must be unambiguous calendar timestamps with a
  timezone. For unpriced searches, invalid or missing price/currency pairs
  are shown as unavailable rather than as a purported price.
  Check deferrals and the next eligible check are displayed in the dashboard.
  After confirming authorized provider terms, the operator may set
  `PINGED_EBAY_SHARE_SCANS=1` (off by default). Identical keyword and
  normalized-filter scans then share complete bounded public Browse results
  within a 30-second request-start window, with at most 32 entries in
  process memory. Every Ping applies its own baseline, deduplication and
  price checks separately; failures are discarded, not cached as successes.
  Check timestamps reflect the local processing of provider results that may
  have been fetched by a recent shared scan. Real-world savings are unmeasured.
- Prices are listing prices, not landed totals; shipping, taxes, currency
  conversion, item authenticity and final availability are not verified.
- Free for all users, no subscription tiers. Three active Pings per account as
  a provisional fair-use beta limit; saved ideas, pause/resume, editing, folders, feedback
  and optional push. Each Ping retains its 100 newest unsaved discoveries and
  up to 100 explicitly saved discoveries separately. Saved items are not
  displaced by newer listings, and the save cap is disclosed. Discoveries
  preserve the confirmed query and filters at discovery rather than incorrectly
  inheriting later changes. No billing or paid plan. Optional, disclosed
  referral revenue is only a future evaluation, with no live tracking enabled.

## Local account and notification mode

Use `PINGED_ACCOUNTS=1 npm start` for separate local accounts. Account credentials
are salted scrypt hashes, session tokens are stored as hashes, and local HTTP
access uses a strict session cookie and origin checks. Data is stored in
gitignored `data/` JSON files, written atomically; only one process may write
the stores. Saved ideas remain browser-local. Do not expose this loopback
service on a public reverse proxy or shared host.

Optional Web Push requires a persistent operator-managed VAPID key pair,
`PINGED_VAPID_PUBLIC_KEY`, `PINGED_VAPID_PRIVATE_KEY`, and
`PINGED_VAPID_SUBJECT`, plus an explicitly connected browser. No keys are
generated or activated by default. The configured VAPID public and private
keys must be a matching P-256 keypair; the preflight and sender validate
that locally without echoing the keys or contact subject. Provider and
device acceptance remain separate gates. Push discovery jobs are durable and retry,
and provider acceptance does not prove display on a device. Actual device
notification display is unverified. Silent inbox delivery is the default.

## Verification and release gates

The Node suite includes simulated OAuth and Browse responses, HTTP creation and
criteria validation, persistent eBay filters, baseline/pagination/failure behavior,
restart deduplication, account isolation, and injected push tests.
`npm run build` verifies the production bundle. These are not evidence of a
real eBay search, real device push or a hosted service.

Remaining gates: authorized live eBay access and quota review, real browser and
device acceptance, production identity/storage/scheduling infrastructure, distributed
quota coordination if using multiple workers, security and responsive/accessibility QA, and explicit
owner approval before any public deployment or spending. See
`docs/mvp-progress.md` for historical progress and the latest eBay checkpoint.

### Optional local browser smoke test

With Python Playwright and a usable Chromium installed, run
`python scripts/browser-smoke.py` after the production build. Set
`PINGED_CHROMIUM_EXECUTABLE` to a standalone executable if necessary.
The test starts an isolated local service with a temporary state file, checks
the desktop flow, a simulated provider deferral message and a 390px-wide mobile
viewport, and never connects to eBay.

For exact live acceptance steps, see [Private beta runbook](docs/ebay-private-beta.md).
