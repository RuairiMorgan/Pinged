import React, { useEffect, useRef, useState } from 'react';
import { MARKETPLACES, normalizeEbayCriteria, describeEbayCriteria } from './ebayCriteria.js';
import { buildSearchPlan } from './searchPlanner.js';
import { reviewRequirements, unverifiedMessages } from './searchReview.js';
import { monitorHealth, formatMoment } from './monitorHealth.js';
import { filterDiscoveries, describeListingEvidence } from './inboxView.js';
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
  conditionIds: criteria.conditionIds?.join(', ') || '',
  titleIncludes: criteria.titleIncludes?.join(', ') || '',
  titleExcludes: criteria.titleExcludes?.join(', ') || ''
});
const toCriteria = filters => normalizeEbayCriteria({
  marketplace: filters.marketplace,
  ...(filters.minPrice !== '' ? { minPrice: Number(filters.minPrice) } : {}),
  ...(filters.maxPrice !== '' ? { maxPrice: Number(filters.maxPrice) } : {}),
  ...(filters.country.trim() ? { country: filters.country.trim().toUpperCase() } : {}),
  ...(filters.buyingOption ? { buyingOption: filters.buyingOption } : {}),
  ...(filters.conditionIds.trim() ? { conditionIds: filters.conditionIds.split(',').map(s => Number(s.trim())) } : {}),
  ...(filters.titleIncludes.trim() ? { titleIncludes: filters.titleIncludes.split(',').map(s => s.trim()) } : {}),
  ...(filters.titleExcludes.trim() ? { titleExcludes: filters.titleExcludes.split(',').map(s => s.trim()) } : {})
});

const hasAdvancedCriteria = criteria => Boolean(criteria?.conditionIds?.length || criteria?.titleIncludes?.length || criteria?.titleExcludes?.length);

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

export default function LivePings({ tab, draft, accountId, onSaveSearch, onDraftConsumed }) {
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
  const [advancedOpen, setAdvancedOpen] = useState(false), [manualDraftId, setManualDraftId] = useState(null);
  const [formNotice, setFormNotice] = useState('');
  const unverifiedRequirements = reviewRequirements(request, keyword);
  const setField = (key, value) => setFilters(old => ({ ...old, [key]: value }));
  const [filter, setFilter] = useState(''), [savedOnly, setSavedOnly] = useState(false);
  const [inboxQuery, setInboxQuery] = useState(''), [inboxOrder, setInboxOrder] = useState('newest'), [inboxLimit, setInboxLimit] = useState(30);
  function resetForm() {
    setRequest(''); setKeyword(''); setEditingId(null); setManualDraftId(null);
    setFilters(formFilters()); setFolder('Discoveries'); setPriceReview(false);
    setDelivery('silent'); setAcknowledgeUnverified(false); setAdvancedOpen(false);
  }
  useEffect(() => {
    if (!draft) return;
    try {
      // Explicitly saved filters are authoritative. Only older natural-language
      // ideas are reparsed with the current planner.
      const plan = draft.manualSearch
        ? { ...draft, ebayCriteria: normalizeEbayCriteria(draft.ebayCriteria) }
        : buildSearchPlan(draft.request);
      setRequest(plan.request === plan.keyword ? '' : plan.request);
      setKeyword(plan.keyword || '');
      setFilters(formFilters(plan.ebayCriteria)); setPriceReview(Boolean(plan.requiresPriceReview));
      const nextFolder = plan.folder || (plan.category === 'collectibles' ? 'Collectibles' : 'Discoveries');
      setFolder(nextFolder); setDelivery('silent'); setEditingId(null);
      setManualDraftId(draft.manualSearch ? draft.id : null); setAcknowledgeUnverified(false);
      setAdvancedOpen(Boolean((plan.request && plan.request !== plan.keyword) || hasAdvancedCriteria(plan.ebayCriteria) || nextFolder !== 'Discoveries'));
      setError(''); setFormNotice('');
    } catch (reason) { setError('This saved search needs manual review: ' + reason.message); }
    finally { onDraftConsumed?.(); }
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
  const capacity = state?.limits.active ?? 3;
  const items = pings.flatMap(p => p.inbox.map(item => ({ ...item, pingId: p.id, folder: p.folder })));
  const folders = [...new Set(pings.map(p => p.folder))].sort();
  const selectedFolder = folders.includes(filter) ? filter : '';
  const visibleItems = filterDiscoveries(items, { folder: selectedFolder, savedOnly, query: inboxQuery, order: inboxOrder });
  function resetInboxFilters() { setFilter(''); setSavedOnly(false); setInboxQuery(''); setInboxOrder('newest'); setInboxLimit(30); }
  const inputFromForm = () => {
    if (!keyword.trim() || keyword.trim().length > 100) throw new Error('Enter eBay search keywords (up to 100 characters).');
    const ebayCriteria = toCriteria(filters);
    if (priceReview && ebayCriteria.minPrice === undefined && ebayCriteria.maxPrice === undefined) throw new Error('Confirm a listing price in the selected currency.');
    return { request: request.trim() || keyword.trim(), keyword: keyword.trim(), sourceIds: ['ebay'], ebayCriteria, folder, delivery, acknowledgeUnverified };
  };
  function saveForLater() {
    try {
      const input = inputFromForm();
      const id = onSaveSearch(input, manualDraftId);
      setManualDraftId(id); setError(''); setFormNotice('Search saved on this device. Monitoring has not started.');
    } catch (reason) { setError(reason.message); }
  }
  async function activate(event) {
    event.preventDefault(); setFormNotice('');
    try {
      const input = inputFromForm();
      if (unverifiedRequirements.length && !acknowledgeUnverified) throw new Error('Confirm the unverified requirements before starting or editing your Ping.');
      const editing = Boolean(editingId);
      if (await act(editing ? 'pings/' + editingId : 'pings', editing ? 'PUT' : 'POST', input)) {
        resetForm();
        setFormNotice(editing ? 'Ping updated.' : 'Ping created. The first successful check establishes a silent baseline.');
      }
    } catch (reason) { setError(reason.message); }
  }
  function editPing(p) {
    const proposal = p.reviewRequired ? buildSearchPlan(p.request) : null;
    const nextKeyword = proposal ? proposal.keyword : p.keyword;
    setEditingId(p.id); setManualDraftId(null);
    setRequest(p.request === nextKeyword ? '' : p.request); setKeyword(nextKeyword);
    setFolder(p.folder); setFilters(formFilters(proposal ? proposal.ebayCriteria : p.ebayCriteria));
    setPriceReview(Boolean(proposal?.requiresPriceReview)); setDelivery(p.delivery);
    setAdvancedOpen(Boolean(p.request !== nextKeyword || hasAdvancedCriteria(proposal ? proposal.ebayCriteria : p.ebayCriteria) || p.folder !== 'Discoveries'));
    setAcknowledgeUnverified(false); setError(''); setFormNotice('');
    document.getElementById('search-form-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (tab === 'account') return null;
  const heading = <div className="section-heading"><h2>{tab === 'inbox' ? 'Your inbox' : 'Active Pings'}</h2><span className="muted-label">{state ? tab === 'inbox' ? `${items.length} discoveries` : `${active} of ${capacity} active Pings` : 'Monitoring service offline'}</span></div>;
  return <section className={'alerts-section live-pings' + (tab === 'home' ? ' search-first' : '')} aria-label={tab === 'inbox' ? 'Discoveries' : 'Search and active Pings'}>
    {tab === 'inbox' && heading}
    {tab === 'inbox' && networkError && <p className="error" role="alert">{state ? 'Monitoring status may be out of date. ' : ''}{networkError}</p>}
    {tab === 'inbox' && error && <p className="error" role="alert">{error}</p>}
    {tab === 'home' && <>
      <section className="search-card" aria-labelledby="search-form-heading">
        <div className="search-card-heading"><h2 id="search-form-heading">{editingId ? 'Edit Ping' : manualDraftId ? 'Saved search' : 'New search'}</h2><span>eBay</span></div>
        {networkError && <p className="error" role="alert">{state ? 'Monitoring status may be out of date. ' : ''}{networkError}</p>}
        {state?.sources.find(s => s.id === 'ebay')?.status === 'credentials-required' && <p className="notice compact-notice" role="status">eBay API credentials are not configured. You can save searches, but checks cannot run successfully until connected.</p>}
        <form id="monitor-setup" className="monitor-form direct-search-form" onSubmit={activate}>
          <label className="keyword-field">eBay search keywords<input type="search" value={keyword} maxLength={100} required onChange={e => { setKeyword(e.target.value); setAcknowledgeUnverified(false); setFormNotice(''); }} placeholder="e.g. 1996 Pikachu PSA 10" /></label>
          <div className="core-filters">
            <label>eBay marketplace<select value={filters.marketplace} onChange={e => {
              setField('marketplace', e.target.value);
              if (MARKETPLACES[e.target.value].currency !== MARKETPLACES[filters.marketplace].currency && (filters.minPrice || filters.maxPrice)) { setFilters(old => ({ ...old, marketplace: e.target.value, minPrice: '', maxPrice: '' })); setPriceReview(true); }
            }}>{Object.entries(MARKETPLACES).map(([id, market]) => <option key={id} value={id}>{market.name} · {market.currency}</option>)}</select></label>
            <label>Buying option<select value={filters.buyingOption} onChange={e => setField('buyingOption', e.target.value)}><option value="">Buy It Now (eBay default)</option><option value="FIXED_PRICE">Buy It Now</option><option value="AUCTION">Auction</option><option value="ANY">Buy It Now + auction</option></select></label>
            <label>Minimum price ({MARKETPLACES[filters.marketplace].currency})<input type="number" min="0" max="1000000000" step="0.01" placeholder="No minimum" value={filters.minPrice} onChange={e => setField('minPrice', e.target.value)} /></label>
            <label>Maximum price ({MARKETPLACES[filters.marketplace].currency})<input type="number" min="0" max="1000000000" step="0.01" placeholder="No maximum" value={filters.maxPrice} onChange={e => setField('maxPrice', e.target.value)} /></label>
            <label>Item location (country code)<input maxLength={2} placeholder="Any · JP for Japan" value={filters.country} onChange={e => setField('country', e.target.value.toUpperCase())} /></label>
            <label>Delivery<select value={delivery} onChange={event => setDelivery(event.target.value)}><option value="silent">Silent Ping · inbox only</option><option value="push" disabled={!state?.notifications.push || !state?.notifications.devices}>{state?.notifications.push ? "Push · browser notification" : "Push · not configured yet"}</option></select></label>
          </div>
          {priceReview && <p className="notice price-review" role="status">Confirm a price in the selected currency. No automatic currency conversion has been applied.</p>}
          <button type="button" className="advanced-toggle" aria-expanded={advancedOpen} aria-controls="advanced-filters" onClick={() => setAdvancedOpen(open => !open)}>{advancedOpen ? '−' : '+'} More filters{!advancedOpen && (filters.conditionIds || filters.titleIncludes || filters.titleExcludes || folder !== 'Discoveries' || request) ? ' · configured' : ''}</button>
          <div className="advanced-filters" id="advanced-filters" hidden={!advancedOpen}>
            <label>eBay condition IDs (optional)<input placeholder="Any · comma-separated IDs" value={filters.conditionIds} onChange={e => setField('conditionIds', e.target.value)} /></label>
            <label>Folder<input value={folder} maxLength={60} onChange={e => setFolder(e.target.value)} /></label>
            <label>Title must include (optional)<input maxLength={656} placeholder="e.g. PSA 10, 1996" value={filters.titleIncludes} onChange={e => setField('titleIncludes', e.target.value)} aria-describedby="title-filter-help" /></label>
            <label>Title must exclude (optional)<input maxLength={656} placeholder="e.g. proxy, reprint" value={filters.titleExcludes} onChange={e => setField('titleExcludes', e.target.value)} aria-describedby="title-filter-help" /></label>
            <p className="helper-text title-filter-help" id="title-filter-help">Up to eight comma-separated phrases per field. All required phrases and none of the excluded phrases must appear as whole words in the listing title. Case is ignored and punctuation separates words (PSA-10 matches PSA 10). Title filters do not verify authenticity, grade or year.</p>
            <label className="original-request-field">Original request (optional)<input value={request} maxLength={1000} onChange={e => { setRequest(e.target.value); setAcknowledgeUnverified(false); }} placeholder="Defaults to your search keywords" /></label>
          </div>
          {unverifiedRequirements.length > 0 && <div className="notice search-limit-notice review-confirm"><strong>Review these limitations</strong><ul>{unverifiedMessages(unverifiedRequirements).map(message => <li key={message}>{message}</li>)}</ul><label className="review-choice"><input type="checkbox" checked={acknowledgeUnverified} onChange={event => setAcknowledgeUnverified(event.target.checked)} required /> I understand. Monitor the listing criteria only; I will verify the other requirements myself.</label></div>}
          <div className="search-actions">
            <p className="helper-text">Listing price excludes shipping and taxes; auction prices can change. Grade and year are search terms, not verified facts.</p>
            <div>
              {!editingId && <button type="button" className="secondary-button" disabled={busy || !keyword.trim()} onClick={saveForLater}>{manualDraftId ? 'Update saved search' : 'Save search'}</button>}
              {editingId && <button type="button" className="secondary-button" disabled={busy} onClick={resetForm}>Cancel editing</button>}
              <button className="primary-button" disabled={busy || !state || !keyword.trim() || (!editingId && active >= capacity) || (unverifiedRequirements.length > 0 && !acknowledgeUnverified)}>{editingId ? 'Save changes' : 'Start Ping'}</button>
            </div>
          </div>
        </form>
        {error && <p className="error" role="alert">{error}</p>}{formNotice && <p className="form-success" role="status">{formNotice}</p>}
        {state && active >= capacity && <p className="helper-text">All active slots are in use. Pause a Ping to activate another or save this search for later.</p>}
      </section>
      {heading}
      {state?.notifications.queueOverflow > 0 && <p className="error" role="alert">Some push alerts could not be queued. Your discoveries remain in the inbox.</p>}
      {state?.notifications.push && <div className="notice push-controls"><div><strong>Browser notifications</strong><p>{state.notifications.devices} connected device{state.notifications.devices === 1 ? '' : 's'}. Provider acceptance does not confirm display on your device.</p></div><div className="card-actions"><button type="button" className="secondary-button" disabled={busy || !supportsPush()} onClick={async () => {
        setBusy(true); setError('');
        try { const subscription = await enableBrowserPush(state.notifications.publicKey); await client('push/subscription', 'POST', subscription); await refreshState(); }
        catch (reason) { setError(reason.message); }
        finally { setBusy(false); }
      }}>Enable on this browser</button><button type="button" className="text-button" disabled={busy} onClick={async () => {
        if (await act('push/subscription', 'DELETE')) { setDelivery('silent'); try { await disconnectBrowserPush(); } catch { setError('Server notifications were disconnected. Check this browser’s notification settings too.'); } }
      }}>Disconnect this browser</button></div></div>}
      {state && <p className="helper-text monitor-caption">Checks are eligible every {state.limits.pollIntervalMinutes ?? 15} minute{(state.limits.pollIntervalMinutes ?? 15) === 1 ? '' : 's'}, subject to availability and budget. The first successful scan sets a silent baseline.</p>}
      {state && !pings.length && <div className="empty-card compact-empty"><h3>No active Pings yet</h3><p>Start a search above to monitor new listings.</p></div>}
      <div className="alert-list">{pings.map(p => <article className="alert-card" key={p.id}><div className="alert-card-top"><span className="draft-badge">{p.enabled ? 'Active' : 'Paused'} · {p.delivery === 'push' ? 'Push + inbox' : 'Silent Ping'}</span><span>{p.folder}</span></div><h3>{p.request}</h3><p>Search: “{p.keyword}”</p>{p.unsupportedSource ? <p>Legacy search · edit to use eBay before resuming.</p> : <p>{describeEbayCriteria(p.ebayCriteria)}</p>}{p.reviewRequired && <p className="notice">Paused for review. Edit and confirm the limitations before resuming.</p>}{Boolean(p.unverifiedRequirements?.length) && <p className="helper-text">Not verified: {unverifiedMessages(p.unverifiedRequirements).join(' ')}</p>}{!p.unsupportedSource && p.sourceIds.map(id => <CheckHealth key={id} ping={p} sourceId={id} sourceName={state.sources.find(s => s.id === id)?.name || id} />)}{p.delivery === 'push' && <p className="helper-text">{!state.notifications.devices ? 'No push devices connected; discoveries still reach your inbox.' : (() => { const latest = state.notifications.delivery.filter(event => event.pingId === p.id).at(-1); return latest ? ({ accepted: 'Latest push accepted by provider · device display unconfirmed', pending: 'Latest push queued · will retry if needed', sending: 'Latest push sending', failed: 'Latest push failed · discovery kept in inbox', cancelled: 'Latest push cancelled' }[latest.status]) : 'Push ready for new discoveries'; })()}</p>}<div className="card-actions"><button disabled={busy} className="text-button" onClick={() => editPing(p)}>Edit</button><button disabled={busy || p.unsupportedSource || p.reviewRequired || (!p.enabled && active >= capacity)} className="text-button" onClick={() => act('pings/' + p.id, 'PATCH', { enabled: !p.enabled })}>{p.enabled ? 'Pause' : 'Resume'}</button><button disabled={busy} className="text-button danger" onClick={() => act('pings/' + p.id, 'DELETE')}>Remove</button></div></article>)}</div>
    </>}
    {state && tab === 'inbox' && <>
      <div className="inbox-controls">
        <label className="inbox-search">Search discoveries<input type="search" value={inboxQuery} placeholder="Search by title, keyword or folder" maxLength={120} onChange={e => { setInboxQuery(e.target.value); setInboxLimit(30); }} /></label>
        <label>Folder<select value={selectedFolder} onChange={e => { setFilter(e.target.value); setInboxLimit(30); }}><option value="">All folders</option>{folders.map(f => <option key={f} value={f}>{f}</option>)}</select></label>
        <label>Sort by<select value={inboxOrder} onChange={e => { setInboxOrder(e.target.value); setInboxLimit(30); }}><option value="newest">Newest discoveries</option><option value="oldest">Oldest discoveries</option></select></label>
        <label className="inbox-saved"><input type="checkbox" checked={savedOnly} onChange={e => { setSavedOnly(e.target.checked); setInboxLimit(30); }} /> Saved only</label>
      </div>
      <div className="inbox-results"><p role="status">{visibleItems.length} of {items.length} discoveries{visibleItems.length > inboxLimit ? ` · showing ${inboxLimit}` : ''}</p>{(inboxQuery || selectedFolder || savedOnly || inboxOrder !== 'newest') && <button className="text-button" onClick={resetInboxFilters}>Clear filters</button>}</div>
      {!visibleItems.length && <div className="empty-card"><h3>{items.length ? 'No discoveries match these filters' : 'No discoveries here yet'}</h3><p>{items.length ? 'Try clearing your search or filters.' : 'Matches appear here after a successful source check. Check failures remain visible on Home.'}</p></div>}
      <div className="alert-list">{visibleItems.slice(0, inboxLimit).map(item => <article className="alert-card" key={item.pingId + item.id}><span className="eyebrow">{item.folder} · {item.sourceId}</span><h3><a href={item.link} target="_blank" rel="noopener noreferrer">{item.title}</a></h3><p className="discovery-price">{item.summary || (item.sourceId === 'ebay' ? 'Price unavailable at discovery' : '')}</p>{describeListingEvidence(item.listingEvidence) && <p className="discovery-evidence">{describeListingEvidence(item.listingEvidence)} <span>· at discovery</span></p>}<p className="helper-text">{item.matchedKeyword ? `Matched “${item.matchedKeyword}”` : 'Earlier discovery · original criteria not recorded'} · discovered {new Date(item.discoveredAt).toLocaleString()}{item.sourceId === 'ebay' && formatMoment(item.listedAt) && <> · listed {formatMoment(item.listedAt)}</>}</p>{Boolean(item.matchedUnverifiedRequirements?.length) && <p className="helper-text">Other requested requirements were not verified.</p>}{item.matchedEbayCriteria && <details className="discovery-criteria"><summary>Search filters at discovery</summary><p>{describeEbayCriteria(item.matchedEbayCriteria)}</p>{item.matchedRequest && <p>Original request: {item.matchedRequest}</p>}{Boolean(item.matchedUnverifiedRequirements?.length) && <p>Not verified: {unverifiedMessages(item.matchedUnverifiedRequirements).join(' ')}</p>}</details>}<div className="card-actions">{[['saved', item.saved ? 'Unsave' : 'Save'], ['useful', 'Useful'], ['not-useful', 'Not useful']].map(([value, label]) => <button key={value} className="text-button" disabled={busy} aria-pressed={value === 'saved' ? item.saved : item.feedback === value} onClick={() => act(`pings/${item.pingId}/feedback`, 'POST', { itemId: item.id, value: item.feedback === value ? 'none' : value })}>{label}</button>)}</div></article>)}</div>
      {visibleItems.length > inboxLimit && <button className="secondary-button inbox-more" onClick={() => setInboxLimit(limit => limit + 30)}>Show more discoveries</button>}
      <p className="helper-text">Keep up to 100 saved discoveries per Ping. The 100 most recent unsaved discoveries are retained separately. Listing details and prices may have changed since discovery.</p>
    </>}
  </section>;
}
