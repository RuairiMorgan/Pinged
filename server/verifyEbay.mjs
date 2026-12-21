// Explicit operator-run, read-only production API smoke test.
import { createEbayClient } from './ebayClient.mjs';
import { createEbayQuota, EbayDeferredError } from './ebayQuota.mjs';
import { FilePollStore } from './polling.mjs';
import { resolve } from 'node:path';
import { normalizeEbayCriteria } from '../src/ebayCriteria.js';
import { acquireLocalDataLock, LocalDataLockedError } from './localDataLock.mjs';
const { PINGED_EBAY_CLIENT_ID: clientId, PINGED_EBAY_CLIENT_SECRET: clientSecret } = process.env;
if (!clientId || !clientSecret) {
  console.error('eBay credentials are not configured; no request was made.');
  process.exitCode = 1;
} else {
  try {
    const query = process.argv.slice(2).join(' ').trim() || 'Pikachu PSA 10';
    // Reject a concurrent local server or probe before making any request.
    acquireLocalDataLock(resolve('data'), 'verify:ebay');
    const quota = createEbayQuota({ store: new FilePollStore(resolve('data/ebay-quota.json')),
      dailyLimit: Number(process.env.PINGED_EBAY_DAILY_BUDGET ?? 1000),
      minuteLimit: Number(process.env.PINGED_EBAY_MINUTE_BUDGET ?? 30) });
    const client = createEbayClient({ clientId, clientSecret, quota });
    const result = await client.search({ query, ...normalizeEbayCriteria(), limit: 10 });
    console.log(JSON.stringify({ status: 'ok', returned: result.items.length, total: result.total, marketplace: 'EBAY_US', notificationSent: false }));
  } catch (error) {
    // No provider response bodies, URLs, tokens or credentials in logs.
    const status = String(error.message).match(/^eBay (?:OAuth|Browse) HTTP \d{3}$/)?.[0];
    console.error(error instanceof LocalDataLockedError ? error.message : error instanceof EbayDeferredError
      ? `eBay verification deferred: ${error.reason}; retry after ${new Date(error.retryAt).toISOString()}`
      : status || 'eBay verification failed. Check credentials and connectivity.');
    process.exitCode = 1;
  }
}
