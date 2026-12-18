// Explicit operator-run, read-only production API smoke test.
import { createEbayClient } from './ebayClient.mjs';
import { normalizeEbayCriteria } from '../src/ebayCriteria.js';
const { PINGED_EBAY_CLIENT_ID: clientId, PINGED_EBAY_CLIENT_SECRET: clientSecret } = process.env;
if (!clientId || !clientSecret) {
  console.error('eBay credentials are not configured; no request was made.');
  process.exitCode = 1;
} else {
  try {
    const query = process.argv.slice(2).join(' ').trim() || 'Pikachu PSA 10';
    const client = createEbayClient({ clientId, clientSecret });
    const result = await client.search({ query, ...normalizeEbayCriteria(), limit: 10 });
    console.log(JSON.stringify({ status: 'ok', returned: result.items.length, total: result.total, marketplace: 'EBAY_US', notificationSent: false }));
  } catch (error) {
    // No provider response bodies, URLs, tokens or credentials in logs.
    const status = String(error.message).match(/^eBay (?:OAuth|Browse) HTTP \d{3}$/)?.[0];
    console.error(status || 'eBay verification failed. Check credentials and connectivity.');
    process.exitCode = 1;
  }
}
