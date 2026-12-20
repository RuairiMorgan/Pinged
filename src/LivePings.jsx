import React, { useEffect, useRef, useState } from 'react';
import { MARKETPLACES, normalizeEbayCriteria, describeEbayCriteria } from './ebayCriteria.js';
import { buildSearchPlan } from './searchPlanner.js';
import { reviewSearchRequest, unverifiedMessages } from './searchReview.js';
import { monitorHealth, formatMoment } from './monitorHealth.js';
import { enableBrowserPush, disconnectBrowserPush, supportsPush } from './browserPush.js';

async function api(path, method = 'GET', body, accountId) {
  const response = await fetch('/api/' + path, { method, headers: { 'X-Pinged-Client': '1', ...(accountId ? { 'X-Pinged-Account': accountId } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!(response.headers.get('content-type') || '').includes('application/json')) throw new Error('Start the local monitoring service to connect this dashboard.');
  if (response.status === 401) window.dispatchEvent(new Event('pinged-session-ended'));
  const result = await response.json();
  if (result.code === 'account_changed') window.dispatchEvent(new Event('pinged-session-ended'));
  if (!response.ok) throw new Error(result.error || 'Could not complete this action.');
  return result;
}
const formFilters = (criteria = {}) => ({
  marketplace: criteria.marketplace || 'EBAY_US',
  minPrice: criteria.minPrice == null ? '' : String(criteria.minPrice),
  maxPrice: criteria.maxPrice == null ? '' : String(criteria.maxPrice),
  country: criteria.country || '',
  buyingOption: criteria.buyingOption || '',
  conditionIds: criteria.conditionIds?.join(', ') || ''
});
const toCriteria = filters => normalizeEbayCriteria({
  marketplace: filters.marketplace,
  ...(filters.minPrice !== '' ? { minPrice: Number(filters.minPrice) } : {}),
  ...(filters.maxPrice !== '' ? { maxPrice: Number(filters.maxPrice) } : {}),
  ...(filters.country.trim() ? { country: filters.country.trim().toUpperCase() } : {}),
  ...(filters.buyingOption ? { buyingOption: filters.buyingOption } : {}),
  ...(filters.conditionIds.trim() ? { conditionIds: filters.conditionIds.split(',').map(s => Number(s.trim())) } : {})
});

function CheckHealth({ ping, sourceId, sourceName }) {
  const health = monitorHealth(ping, sourceId);
  return <section className="check-health" aria-label={sourceName + ' monitoring status'}>
    <p className="check-health-status"><strong>{sourceName} · {health.label}</strong>{health.checkStatus === 'deferred' && health.next && <> · next check {health.next}</>}</p>
    <dl className="check-health-times">
      <div><dt>Last success</dt><dd>{health.lastSuccess || 'Not yet'}</dd></div>
      {health.latestAttempt && health.checkStatus !== 'ok' && <div><dt>Last attempt</dt><dd>{health.latestAttempt}</dd></div>}
      {health.next && health.checkStatus !== 'deferred' && <div><dt>Next eligible check</dt><dd>{health.next}</dd></div>}
    </dl>
    {health.coverage && <p className="check-health-coverage">{health.checkStatus !== 'ok' ? 'Last successful scan: ' : ''}{health.coverage}</p>}
    {health.warnings.map(warning => <p key={warning} className="check-health-warning">{warning}</p>)}
  </section>;
}

export default function LivePings({ tab, draft, accountId }) {
  const client = (path, method, body) => api(path, method, body, accountId);
  const [state, setState] = useState(null), [error, setError] = useState(''), [networkError, setNetworkError] = useState(''), [busy, setBusy] = useState(false);
  const mounted = useRef(false), refreshSequence = useRef(0);
  async function refreshState() {
    const sequence = ++refreshSequence.current;
    try {
      const result = await client('state');
      if (mounted.current && sequence === refreshSequence.current) { setState(result); setNetworkError(''); }
    } catch (reason) {
      if (mounted.current && sequence === refreshSequence.current) setNetworkError(reason.message || 'Could not refresh monitoring status.');
    }
  }
  const [request, setRequest] = useState(''), [keyword, setKeyword] = useState(''), [folder, setFolder] = useState('Discoveries'), [editingId, setEditingId] = useState(null), [delivery, setDelivery] = useState('silent');
  const [filters, setFilters] = useState(() => formFilters()), [priceReview, setPriceReview] = useState(false);
  const [acknowledgeUnverified, setAcknowledgeUnverified] = useState(false);
  const unverifiedRequirements = reviewSearchRequest(request).unverifiedRequirements;
  const setField = (key, value) => setFilters(old => ({ ...old, [key]: value }));
  const [filter, setFilter] = useState('All'), [savedOnly, setSavedOnly] = useState(false);
  useEffect(() => {
    if (draft) {
      // Rebuild older saved ideas with the current parser rather than reusing
      // a potentially incorrect stored population/price interpretation.
      const plan = buildSearchPlan(draft.request);
      setRequest(draft.request); setKeyword(plan.keyword || ''); setAcknowledgeUnverified(false);
      setFilters(formFilters(plan.ebayCriteria)); setPriceReview(Boolean(plan.requiresPriceReview));
      setFolder(draft.category === 'collectibles' ? 'Collectibles' : 'Discoveries'); setDelivery('silent'); setEditingId(null);
    }
  }, [draft]);
  useEffect(() => {
    mounted.current = true;
    void refreshState(); const timer = setInterval(refreshState, 10_000);
    return () => { mounted.current = false; refreshSequence.current++; clearInterval(timer); };
  }, [accountId]);
  async function act(path, method, body) {
    setBusy(true); setError('');
    try {
      await client(path, method, body);
      // A successful mutation stays successful even if the follow-up dashboard
      // fetch fails; do not encourage duplicate submissions.
      await refreshState();
      return true;
    }
    catch (reason) { setError(reason.message); return false; }
    finally { setBusy(false); }
  }
  const pings = state?.pings || [], active = pings.filter(p => p.enabled).length;
  const items = pings.flatMap(p => p.inbox.map(item => ({ ...item, pingId: p.id, folder: p.folder }))).sort((a, b) => b.discoveredAt.localeCompare(a.discoveredAt));
  if (tab === 'account') return null;
  return <section className="alerts-section live-pings" aria-label={tab === 'inbox' ? 'Discoveries' : 'Active Pings'}>
    <div className="section-heading"><div><span className="eyebrow">{tab === 'inbox' ? 'YOUR DISCOVERIES' : 'KEEP AN EYE ON IT'}</span><h2>{tab === 'inbox' ? 'Your inbox' : 'Active Pings'}</h2></div><span className="muted-label">{state ? `${active} of ${state.limits.active} active Pings` : 'Monitoring service offline'}</span></div>
    {networkError && <p className="error" role="alert">{state ? 'Monitoring status may be out of date. ' : ''}{networkError}</p>}{error && <p className="error" role="alert">{error}</p>}
    {state && tab === 'home' && <>
      {state.notifications.queueOverflow > 0 && <p className="error" role="alert">Some push alerts could not be queued because the local queue was full. Your discoveries remain in your inbox.</p>}
      <p>Pinged is free. Start with your most useful Pings; the current beta allows three active searches per account. Saved ideas don’t use a slot.</p>
      {state.notifications.push && <div className="notice push-controls"><div><strong>Browser notifications</strong><p>Push is optional. Silent Pings stay in your inbox. {state.notifications.devices} connected device{state.notifications.devices === 1 ? '' : 's'}.</p><p className="helper-text">Notifications show a private, generic message. Accepted by the push provider does not confirm display on your device.</p></div><div className="card-actions"><button type="button" className="secondary-button" disabled={busy || !supportsPush()} onClick={async () => {
        setBusy(true); setError('');
        try { const subscription = await enableBrowserPush(state.notifications.publicKey); await client('push/subscription', 'POST', subscription); await refreshState(); }
        catch (reason) { setError(reason.message); }
        finally { setBusy(false); }
      }}>Enable on this browser</button><button type="button" className="text-button" disabled={busy} onClick={async () => {
        if (await act('push/subscription', 'DELETE')) { setDelivery('silent'); try { await disconnectBrowserPush(); } catch { setError('Server notifications were disconnected. Check this browser’s notification settings too.'); } }
      }}>Disconnect this browser</button></div></div>}
      {state.sources.find(s => s.id === 'ebay')?.status === 'credentials-required' && <p className="notice" role="status">eBay API credentials are not configured. You can save Pings, but checks cannot succeed until the operator connects eBay.</p>}
      {priceReview && <p className="notice">Confirm a price in the selected currency. No automatic currency conversion has been applied.</p>}
      <form id="monitor-setup" className="monitor-form" onSubmit={async e => { e.preventDefault(); try {
        const ebayCriteria = toCriteria(filters);
        if (unverifiedRequirements.length && !acknowledgeUnverified) throw new Error('Confirm the unverified requirements before starting or editing your Ping.');
        if (priceReview && ebayCriteria.minPrice === undefined && ebayCriteria.maxPrice === undefined) throw new Error('Confirm a price in a supported currency before starting this Ping.');
        if (await act(editingId ? 'pings/' + editingId : 'pings', editingId ? 'PUT' : 'POST', { request: request || keyword, keyword, sourceIds: ['ebay'], ebayCriteria, folder, delivery, acknowledgeUnverified })) {
          setRequest(''); setKeyword(''); setEditingId(null); setFilters(formFilters()); setPriceReview(false); setDelivery('silent'); setAcknowledgeUnverified(false);
        }
      } catch (reason) { setError(reason.message); } }}>
        <label>What should Pinged watch?<input value={request} maxLength={1000} required onChange={e => { setRequest(e.target.value); setAcknowledgeUnverified(false); }} placeholder="e.g. Japanese Pokémon cards under $350" /></label>
        <label>eBay search keywords<input value={keyword} maxLength={100} required onChange={e => setKeyword(e.target.value)} placeholder="e.g. 1996 Pikachu PSA 10" /></label>
        <label>eBay marketplace<select value={filters.marketplace} onChange={e => {
          setField('marketplace', e.target.value);
          if (MARKETPLACES[e.target.value].currency !== MARKETPLACES[filters.marketplace].currency && (filters.minPrice || filters.maxPrice)) {
            setFilters(old => ({ ...old, marketplace: e.target.value, minPrice: '', maxPrice: '' })); setPriceReview(true);
          }
        }}>{Object.entries(MARKETPLACES).map(([id, market]) => <option key={id} value={id}>{market.name} · {market.currency}</option>)}</select></label>
        <label>Buying option<select value={filters.buyingOption} onChange={e => setField('buyingOption', e.target.value)}><option value="">Any</option><option value="FIXED_PRICE">Buy It Now</option><option value="AUCTION">Auction</option></select></label>
        <label>Minimum price ({MARKETPLACES[filters.marketplace].currency})<input type="number" min="0" max="1000000000" step="0.01" placeholder="No minimum" value={filters.minPrice} onChange={e => setField('minPrice', e.target.value)} /></label>
        <label>Maximum price ({MARKETPLACES[filters.marketplace].currency})<input type="number" min="0" max="1000000000" step="0.01" placeholder="No maximum" value={filters.maxPrice} onChange={e => setField('maxPrice', e.target.value)} /></label>
        <label>Item location (country code)<input maxLength={2} placeholder="Any · JP for Japan" value={filters.country} onChange={e => setField('country', e.target.value.toUpperCase())} /></label>
        <label>eBay condition IDs (optional)<input placeholder="Any · comma-separated IDs" value={filters.conditionIds} onChange={e => setField('conditionIds', e.target.value)} /></label>
        <label>Folder<input value={folder} maxLength={60} onChange={e => setFolder(e.target.value)} /></label>
        <label>Delivery<select value={delivery} onChange={event => setDelivery(event.target.value)}><option value="silent">Silent Ping · inbox only</option><option value="push" disabled={!state.notifications.push || !state.notifications.devices}>{state.notifications.push ? "Push · browser notification" : "Push · not configured yet"}</option></select></label>
        {unverifiedRequirements.length > 0 && <div className="notice search-limit-notice review-confirm"><strong>Review these limitations</strong><ul>{unverifiedMessages(unverifiedRequirements).map(message => <li key={message}>{message}</li>)}</ul><label className="review-choice"><input type="checkbox" checked={acknowledgeUnverified} onChange={event => setAcknowledgeUnverified(event.target.checked)} required /> I understand. Monitor the listing criteria only; I will verify the other requirements myself.</label></div>}
        <button className="primary-button" disabled={busy || (!editingId && active >= 3) || (unverifiedRequirements.length > 0 && !acknowledgeUnverified)}>{editingId ? 'Save changes' : 'Start Ping'}</button>
        {editingId && <button type="button" className="text-button" disabled={busy} onClick={() => { setEditingId(null); setRequest(''); setKeyword(''); setFolder('Discoveries'); setFilters(formFilters()); setPriceReview(false); setDelivery('silent'); setAcknowledgeUnverified(false); }}>Cancel editing</button>}
      </form>
      {active >= 3 && <p className="helper-text">Your three active Pings are in use. Pause one to try another; keep as many saved ideas as you like.</p>}
      <p className="helper-text">The local service checks eBay while running, at most every {state.limits.pollIntervalMinutes ?? 15} minute{(state.limits.pollIntervalMinutes ?? 15) === 1 ? '' : 's'}, subject to API availability and budget. The first successful scan sets a silent baseline. Price excludes shipping and taxes; grade and year are search terms, not verified facts.</p>
      <div className="alert-list">{pings.map(p => <article className="alert-card" key={p.id}><div className="alert-card-top"><span className="draft-badge">{p.enabled ? 'Active' : 'Paused'} · {p.delivery === 'push' ? 'Push + inbox' : 'Silent Ping'}</span><span>{p.folder}</span></div><h3>{p.request}</h3><p>Search: “{p.keyword}”</p>{p.unsupportedSource ? <p>Legacy search · edit to use eBay before resuming.</p> : <p>{describeEbayCriteria(p.ebayCriteria)}</p>}{p.reviewRequired && <p className="notice">Paused for review. Edit and confirm the limitations before resuming.</p>}{Boolean(p.unverifiedRequirements?.length) && <p className="helper-text">Not verified: {unverifiedMessages(p.unverifiedRequirements).join(' ')}</p>}{!p.unsupportedSource && p.sourceIds.map(id => <CheckHealth key={id} ping={p} sourceId={id} sourceName={state.sources.find(s => s.id === id)?.name || id} />)}{p.delivery === 'push' && <p className="helper-text">{!state.notifications.devices ? 'No push devices connected; discoveries still reach your inbox.' : (() => { const latest = state.notifications.delivery.filter(event => event.pingId === p.id).at(-1); return latest ? ({ accepted: 'Latest push accepted by provider · device display unconfirmed', pending: 'Latest push queued · will retry if needed', sending: 'Latest push sending', failed: 'Latest push failed · discovery kept in inbox', cancelled: 'Latest push cancelled' }[latest.status]) : 'Push ready for new discoveries'; })()}</p>}<div className="card-actions"><button disabled={busy} className="text-button" onClick={() => { const proposal = p.reviewRequired ? buildSearchPlan(p.request) : null; setEditingId(p.id); setRequest(p.request); setKeyword(proposal ? proposal.keyword : p.keyword); setFolder(p.folder); setFilters(formFilters(proposal ? proposal.ebayCriteria : p.ebayCriteria)); setPriceReview(Boolean(proposal?.requiresPriceReview)); setDelivery(p.delivery); setAcknowledgeUnverified(false); document.getElementById('monitor-setup')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }}>Edit</button><button disabled={busy || p.unsupportedSource || p.reviewRequired || (!p.enabled && active >= 3)} className="text-button" onClick={() => act('pings/' + p.id, 'PATCH', { enabled: !p.enabled })}>{p.enabled ? 'Pause' : 'Resume'}</button><button disabled={busy} className="text-button danger" onClick={() => act('pings/' + p.id, 'DELETE')}>Remove</button></div></article>)}</div>
    </>}
    {state && tab === 'inbox' && <>
      <div className="inbox-controls"><label>Folder<select value={filter} onChange={e => setFilter(e.target.value)}>{['All', ...new Set(pings.map(p => p.folder))].map(f => <option key={f}>{f}</option>)}</select></label><label><input type="checkbox" checked={savedOnly} onChange={e => setSavedOnly(e.target.checked)} /> Saved only</label></div><p className="helper-text">Keep up to 100 saved discoveries per Ping. The 100 most recent unsaved discoveries are retained separately.</p>
      {!items.filter(item => (filter === 'All' || item.folder === filter) && (!savedOnly || item.saved)).length && <div className="empty-card"><h3>No discoveries here yet</h3><p>Matches appear here after a successful source check. Check failures remain visible on Home.</p></div>}
      <div className="alert-list">{items.filter(item => (filter === 'All' || item.folder === filter) && (!savedOnly || item.saved)).map(item => <article className="alert-card" key={item.pingId + item.id}><span className="eyebrow">{item.folder} · {item.sourceId}</span><h3><a href={item.link} target="_blank" rel="noopener noreferrer">{item.title}</a></h3><p>{item.summary}</p><p className="helper-text">{item.matchedKeyword ? `Matched “${item.matchedKeyword}”` : 'Earlier discovery · original criteria not recorded'} · discovered {new Date(item.discoveredAt).toLocaleString()}{item.sourceId === 'ebay' && formatMoment(item.listedAt) && <> · listed {formatMoment(item.listedAt)}</>}</p>{Boolean(item.matchedUnverifiedRequirements?.length) && <p className="helper-text">Other requested requirements were not verified.</p>}{item.matchedEbayCriteria && <details className="discovery-criteria"><summary>Search filters at discovery</summary><p>{describeEbayCriteria(item.matchedEbayCriteria)}</p>{item.matchedRequest && <p>Original request: {item.matchedRequest}</p>}{Boolean(item.matchedUnverifiedRequirements?.length) && <p>Not verified: {unverifiedMessages(item.matchedUnverifiedRequirements).join(' ')}</p>}</details>}<div className="card-actions">{[['saved', item.saved ? 'Unsave' : 'Save'], ['useful', 'Useful'], ['not-useful', 'Not useful']].map(([value, label]) => <button key={value} className="text-button" disabled={busy} aria-pressed={value === 'saved' ? item.saved : item.feedback === value} onClick={() => act(`pings/${item.pingId}/feedback`, 'POST', { itemId: item.id, value: item.feedback === value ? 'none' : value })}>{label}</button>)}</div></article>)}</div>
    </>}
  </section>;
}
