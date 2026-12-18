// Local operator-defined circuit breaker; these are not eBay's published limits.
// A single, durable store is shared by all accounts using one application key.
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_DATE = 8_640_000_000_000_000;
const REASONS = new Set(['local-quota', 'provider-rate-limit', 'provider-unavailable']);
export class EbayDeferredError extends Error {
  constructor(reason, retryAt) {
    super(reason === 'provider-rate-limit' ? 'eBay HTTP 429; checks deferred' : reason === 'provider-unavailable' ? 'eBay HTTP 503; checks deferred' : 'Local eBay request budget reached');
    if (!REASONS.has(reason) || !Number.isSafeInteger(retryAt) || retryAt < 0 || retryAt > MAX_DATE) throw new Error('Invalid deferral');
    this.name = 'EbayDeferredError';
    this.reason = reason;
    this.retryAt = retryAt;
  }
}

export function retryAfterAt(header, now) {
  const raw = typeof header === 'string' ? header.trim() : '';
  const target = /^\d+$/.test(raw) ? now + Number(raw) * 1000 : raw ? Date.parse(raw) : NaN;
  return Math.min(MAX_DATE, Math.max(now + MINUTE, Number.isSafeInteger(target) && target <= MAX_DATE ? target : now + 5 * MINUTE));
}

export function createEbayQuota({ store, now = Date.now, dailyLimit = 1000, minuteLimit = 30 } = {}) {
  if (!store?.transaction || !store?.read) throw new Error('eBay quota store required');
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 10000 ||
    !Number.isInteger(minuteLimit) || minuteLimit < 1 || minuteLimit > 300) throw new Error('Invalid local eBay request limits');
  const clock = () => {
    const at = now();
    if (!Number.isSafeInteger(at) || at < 0 || at > MAX_DATE - DAY) throw new Error('Invalid quota clock');
    return at;
  };
  function quotaState(state, at) {
    state.ebayQuota ||= { requests: [], cooldownUntil: 0, cooldownReason: null };
    const q = state.ebayQuota;
    if (!Array.isArray(q.requests) || q.requests.length > 10000 ||
      q.requests.some(t => !Number.isSafeInteger(t) || t < 0 || t > MAX_DATE - DAY) ||
      !Number.isSafeInteger(q.cooldownUntil) || q.cooldownUntil < 0 || q.cooldownUntil > MAX_DATE ||
      (q.cooldownUntil && !REASONS.has(q.cooldownReason))) throw new Error('Invalid eBay quota state');
    q.requests = q.requests.filter(t => t > at - DAY).sort((a,b) => a-b);
    return q;
  }

  async function reserve() {
    // Commit before a request is issued. Crashes and failed requests still count.
    await store.transaction(state => {
      const at = clock();
      const q = quotaState(state, at);
      if (q.cooldownUntil > at) throw new EbayDeferredError(q.cooldownReason, q.cooldownUntil);
      const recent = q.requests.filter(t => t > at - MINUTE);
      const retryDaily = q.requests.length >= dailyLimit ? q.requests[q.requests.length - dailyLimit] + DAY : 0;
      const retryMinute = recent.length >= minuteLimit ? recent[recent.length - minuteLimit] + MINUTE : 0;
      const retryAt = Math.max(retryDaily, retryMinute);
      if (retryAt > at) throw new EbayDeferredError('local-quota', retryAt);
      q.requests.push(at);
    });
  }
  async function defer({ status, retryAfter }) {
    const reason = status === 429 ? 'provider-rate-limit' : 'provider-unavailable';
    return store.transaction(state => {
      const at = clock();
      const q = quotaState(state, at);
      const retryAt = retryAfterAt(retryAfter, at);
      if (retryAt >= q.cooldownUntil) {
        q.cooldownUntil = retryAt;
        q.cooldownReason = reason;
      }
      return new EbayDeferredError(q.cooldownReason, q.cooldownUntil);
    });
  }
  return Object.freeze({ reserve, defer });
}
