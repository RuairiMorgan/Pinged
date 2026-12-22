# Private beta acceptance — eBay-only

The current V1 is intentionally loopback-only. Do not expose it to a public
network. A working local beta is a smaller milestone than production hosting.
All credential and provider/device steps below require owner authorization.

## Gate 1 — Local engineering

- [ ] Pull the latest `ebay-only-v1` revision; record the commit.
- [ ] `npm ci && npm test && npm run build` succeed.
- [ ] Run `npm run doctor` in the project directory. Confirm local start prerequisites and understand that the offline report does not prove live service capability.
- [ ] Run `python scripts/browser-smoke.py` with Python Playwright and Chromium.
- [ ] Keep original branches and the deployed V30 site unchanged.
- [ ] Confirm one local server/probe owns the data directory at a time. A
  concurrent command must fail before touching quota or making any request.
  Review the crash-recovery instructions; do not remove a live writer lock
  or quota ledger.
- [ ] Practice offline local backup and recovery with synthetic accounts,
  filters, saved discoveries and a quota ledger. Verify staging never
  overwrites live data, old sessions/device jobs are absent, all restored
  Pings remain paused, and the recovery quota hold is honored. Keep actual
  recovery bundles private and encrypted at rest; browser-local drafts are
  not included. Do not activate recovered data or make provider calls as
  part of the drill.

## Gate 2 — Real eBay access (not yet verified)

- [ ] Owner obtains an authorized **production** eBay developer application/keyset
  with approved Browse API access. Verify its permitted quotas, terms and region.
- [ ] Operator sets `PINGED_EBAY_CLIENT_ID` and `PINGED_EBAY_CLIENT_SECRET` using
  the local environment or secret manager; never paste either into the UI,
  conversation, a commit or a screenshot.
- [ ] Configure `PINGED_EBAY_DAILY_BUDGET` and `PINGED_EBAY_MINUTE_BUDGET` at or
  below the approved limits, retaining safety margin for other app usage.
  Defaults are local caps of 1,000/24h and 30/min, not provider quota assertions.
  Keep the default 15-minute polling cadence until measured demand permits a
  faster operator setting (`PINGED_EBAY_POLL_MINUTES`, 1–60).
- [ ] Confirm provider terms permit the short-lived reuse of complete identical
  public Browse scans before enabling `PINGED_EBAY_SHARE_SCANS=1`. Verify the
  30-second window under real quota and demand;
  no account-specific history may be shared.
- [ ] With the app stopped, run `npm run doctor -- --require-live`. Confirm configured credentials are reported present-unverified and local live-probe prerequisites are met; the command must never make an eBay call or print secret values.
- [ ] With the app stopped, run `npm run verify:ebay -- "Pikachu PSA 10"`.
  It should report an authenticated single-page result, not necessarily a
  nonzero count. Record status/count only; no private credentials or tokens.
- [ ] Confirm actual Browse response size, pagination completeness and date
  format with authorized queries. A malformed, oversized or incomplete
  response must fail the check, not establish a baseline. Investigate
  legitimate incompatibilities before adjusting conservative local bounds.
- [ ] If 401/403, resolve key or access permissions; if deferred, wait until
  the recorded retry time. Do not bypass quotas or resort to scraping.

## Gate 3 — Live silent inbox on owner's computer

- [ ] `PINGED_ACCOUNTS=1 npm start`; open http://127.0.0.1:8787.
- [ ] Create a local test account and review three distinct searches, e.g.
  “1996 Pikachu PSA 10 under $350 Buy It Now from Japan”, “Sericho meteorite
  under $100”, and “Seiko automatic watch under $150”. Confirm query, currency,
  item location, price and condition controls before activating.
- [ ] Start with the direct keyword and filters form; save a search without
  activating it, refresh, reopen it and confirm the exact filters remain.
  Verify no active slot was used. Try the optional sentence-to-filter helper
  and review its proposed filters in that same setup form.
- [ ] Under More filters, require `1996, PSA 10` and exclude
  `proxy, reprint` on a collectible search. Save, reload, edit, and confirm
  the rules and skipped-title scan count. Compare to real returned titles;
  changing local rules starts a new baseline, not a retrospective alert.
  Matching titles do not establish real grading or authenticity.
- [ ] Review a request such as “Pikachu PSA 10 population below 100 under
  $350 including shipping to Korea.” Verify that neither population nor a
  delivered budget is inferred as a listing-price filter, destinations are not
  item locations, and activation needs acknowledgment. Confirm actual
  listing price and other filters separately; verify population and delivery
  terms externally.
- [ ] Verify each actual first check silently baselines. Existing results must
  not flood the inbox. A check failure or deferred check is **not** success.
- [ ] Wait for a later newly listed match (timing depends on real listings).
  Inspect the actual listing, price, currency and buying option on eBay.
  Grade, language, year and authenticity remain user-verified.
- [ ] Try the explicit Buy It Now + auction filter and minimum-only price.
  Confirm selected country, condition ID and buying option against the
  returned summary. Review counts of missing or conflicting evidence; confirm
  actual listing details on eBay, including whether auction prices have changed.
- [ ] Search the inbox by title/keyword, combine folder and saved filters,
  sort by discovery time, save a discovery and reopen it after refresh.
- [ ] Confirm duplicate discovery suppression, price filters, edit/pause/resume,
  restart persistence, filtering history on saved discoveries, truthful last
  successful scan metrics after deferral, and scan-limit / missing-date /
  high-volume deduplication disclosures.
- [ ] Compare coverage and latency with a manually reviewed eBay search. A
  broad search can exceed 250 scanned items or contain undated listings;
  narrow the search rather than claim full coverage.

## Gate 4 — Real private push (optional but not verified)

- [ ] Generate/store an authorized persistent VAPID keypair outside Git.
  Configure `PINGED_VAPID_PUBLIC_KEY`, `PINGED_VAPID_PRIVATE_KEY` and
  `PINGED_VAPID_SUBJECT` in the local server environment.
- [ ] With account mode enabled, run the offline doctor and confirm the VAPID keypair is configured-unverified, not merely two separate syntactically valid keys.
- [ ] Connect a real browser via the dashboard; explicitly choose push for one
  suitable Ping. Confirm permission is granted and no sensitive item title
  appears on the lock screen.
- [ ] Wait for a real newly discovered listing. Record provider acceptance
  separately from actual device display. Test notification opens correct inbox.
- [ ] Confirm silent delivery still works, and disconnect/disable cancels
  queued jobs. Never fabricate a listing as proof of a live push.

## Gate 5 — Hosted private beta (separate approval)

- [ ] Agree with the owner on the budget, provider, region, private users
  and access controls before provisioning anything. Free user access is fixed;
  measure API/hosting/notification costs against capacity and fair-use limits.
  Do not implement subscriptions. Optional referral revenue requires a separate
  owner authorization, approval where required, disclosure and terms review.
- [ ] Replace single-process JSON with production persistence, transactional
  shared quota and job coordination; provide backups/restoration verification.
- [ ] Review authentication, secure cookies/HTTPS, access control, secrets
  management, rate limiting, privacy, deletion, and deployment rollback.
- [ ] Verify live API, actual push and responsive/accessibility acceptance on
  that target. Never expose the local preview directly.
- [ ] Authorized operator approves private deployment; no public launch or
  paid upgrades without separate approval.

If any live gate is unavailable, continue local engineering with mocked
provider fixtures and record the gate as unverified.
