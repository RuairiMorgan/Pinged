# Pinged — eBay-only V1

Pinged turns a shopping request into an explicit eBay search, checks for newly
listed matches and collects discoveries in an inbox. This branch is a **local,
single-process development preview**, not a public or multi-user production
deployment. Original branches retain the broader concept.

## Run locally

Requires Node.js 20+.

```sh
npm ci
npm test
npm run build
npm start
# http://127.0.0.1:8787
```

Set `PINGED_EBAY_CLIENT_ID` and `PINGED_EBAY_CLIENT_SECRET` in the server environment
using an authorized eBay production developer application. Never commit
credentials, paste them into the UI, or include them in logs. Without credentials,
Pinged can save and edit Pings but source checks cannot succeed; the dashboard
discloses this state. Configuration alone is not proof of access.

For an operator-authorized, read-only live probe, after configuring the
credentials run:

```sh
npm run verify:ebay -- "Pikachu PSA 10"
```

This requests an OAuth token and one search page, reports only the count/status,
and fails on errors. It does not create a Ping, send a notification, or buy
anything. Use only within the application's approved API access and quota.
The probe has not yet been run against real eBay credentials.

## Monitoring and scope

- eBay is the sole selectable source; the earlier RSS implementation is retained
  for compatibility tests, and legacy Pings are paused (not deleted).
- A rule-based planner proposes query terms, marketplace, currency-aware price
  range, buying option and explicit item-location country. Grade, card language,
  year and authenticity are **not independently verified**; they are search terms.
  Ambiguous or unsupported currencies need manual review.
- The user reviews and confirms the actual keyword and filters; filter settings
  survive edit, restart and data export. Condition IDs can be provided by an
  experienced user. The supported values may vary by eBay category.
- A silent baseline on creation, criteria edits and resume prevents a flood of
  existing listings. Later scans use listing IDs and available creation
  timestamps to suppress repeats and older results. Old history is retained.
- The scheduler ticks every 30 seconds; each Ping is eligible at most every 15
  minutes, with durable scheduling and exponential failure backoff. Scans are
  limited to five pages (250 items); broad searches can miss results, and a
  missing creation timestamp can prevent precise classification as newly listed.
  The UI reports when the scan limit is reached. Narrow keywords improve coverage.
- Prices are listing prices, not landed totals; shipping, taxes, currency
  conversion, item authenticity and final availability are not verified.
- Three active free Pings, saved ideas, pause/resume, editing, folders, feedback
  and optional push. No billing or paid plan was enabled.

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
generated or activated by default. Push discovery jobs are durable and retry,
and provider acceptance does not prove display on a device. Actual device
notification display is unverified. Silent inbox delivery is the default.

## Verification and release gates

The Node suite includes simulated OAuth and Browse responses, HTTP creation and
criteria validation, persistent eBay filters, baseline/pagination/failure behavior,
restart deduplication, account isolation, and injected push tests.
`npm run build` verifies the production bundle. These are not evidence of a
real eBay search, real device push or a hosted service.

Remaining gates: authorized live eBay access and quota review, real browser and
device acceptance, production identity/storage/scheduling infrastructure, rate
limiting across users, security and responsive/accessibility QA, and explicit
owner approval before any public deployment or spending. See
`docs/mvp-progress.md` for historical progress and the latest eBay checkpoint.

### Optional local browser smoke test

With Python Playwright and a usable Chromium installed, run
`python scripts/browser-smoke.py` after the production build. Set
`PINGED_CHROMIUM_EXECUTABLE` to a standalone executable if necessary.
The test starts an isolated local service with a temporary state file, checks
the desktop flow and a 390px-wide mobile viewport, and never connects to eBay.
