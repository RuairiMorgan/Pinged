import { createHash } from 'node:crypto';
import { createEbayClient } from './ebayClient.mjs';
import { normalizeEbayCriteria } from '../src/ebayCriteria.js';

let defaultClient;
const PAGE_SIZE = 50;
const MAX_PAGES = 5;
const DOMAINS = new Set(['www.ebay.com', 'www.ebay.co.uk', 'www.ebay.de', 'www.ebay.com.au', 'www.ebay.ca', 'www.ebay.ie']);

export async function checkEbay(keyword, { seen = new Set(), client, now = () => new Date(), criteria, marketplace = 'EBAY_US', baselineAt } = {}) {
  if (!(seen instanceof Set)) throw new Error('seen must be a Set');
  const filters = normalizeEbayCriteria(criteria ?? { marketplace });
  client ??= defaultClient ??= createEbayClient({ clientId: process.env.PINGED_EBAY_CLIENT_ID, clientSecret: process.env.PINGED_EBAY_CLIENT_SECRET });
  const batch = new Set();
  const matches = [];
  let total = null, truncated = false, scanned = 0, undatedSkipped = 0;
  let pages = 0, duplicateSkipped = 0, olderSkipped = 0, unsafeSkipped = 0, priceSkipped = 0;
  const startedAt = now().getTime();
  const cutoff = Date.parse(baselineAt);
  // A whole bounded scan must succeed before the service commits the baseline.
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * PAGE_SIZE;
    const response = await client.search({ query: keyword, ...filters, limit: PAGE_SIZE, offset });
    const items = response.items;
    if (!Array.isArray(items)) throw new Error('Invalid eBay page');
    total = Number.isFinite(response.total) ? response.total : total;
    pages++;
    scanned += items.length;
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
      const listedAt = Date.parse(item.listedAt);
      if (Number.isFinite(cutoff)) {
        // Without a creation timestamp there is no evidence an unseen listing is
        // new rather than an older listing moved into the bounded scan.
        if (!Number.isFinite(listedAt) || listedAt > startedAt) { undatedSkipped++; continue; }
        if (listedAt <= cutoff) { olderSkipped++; continue; }
      }
      // Defense in depth: don't deliver a price outside the confirmed range.
      if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
        const price = Number(item.price);
        if (item.price == null || item.price === '' || !Number.isFinite(price) || item.currency !== filters.currency ||
          (filters.minPrice !== undefined && price < filters.minPrice) ||
          (filters.maxPrice !== undefined && price > filters.maxPrice)) { priceSkipped++; continue; }
      }
      matches.push({ id, sourceId: 'ebay', title: item.title, link, summary: item.price == null ? '' : String(item.price) + ' ' + (item.currency ?? ''), published: item.listedAt, price: item.price, currency: item.currency });
    }
    const hasMore = total !== null ? offset + PAGE_SIZE < total : items.length === PAGE_SIZE;
    if ((hasMore && items.length < PAGE_SIZE) || (!items.length && total !== null && total > offset)) throw new Error('Incomplete eBay page');
    if (!hasMore) break;
    if (page === MAX_PAGES - 1) truncated = true;
  }
  return { sourceId: 'ebay', checkedAt: now().toISOString(), status: 'ok', totalEntries: total ?? scanned, matches, truncated, undatedSkipped,
    scan: { pages, scanned, totalReported: total, truncated, undatedSkipped, duplicateSkipped, olderSkipped, unsafeSkipped, priceSkipped } };
}
