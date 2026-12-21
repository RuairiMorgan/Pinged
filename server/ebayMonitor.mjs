import { createHash } from 'node:crypto';
import { createEbayClient } from './ebayClient.mjs';
import { normalizeEbayCriteria, providerEbayCriteria, matchesTitlePhrases } from '../src/ebayCriteria.js';

let defaultClient;
const PAGE_SIZE = 50;
const MAX_PAGES = 5;
const KNOWN_BUYING_OPTIONS = new Set(['FIXED_PRICE', 'AUCTION', 'BEST_OFFER', 'CLASSIFIED_AD']);
function listingEvidence(item) {
  const buyingOptions = Array.isArray(item.buyingOptions)
    ? [...new Set(item.buyingOptions.filter(x => KNOWN_BUYING_OPTIONS.has(x)))] : [];
  const conditionId = (typeof item.conditionId === 'string' && /^[1-9][0-9]{0,5}$/.test(item.conditionId))
    ? Number(item.conditionId) : item.conditionId;
  return {
    buyingOptions,
    conditionId: Number.isInteger(conditionId) && conditionId > 0 && conditionId <= 999999 ? conditionId : null,
    country: typeof item.country === 'string' && /^[A-Z]{2}$/.test(item.country) ? item.country : null
  };
}
function checkEvidence(filters, evidence) {
  // Only explicit criteria are checked locally. Missing evidence is not
  // a match, even if the provider returned the listing for this query.
  const checks = [
    [filters.buyingOption, evidence.buyingOptions.length > 0, filters.buyingOption === 'ANY' ? evidence.buyingOptions.some(x => x === 'FIXED_PRICE' || x === 'AUCTION') : evidence.buyingOptions.includes(filters.buyingOption)],
    [filters.country, evidence.country !== null, evidence.country === filters.country],
    [filters.conditionIds, evidence.conditionId !== null, filters.conditionIds?.includes(evidence.conditionId)]
  ].filter(([requested]) => requested !== undefined);
  if (checks.some(([, present, matches]) => present && !matches)) return 'mismatch';
  if (checks.some(([, present]) => !present)) return 'missing';
  return 'match';
}
// Require an unambiguous calendar date and explicit timezone. Date.parse
// alone accepts ambiguous inputs (including coercions and impossible dates).
function listingTimestamp(value) {
  if (typeof value !== 'string' || value.length > 64) return NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return NaN;
  const [, year, month, day] = match.map(Number);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return NaN;
  return Date.parse(value);
}
const DOMAINS = new Set(['www.ebay.com', 'www.ebay.co.uk', 'www.ebay.de', 'www.ebay.com.au', 'www.ebay.ca', 'www.ebay.ie']);

// Only complete, bounded public Browse results can be reused. The pool is
// process-local and stores no account IDs, baseline, seen IDs, inbox or push data.
const SHARE_WINDOW_MS = 30_000;
const MAX_SHARED_SCANS = 32;

async function fetchScan(client, keyword, filters, now) {
  const startedAt = now();
  const items = [];
  let total = null, truncated = false, pages = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * PAGE_SIZE;
    const response = await client.search({ query: keyword, ...filters, limit: PAGE_SIZE, offset });
    if (!Array.isArray(response.items) || response.items.length > PAGE_SIZE) throw new Error('Invalid eBay page');
    total = Number.isFinite(response.total) ? response.total : total;
    pages++;
    items.push(...response.items);
    const hasMore = total !== null ? offset + PAGE_SIZE < total : response.items.length === PAGE_SIZE;
    // A nonempty but short terminal page is incomplete too if the reported
    // total advertises additional results. Never silently baseline it.
    if (total !== null && response.items.length < Math.min(PAGE_SIZE, Math.max(0, total - offset))) throw new Error('Incomplete eBay page');
    if (!hasMore) break;
    if (page === MAX_PAGES - 1) truncated = true;
  }
  return { startedAt, items, total, truncated, pages };
}

// Exact query and normalized provider filters only; never merge distinct
// prices, countries, marketplaces, buying options or conditions. A failed or
// partial scan is removed, so a later caller cannot mistake it for success.
// Short-lived sharing reduces duplicate API consumption during scheduler bursts.
export function createEbayScanPool({ client, now = Date.now } = {}) {
  if (typeof client?.search !== 'function') throw new Error('eBay client required');
  const scans = new Map();
  function evict(key, entry) {
    if (scans.get(key) !== entry) return;
    clearTimeout(entry.timer);
    scans.delete(key);
  }
  return Object.freeze({
    async scan(keyword, criteria) {
      if (typeof keyword !== 'string' || !keyword.trim() || keyword.trim().length > 100) throw new Error('Invalid search query');
      const filters = providerEbayCriteria(criteria);
      const key = JSON.stringify([keyword.trim(), filters]);
      const at = now();
      for (const [k, entry] of scans) {
        const age = at - entry.at;
        if (age < 0 || age >= SHARE_WINDOW_MS) evict(k, entry);
      }
      const existing = scans.get(key);
      if (existing) return existing.promise;
      const entry = { at, promise: fetchScan(client, keyword.trim(), filters, now) };
      if (scans.size >= MAX_SHARED_SCANS) {
        const [oldKey, oldEntry] = scans.entries().next().value;
        evict(oldKey, oldEntry);
      }
      scans.set(key, entry);
      entry.timer = setTimeout(() => evict(key, entry), SHARE_WINDOW_MS);
      entry.timer.unref?.();
      try { return await entry.promise; }
      catch (error) {
        evict(key, entry);
        throw error;
      }
    }
  });
}

export async function checkEbay(keyword, { seen = new Set(), client, scanPool, now = () => new Date(), criteria, marketplace = 'EBAY_US', baselineAt } = {}) {
  if (!(seen instanceof Set)) throw new Error('seen must be a Set');
  const filters = normalizeEbayCriteria(criteria ?? { marketplace });
  if (!scanPool) client ??= defaultClient ??= createEbayClient({ clientId: process.env.PINGED_EBAY_CLIENT_ID, clientSecret: process.env.PINGED_EBAY_CLIENT_SECRET });
  const providerFilters = providerEbayCriteria(filters);
  const { startedAt, items, total, truncated, pages } = scanPool
    ? await scanPool.scan(keyword, providerFilters)
    : await fetchScan(client, keyword, providerFilters, () => now().getTime());
  const batch = new Set();
  const matches = [];
  const scanned = items.length;
  let undatedSkipped = 0, duplicateSkipped = 0, olderSkipped = 0, unsafeSkipped = 0, priceSkipped = 0, filterMismatchSkipped = 0, filterEvidenceSkipped = 0, titleSkipped = 0;
  const cutoff = Date.parse(baselineAt);
  // Apply every Ping's private cutoff and deduplication separately, after
  // the shared public provider scan has completed.
  for (const item of items) {
    let link;
    try {
      const url = new URL(item.url);
      if (url.protocol !== 'https:' || url.port || url.username || url.password || !DOMAINS.has(url.hostname) || !url.pathname.startsWith('/itm/')) { unsafeSkipped++; continue; }
      link = url.href;
    } catch { unsafeSkipped++; continue; }
    if (typeof item.id !== 'string' || typeof item.title !== 'string') { unsafeSkipped++; continue; }
    const id = createHash('sha256').update('ebay:' + item.id).digest('hex');
    if (seen.has(id) || batch.has(id)) { duplicateSkipped++; continue; }
    batch.add(id);
    // Timestamped listings that predate activation cannot become "new" simply
    // because they move into the first result pages after the baseline.
    const listedAt = listingTimestamp(item.listedAt);
    if (Number.isFinite(cutoff)) {
      // Without a creation timestamp there is no evidence an unseen listing is
      // new rather than an older listing moved into the bounded scan.
      if (!Number.isFinite(listedAt) || listedAt > startedAt) { undatedSkipped++; continue; }
      if (listedAt <= cutoff) { olderSkipped++; continue; }
    }
    // Missing or malformed prices are never displayed as a valid price, even
    // when the user has not requested a price bound.
    const price = typeof item.price === 'number' ? item.price :
      typeof item.price === 'string' && item.price.length <= 32 && /^\d+(?:\.\d+)?$/.test(item.price) ? Number(item.price) : NaN;
    const validPrice = Number.isFinite(price) && price >= 0 && typeof item.currency === 'string' && /^[A-Z]{3}$/.test(item.currency);
    // Defense in depth: don't deliver a price outside the confirmed range.
    if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
      if (!validPrice || item.currency !== filters.currency ||
        (filters.minPrice !== undefined && price < filters.minPrice) ||
        (filters.maxPrice !== undefined && price > filters.maxPrice)) { priceSkipped++; continue; }
    }
    const evidence = listingEvidence(item);
    const verified = checkEvidence(filters, evidence);
    if (verified === 'mismatch') { filterMismatchSkipped++; continue; }
    if (verified === 'missing') { filterEvidenceSkipped++; continue; }
    if (!matchesTitlePhrases(item.title, filters)) { titleSkipped++; continue; }
    matches.push({ id, sourceId: 'ebay', title: item.title, link, summary: validPrice ? String(item.price) + ' ' + item.currency : '', published: Number.isFinite(listedAt) ? new Date(listedAt).toISOString() : null, price: validPrice ? item.price : null, currency: validPrice ? item.currency : null, listingEvidence: evidence });
  }
  return { sourceId: 'ebay', checkedAt: now().toISOString(), status: 'ok', totalEntries: total ?? scanned, matches, truncated, undatedSkipped,
    scan: { pages, scanned, totalReported: total, truncated, undatedSkipped, duplicateSkipped, olderSkipped, unsafeSkipped, priceSkipped, filterMismatchSkipped, filterEvidenceSkipped, titleSkipped } };
}
