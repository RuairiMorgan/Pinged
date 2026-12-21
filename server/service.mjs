import { randomUUID, createHash } from 'node:crypto';
import { FEED_SOURCES, getFeedSource } from './feedSources.mjs';
import { checkFeed } from './monitor.mjs';
import { createPushDelivery } from './push.mjs';
import { normalizeEbayCriteria } from '../src/ebayCriteria.js';
import { EbayDeferredError } from './ebayQuota.mjs';
import { reviewRequirements } from '../src/searchReview.js';

const INTERVAL = 15 * 60_000;
const MAX_INTERVAL = 24 * 60 * 60_000;
const MAX_SEEN = 2000;
const MAX_RECENT = 100;
const MAX_SAVED = 100;
const trimInbox = inbox => {
  let recent = 0;
  return inbox.filter(item => item.saved || recent++ < MAX_RECENT);
};
const validDate = date => typeof date === 'string' && Number.isFinite(Date.parse(date));
function effectiveCutoff(ping) {
  if (!ping.ebayBaseline || !validDate(ping.ebayBaselineAt)) return undefined;
  const baseline = Date.parse(ping.ebayBaselineAt);
  const floor = validDate(ping.ebayDedupFloorAt) ? Date.parse(ping.ebayDedupFloorAt) : baseline;
  return new Date(Math.max(baseline, floor)).toISOString();
}
function scanSummary(scan) {
  if (!scan || !Number.isInteger(scan.pages) || scan.pages < 1 || scan.pages > 5 ||
    !Number.isInteger(scan.scanned) || scan.scanned < 0 || scan.scanned > 250) return null;
  const summary = { pages: scan.pages, scanned: scan.scanned,
    totalReported: Number.isSafeInteger(scan.totalReported) && scan.totalReported >= 0 ? scan.totalReported : null, truncated: scan.truncated === true };
  for (const key of ['undatedSkipped', 'duplicateSkipped', 'olderSkipped', 'unsafeSkipped', 'priceSkipped', 'filterMismatchSkipped', 'filterEvidenceSkipped', 'titleSkipped']) {
    summary[key] = Number.isInteger(scan[key]) && scan[key] >= 0 && scan[key] <= scan.scanned ? scan[key] : 0;
  }
  return summary;
}
const SUGGESTION_STOP_WORDS = new Set(['about', 'after', 'again', 'could', 'first', 'from', 'have', 'into', 'latest', 'more', 'news', 'report', 'says', 'their', 'there', 'these', 'this', 'update', 'what', 'when', 'where', 'which', 'with', 'would']);
const bad = message => { throw Object.assign(new Error(message), { status: 400 }); };
const find = (state, id) => {
  const ping = state.pings?.find(p => p.id === id);
  if (!ping) throw Object.assign(new Error('Ping not found'), { status: 404 });
  return ping;
};

// Single-owner local service. Production accounts and multi-process storage are separate release gates.
export function createPingService({ store, checker = checkFeed, now = Date.now, pushConfig, pushOwner, pushSender, ebayOnly = false, pollIntervalMs = INTERVAL, ebayConfigured = Boolean(process.env.PINGED_EBAY_CLIENT_ID && process.env.PINGED_EBAY_CLIENT_SECRET) } = {}) {
  if (!store?.transaction || !store?.read) throw new Error('Store required');
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 60_000 || pollIntervalMs > 60 * 60_000 || pollIntervalMs % 60_000) throw new Error('Invalid poll interval (1–60 minutes)');
  let running = null;
  const inFlight = new Map();
  const eligible = ping => !ebayOnly || (ping.sourceIds.length === 1 && ping.sourceIds[0] === 'ebay');
  const unverified = ping => ping.sourceIds.includes('ebay') ? reviewRequirements(ping.request, ping.keyword) : [];
  const needsReview = ping => {
    const codes = unverified(ping);
    return codes.length > 0 && JSON.stringify(ping.unverifiedRequirements || []) !== JSON.stringify(codes);
  };
  const canMonitor = ping => eligible(ping) && !needsReview(ping);
  const activeCount = pings => pings.filter(p => p.enabled && canMonitor(p)).length;
  const ebayCriteria = input => {
    try { return normalizeEbayCriteria(input); } catch (error) { bad(error.message); }
  };
  const push = createPushDelivery({ store, now, config: pushConfig, ownerId: pushOwner, sender: pushSender });
  function learningView(state) {
    const learning = state.learning || { enabled: false, profile: [] };
    const suggestions = [];
    if (learning.enabled) {
      const existing = new Set((state.pings || []).flatMap(ping => ping.keyword.toLowerCase().match(/[a-z0-9]+/g) || []));
      const counts = new Map();
      for (const ping of state.pings || []) for (const item of ping.inbox || []) {
        if (item.feedback !== 'useful') continue;
        const words = new Set((item.title.toLowerCase().match(/[a-z][a-z0-9-]{4,}/g) || []).filter(word => !existing.has(word) && !SUGGESTION_STOP_WORDS.has(word)));
        for (const word of words) {
          const record = counts.get(word) || { count: 0, sources: new Set() };
          record.count++; record.sources.add(item.sourceId); counts.set(word, record);
        }
      }
      for (const [keyword, record] of [...counts].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))) {
        if (record.count < 2) continue;
        const id = createHash('sha256').update(keyword).digest('hex').slice(0, 20);
        if ((learning.dismissed || []).includes(id)) continue;
        suggestions.push({ id, request: `Keep me updated on ${keyword}`, keyword, sourceIds: [...record.sources].slice(0, 3), reason: `Appeared in ${record.count} useful discoveries` });
        if (suggestions.length === 5) break;
      }
    }
    return { enabled: learning.enabled, profile: learning.profile || [], suggestions, updatedAt: learning.updatedAt || null };
  }
  function normalizeInput(input) {
    if (!input || typeof input.request !== 'string' || !input.request.trim() || input.request.length > 1000) bad('Describe your Ping (up to 1,000 characters).');
    if (typeof input.keyword !== 'string' || !input.keyword.trim() || input.keyword.length > 120) bad('Choose an exact keyword or phrase (up to 120 characters).');
    if (!Array.isArray(input.sourceIds) || !input.sourceIds.length || input.sourceIds.length > 3 || new Set(input.sourceIds).size !== input.sourceIds.length) bad('Choose between one and three different supported sources.');
    if (ebayOnly && (input.sourceIds.length !== 1 || input.sourceIds[0] !== 'ebay')) bad('This version monitors eBay only.');
    if (input.sourceIds.includes('ebay') && input.keyword.trim().length > 100) bad('eBay search keywords must be at most 100 characters.');
    const criteria = input.sourceIds.includes('ebay') ? ebayCriteria(input.ebayCriteria) : undefined;
    const unverifiedRequirements = unverified(input);
    if (unverifiedRequirements.length && input.acknowledgeUnverified !== true) bad('Review the unverified requirements and confirm that you accept a listing-only search.');
    input.sourceIds.forEach(id => { try { getFeedSource(id); } catch { bad('This source is not connected yet.'); } });
    if (input.delivery !== undefined && !['silent', 'push'].includes(input.delivery)) bad('Choose silent inbox or push delivery.');
    if (input.delivery === 'push' && (!pushConfig || !pushOwner)) bad('Push is not configured yet. Silent inbox delivery is available.');
    if (input.folder !== undefined && (typeof input.folder !== 'string' || input.folder.length > 60)) bad('Folder must be at most 60 characters.');
    return { request: input.request.trim(), keyword: input.keyword.trim(), sourceIds: [...input.sourceIds], folder: input.folder?.trim() || 'Discoveries', delivery: input.delivery || 'silent', ...(criteria ? { ebayCriteria: criteria } : {}), unverifiedRequirements };
  }
  async function snapshot() {
    const state = await store.read();
    return { pings: (state.pings || []).map(ping => {
      const { ebaySeenDates, ...visible } = ping;
      const reviewRequired = needsReview(ping);
      return { ...visible, enabled: ping.enabled && canMonitor(ping), ...(reviewRequired ? { reviewRequired: true, unverifiedRequirements: unverified(ping) } : {}), ...(!eligible(ping) ? { unsupportedSource: true } : {}), checking: Boolean(ping.enabled && canMonitor(ping) && inFlight.get(ping.id) === (ping.activationRevision || 0)) };
    }), sources: Object.values(FEED_SOURCES).filter(source => !ebayOnly || source.id === 'ebay').map(({ id, name, status }) => ({ id, name, status: id === 'ebay' && !ebayConfigured ? 'credentials-required' : status })),
      limits: { active: 3, sourcesPerPing: ebayOnly ? 1 : 3, pollIntervalMinutes: pollIntervalMs / 60_000 }, service: 'local-single-owner', notifications: push.status(state),
      learning: learningView(state) };
  }
  async function exportData() {
    const state = await store.read();
    const pings = (state.pings || []).map(ping => ({
      id: ping.id, request: ping.request, keyword: ping.keyword, sourceIds: [...ping.sourceIds], folder: ping.folder,
      delivery: ping.delivery, ...(ping.ebayCriteria ? { ebayCriteria: structuredClone(ping.ebayCriteria) } : {}), unverifiedRequirements: unverified(ping), reviewRequired: needsReview(ping), enabled: ping.enabled && canMonitor(ping), createdAt: ping.createdAt, updatedAt: ping.updatedAt || null,
      checks: structuredClone(ping.checks || {}), inbox: structuredClone(ping.inbox || [])
    }));
    const learning = learningView(state);
    return { version: 1, exportedAt: new Date(now()).toISOString(), pings,
      learning: { enabled: learning.enabled, profile: structuredClone(learning.profile), updatedAt: learning.updatedAt } };
  }
  async function setLearning(enabled) {
    if (typeof enabled !== 'boolean') bad('Learning preference must be true or false.');
    return store.transaction(state => {
      state.learning ||= { enabled: false, profile: [] };
      state.learning.enabled = enabled;
      state.learning.updatedAt = new Date(now()).toISOString();
      return learningView(state);
    });
  }
  async function resetLearning() {
    return store.transaction(state => {
      state.learning = { enabled: false, profile: [], updatedAt: new Date(now()).toISOString() };
      return learningView(state);
    });
  }
  async function dismissSuggestion(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{20}$/.test(id)) bad('Invalid suggestion.');
    return store.transaction(state => {
      state.learning ||= { enabled: false, profile: [] };
      state.learning.dismissed = [...new Set([...(state.learning.dismissed || []), id])].slice(-100);
      state.learning.updatedAt = new Date(now()).toISOString();
      return learningView(state);
    });
  }
  async function create(input) {
    const normalized = normalizeInput(input);
    return store.transaction(state => {
      state.pings ||= [];
      if (normalized.delivery === 'push' && !state.pushSubscriptions?.length) bad('Enable push on a device before choosing push delivery.');
      if (activeCount(state.pings) >= 3) bad('Your three active Pings are in use. Pause one first; your saved ideas can stay.');
      if (state.pings.length >= 100) bad('Local monitor storage is full. Remove an old monitor first.');
      const ping = { id: randomUUID(), ...normalized, enabled: true, createdAt: new Date(now()).toISOString(),
        checks: {}, nextDueAt: now(), failures: 0, inbox: [], seen: [] };
      state.pings.unshift(ping);
      return ping;
    });
  }
  async function update(id, input) {
    const normalized = normalizeInput(input);
    return store.transaction(state => {
      const ping = find(state, id);
      if (normalized.delivery === 'push' && !state.pushSubscriptions?.length) bad('Enable push on a device before choosing push delivery.');
      const oldEligible = eligible(ping);
      const oldNeedsReview = needsReview(ping);
      const filtersChanged = JSON.stringify(ping.ebayCriteria || (ping.sourceIds.includes('ebay') ? normalizeEbayCriteria() : null)) !== JSON.stringify(normalized.ebayCriteria || null);
      const monitoringChanged = filtersChanged || oldNeedsReview || JSON.stringify(ping.unverifiedRequirements || []) !== JSON.stringify(normalized.unverifiedRequirements) || (normalized.unverifiedRequirements.length > 0 && ping.request !== normalized.request) || ping.keyword !== normalized.keyword || ping.sourceIds.length !== normalized.sourceIds.length || ping.sourceIds.some((sourceId, index) => sourceId !== normalized.sourceIds[index]);
      const deliveryChanged = ping.delivery !== normalized.delivery;
      Object.assign(ping, normalized, { updatedAt: new Date(now()).toISOString() });
      if (!normalized.ebayCriteria) delete ping.ebayCriteria;
      if ((!oldEligible && ebayOnly) || oldNeedsReview) ping.enabled = false;
      if (deliveryChanged && !monitoringChanged) ping.activationRevision = (ping.activationRevision || 0) + 1;
      if (monitoringChanged) {
        ping.activationRevision = (ping.activationRevision || 0) + 1;
        ping.checks = {};
        ping.ebayBaseline = false;
        delete ping.ebayBaselineAt;
        delete ping.ebayDedupFloorAt;
        ping.failures = 0;
        ping.nextDueAt = ping.enabled ? now() : ping.nextDueAt;
      }
      return ping;
    });
  }
  async function setEnabled(id, enabled) {
    if (typeof enabled !== 'boolean') bad('Enabled must be true or false.');
    return store.transaction(state => {
      const ping = find(state, id);
      if (enabled && !eligible(ping)) bad('Edit this legacy Ping to use eBay before resuming.');
      if (enabled && needsReview(ping)) bad('Edit and confirm unverified requirements before resuming.');
      if (enabled && !ping.enabled && activeCount(state.pings) >= 3) bad('Pause another Ping before resuming this one.');
      if (ping.enabled !== enabled) {
        ping.enabled = enabled;
        if (enabled && ping.sourceIds.includes('ebay')) { ping.ebayBaseline = false; delete ping.ebayBaselineAt; delete ping.ebayDedupFloorAt; ping.nextDueAt = now(); ping.failures = 0; }
        ping.activationRevision = (ping.activationRevision || 0) + 1;
      }
      return ping;
    });
  }
  async function remove(id) {
    return store.transaction(state => { find(state, id); state.pings = state.pings.filter(p => p.id !== id); });
  }
  async function feedback(id, itemId, value) {
    if (!['useful', 'not-useful', 'saved', 'none'].includes(value)) bad('Invalid feedback.');
    return store.transaction(state => {
      const item = find(state, id).inbox.find(item => item.id === itemId);
      if (!item) throw Object.assign(new Error('Discovery not found'), { status: 404 });
      // Explicit preference only; never rewrite the Ping's keyword or sources.
      if (value === 'saved') {
        const ping = find(state, id);
        if (!item.saved && ping.inbox.filter(entry => entry.saved).length >= MAX_SAVED) bad('This Ping has 100 saved discoveries. Unsave one before saving another.');
        item.saved = !item.saved;
        ping.inbox = trimInbox(ping.inbox);
      }
      else item.feedback = value === 'none' ? null : value;
      if (value !== 'saved' && state.learning?.enabled) {
        const profile = new Map();
        for (const candidate of state.pings || []) for (const discovery of candidate.inbox || []) {
          if (!['useful', 'not-useful'].includes(discovery.feedback)) continue;
          const key = `${candidate.keyword}\u0000${candidate.folder}\u0000${discovery.sourceId}`;
          const signal = profile.get(key) || { keyword: candidate.keyword, folder: candidate.folder, sourceId: discovery.sourceId, useful: 0, notUseful: 0 };
          signal[discovery.feedback === 'useful' ? 'useful' : 'notUseful']++;
          profile.set(key, signal);
        }
        state.learning.profile = [...profile.values()].sort((a, b) => (b.useful + b.notUseful) - (a.useful + a.notUseful) || a.keyword.localeCompare(b.keyword)).slice(0, 50);
        state.learning.updatedAt = new Date(now()).toISOString();
      }
    });
  }
  function runDue() {
    if (running) return running;
    running = (async () => {
      {
        // Keep history, but pause legacy sources and previously unreviewed
        // unsupported requirements before any polling or queued push delivery.
        const raw = await store.read();
        if ((raw.pings || []).some(p => p.enabled && !canMonitor(p))) {
          await store.transaction(state => {
            for (const ping of state.pings || []) if (ping.enabled && !canMonitor(ping)) {
              ping.enabled = false;
              ping.activationRevision = (ping.activationRevision || 0) + 1;
            }
          });
        }
      }
      const { pings } = await snapshot();
      const results = [];
      // Oldest due work first; new Pings do not constantly jump ahead of overdue ones.
      for (const candidate of pings.filter(p => p.enabled && p.nextDueAt <= now()).sort((a,b) => a.nextDueAt-b.nextDueAt)) {
        // Reserve durable next run before network access. Restart cannot immediately refetch.
        const reserved = await store.transaction(state => {
          const ping = state.pings.find(p => p.id === candidate.id);
          if (!ping?.enabled || !canMonitor(ping) || ping.nextDueAt > now()) return null;
          const startedAt = now();
          ping.nextDueAt = startedAt + pollIntervalMs;
          return { ...structuredClone(ping), checkStartedAt: new Date(startedAt).toISOString() };
        });
        if (!reserved) continue;
        inFlight.set(reserved.id, reserved.activationRevision || 0);
        for (const sourceId of reserved.sourceIds) {
          // Recheck pause/delete between sources, and discard results if paused in flight.
          const live = (await store.read()).pings?.find(p => p.id === reserved.id);
          if (!live?.enabled || !canMonitor(live) || (live.activationRevision || 0) !== (reserved.activationRevision || 0)) break;
          let result;
          try {
            result = await checker(sourceId, reserved.keyword, { seen: new Set([...(reserved.seen || []), ...(reserved.inbox || []).map(item => item.id)]), ...(sourceId === 'ebay' ? { ebayCriteria: reserved.ebayCriteria || normalizeEbayCriteria(), baselineAt: effectiveCutoff(reserved) } : {}) });
            if (result?.status !== 'ok' || !Array.isArray(result.matches)) throw new Error('Invalid check response');
          } catch (error) {
            result = sourceId === 'ebay' && error instanceof EbayDeferredError
              ? { status: 'deferred', matches: [], reason: error.reason, retryAt: error.retryAt }
              : { status: 'error', matches: [] };
          }
          await store.transaction(state => {
            const ping = state.pings.find(p => p.id === reserved.id);
            if (!ping?.enabled || (ping.activationRevision || 0) !== (reserved.activationRevision || 0)) return;
            const checkedAt = new Date(now()).toISOString();
            const baseline = sourceId === 'ebay' && (!ping.ebayBaseline || !Number.isFinite(Date.parse(ping.ebayBaselineAt)));
            const lastSuccessfulAt = result.status === 'ok' ? checkedAt : (ping.checks[sourceId]?.lastSuccessfulAt ?? (ping.checks[sourceId]?.status === 'ok' ? ping.checks[sourceId].checkedAt : null));
            const previousScan = ping.checks[sourceId]?.lastSuccessfulScan;
            ping.checks[sourceId] = {
              ...(previousScan ? { lastSuccessfulScan: previousScan } : {}),
              status: result.status, checkedAt, lastSuccessfulAt, newMatches: 0,
              ...(result.status === 'deferred' ? { reason: result.reason, retryAt: new Date(result.retryAt).toISOString() } : {}),
              ...(result.truncated ? { truncated: true } : {}),
              ...(Number.isInteger(result.undatedSkipped) && result.undatedSkipped > 0 ? { undatedSkipped: result.undatedSkipped } : {})
            };
            if (result.status === 'ok') {
              const seen = new Set(ping.seen);
              const arrivals = [];
              const retainedIds = new Set(ping.inbox.map(item => item.id));
              const dates = sourceId === 'ebay' ? new Map(Object.entries(ping.ebaySeenDates || {})) : null;
              // Migrate date evidence from durable inbox history, if available.
              if (dates) for (const entry of ping.inbox) if (seen.has(entry.id) && validDate(entry.listedAt) && Date.parse(entry.listedAt) <= Date.parse(checkedAt) && !dates.has(entry.id)) dates.set(entry.id, entry.listedAt);
              for (const item of result.matches.slice(0, 250)) {
                if (!item || typeof item.id !== 'string' || item.id.length > 128 || seen.has(item.id) || retainedIds.has(item.id)) continue;
                let link;
                try { link = new URL(item.link); } catch { continue; }
                if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password || typeof item.title !== 'string') continue;
                seen.add(item.id);
                if (dates && validDate(item.published) && Date.parse(item.published) <= Date.parse(checkedAt)) dates.set(item.id, item.published);
                if (baseline) continue;
                arrivals.push({ id: item.id, title: item.title.slice(0, 1000), link: link.href, summary: typeof item.summary === 'string' ? item.summary.slice(0, 4000) : '',
                  sourceId, matchedKeyword: reserved.keyword, ...(sourceId === 'ebay' ? { listedAt: item.published ?? null, price: item.price ?? null, currency: item.currency ?? null, listingEvidence: item.listingEvidence ?? null, matchedEbayCriteria: structuredClone(reserved.ebayCriteria || normalizeEbayCriteria()), matchedUnverifiedRequirements: [...(reserved.unverifiedRequirements || [])], matchedRequest: reserved.request } : {}), discoveredAt: checkedAt, saved: false, feedback: null });
                ping.checks[sourceId].newMatches++;
              }
              if (sourceId === 'ebay' && baseline) {
                ping.ebayBaseline = true;
                ping.ebayBaselineAt = reserved.checkStartedAt;
              }
              // Preserve the provider's newly-listed ordering inside a discovery batch.
              ping.inbox = [...arrivals, ...ping.inbox];
              push.enqueue(state, ping, ping.checks[sourceId].newMatches);
              const orderedIds = [...seen];
              ping.seen = orderedIds.slice(-MAX_SEEN);
              if (dates) {
                // Keep dated evidence for the bounded cache. When an ID ages out,
                // advance a conservative floor so it cannot be reported again
                // just because its ID was evicted. This can omit delayed older
                // discoveries on very busy searches; disclose the limit.
                let floor = validDate(ping.ebayDedupFloorAt) ? Date.parse(ping.ebayDedupFloorAt) : 0;
                const baselineTime = Date.parse(ping.ebayBaselineAt);
                for (const id of orderedIds.slice(0, Math.max(0, orderedIds.length - MAX_SEEN))) {
                  const date = dates.get(id);
                  if (validDate(date)) {
                    const time = Date.parse(date);
                    if (time > baselineTime && time <= Date.parse(checkedAt)) floor = Math.max(floor, time);
                  }
                }
                if (floor > baselineTime) ping.ebayDedupFloorAt = new Date(floor).toISOString();
                ping.ebaySeenDates = Object.fromEntries(ping.seen.filter(id => dates.has(id)).map(id => [id, dates.get(id)]));
                const scan = scanSummary(result.scan);
                if (scan) ping.checks[sourceId].lastSuccessfulScan = {
                  ...scan, checkedAt, baseline, newMatches: ping.checks[sourceId].newMatches,
                  durationMs: Math.max(0, Date.parse(checkedAt) - Date.parse(reserved.checkStartedAt))
                };
              }
              ping.inbox = trimInbox(ping.inbox);
            }
          });
        }
        await store.transaction(state => {
          const ping = state.pings.find(p => p.id === reserved.id);
          if (!ping?.enabled || (ping.activationRevision || 0) !== (reserved.activationRevision || 0)) return;
          const checks = reserved.sourceIds.map(id => ping.checks[id]);
          const failed = checks.some(check => !check || check.status === 'error');
          const deferred = checks.filter(check => check?.status === 'deferred');
          // Deferrals are not failed scans, nor successes. Keep the previous
          // failure streak, including the baseline, inbox and dedup state.
          ping.failures = failed ? Math.min(ping.failures + 1, 8) : deferred.length ? ping.failures : 0;
          const ordinaryDue = now() + Math.min(pollIntervalMs * 2 ** ping.failures, MAX_INTERVAL);
          ping.nextDueAt = Math.max(ordinaryDue, ...deferred.map(check => Date.parse(check.retryAt)));
          results.push({ id: ping.id, status: failed ? 'error' : deferred.length ? 'deferred' : 'ok' });
        });
        inFlight.delete(reserved.id);
      }
      await push.drain();
      return results;
    })().finally(() => { inFlight.clear(); running = null; });
    return running;
  }
  return Object.freeze({ snapshot, exportData, create, update, setEnabled, remove, feedback, setLearning, resetLearning, dismissSuggestion, runDue, push });
}
