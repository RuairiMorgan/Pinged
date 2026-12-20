// Local browsing of retained discoveries. No provider requests, criteria
// changes, price conversions or cross-shopping-currency comparisons.
export function filterDiscoveries(items, { folder = '', savedOnly = false, query = '', order = 'newest' } = {}) {
  const terms = query.normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const time = item => Date.parse(item.discoveredAt) || 0;
  return items.filter(item => {
    if (folder && item.folder !== folder) return false;
    if (savedOnly && !item.saved) return false;
    const searchable = [item.title, item.matchedKeyword, item.matchedRequest, item.folder].filter(Boolean).join(' ').normalize('NFKC').toLocaleLowerCase();
    return terms.every(term => searchable.includes(term));
  }).sort((a, b) => order === 'oldest' ? time(a) - time(b) : time(b) - time(a));
}

export function describeListingEvidence(evidence) {
  if (!evidence) return '';
  const parts = [];
  if (evidence.country) parts.push('Item location: ' + evidence.country);
  if (evidence.conditionId) parts.push('Condition ID: ' + evidence.conditionId);
  const labels = { FIXED_PRICE: 'Buy It Now', AUCTION: 'Auction', BEST_OFFER: 'Best Offer', CLASSIFIED_AD: 'Classified ad' };
  const options = (evidence.buyingOptions || []).map(option => labels[option]).filter(Boolean);
  if (options.length) parts.push(options.join(' / '));
  return parts.join(' · ');
}
