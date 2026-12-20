import { MARKETPLACES } from './ebayCriteria.js';
import { reviewSearchRequest } from './searchReview.js';

// A transparent rule-based draft; the user must confirm the actual query and filters.
export const SOURCE_CATALOG = Object.freeze({
  ebay: { id: 'ebay', name: 'eBay', url: 'https://www.ebay.com', mode: 'ebay-api' }
});
export const PLAN_LIMITS = Object.freeze({
  free: Object.freeze({ intervalHours: 0.25, maxAlerts: 3, maxSourcesPerAlert: 1 })
});
const PRICE = /\b(?:under|below|less than|max(?:imum)?|up to|over|above|at least|min(?:imum)?)\s*(?:(USD|GBP|EUR|AUD|CAD|KRW|JPY)\s*|([$£€₩¥]))?([\d,]+(?:\.\d{1,2})?)(?:\s*(USD|GBP|EUR|AUD|CAD|KRW|JPY))?/gi;
const CURRENCY = { '$': 'USD', '£': 'GBP', '€': 'EUR', '₩': 'KRW', '¥': 'JPY' };
const LOCATIONS = { japan: 'JP', korea: 'KR', 'south korea': 'KR', ireland: 'IE', 'united kingdom': 'GB', uk: 'GB', 'united states': 'US', usa: 'US', germany: 'DE', australia: 'AU', canada: 'CA' };

export function buildSearchPlan(description, plan = 'free') {
  if (typeof description !== 'string' || !description.trim()) throw new Error('Describe what to find');
  if (!Object.hasOwn(PLAN_LIMITS, plan)) throw new Error('Unknown plan');
  const request = description.trim().slice(0, 1000);
  const category = /pok[eé]mon|pikachu|psa\s*\d+|trading card|graded card|charizard/i.test(request) ? 'collectibles' : 'general';
  const grade = request.match(/\b(PSA|BGS|CGC)\s*(10|[1-9])\b/i);
  const { queryText, unverifiedRequirements, ambiguousPopulation } = reviewSearchRequest(request);
  const hasShipping = unverifiedRequirements.includes('shipping');
  let maxPrice = null, minPrice = null, currency = null, conflictingCurrency = false;
  let keyword = queryText.replace(PRICE, (match, before, symbol, amount, after) => {
    // If population wording remains unparsed, a bare numeric comparator
    // could refer to that count. Keep it for review instead of inventing USD.
    if (ambiguousPopulation && !before && !symbol && !after) return match;
    const code = (before || after || CURRENCY[symbol] || 'USD').toUpperCase();
    if (currency && currency !== code) conflictingCurrency = true;
    currency = code;
    const amountValue = Number(amount.replaceAll(',', ''));
    if (!hasShipping) {
      if (/^(?:over|above|at least|min)/i.test(match)) minPrice = amountValue;
      else maxPrice = amountValue;
    }
    return ' ';
  });
  const location = keyword.match(/\b(?:located in|seller in|item location(?: in|:)?|from)\s+(south korea|united kingdom|united states|japan|korea|ireland|uk|usa|germany|australia|canada)\b/i);
  if (location) keyword = keyword.replace(location[0], ' ');
  const buyNow = /\bbuy[ -]it[ -]now\b|\bfixed[ -]price\b/i.test(keyword);
  const auction = /\bauction(?:s)? only\b/i.test(keyword);
  keyword = keyword.replace(/\bbuy[ -]it[ -]now\b|\bfixed[ -]price\b|\bauctions? only\b/gi, ' ')
    .replace(/^\s*(?:please\s+)?(?:find|show me|watch for|looking for|alert me (?:about|when)|ping me (?:about|when)|keep me updated on)\s+/i, '')
    .replace(/\b(?:on eBay|for sale)\b/gi, ' ')
    .replace(/\b(?:and\s+)?(?:costing|priced|with a price of)\s*(?=$|[,.;!?])/gi, '')
    .replace(/\s+/g, ' ').replace(/^[,.;\s]+|[,.;?!\s]+$/g, '')
    .replace(/\s+(?:with|and|having)$/i, '').trim();
  const marketplace = Object.keys(MARKETPLACES).find(key => MARKETPLACES[key].currency === (currency || 'USD')) || 'EBAY_US';
  const requiresPriceReview = !hasShipping && (conflictingCurrency || Boolean(currency && MARKETPLACES[marketplace].currency !== currency));
  const year = keyword.match(/\b(19\d{2}|20\d{2})\b/);
  return {
    request, category,
    criteria: { year: year ? Number(year[1]) : null, gradeCompany: grade?.[1]?.toUpperCase() || null, grade: grade ? Number(grade[2]) : null, minPrice, maxPrice, currency },
    keyword,
    ebayCriteria: { marketplace, ...(requiresPriceReview ? {} : { ...(minPrice !== null ? { minPrice } : {}), ...(maxPrice !== null ? { maxPrice } : {}) }), ...(buyNow !== auction ? { buyingOption: buyNow ? 'FIXED_PRICE' : 'AUCTION' } : {}), ...(location ? { country: LOCATIONS[location[1].toLowerCase()] } : {}) },
    requiresPriceReview, unverifiedRequirements,
    recommendedSources: [SOURCE_CATALOG.ebay],
    alternativeSources: [],
    schedule: { intervalHours: PLAN_LIMITS[plan].intervalHours },
    limits: PLAN_LIMITS[plan],
    status: 'draft',
    disclaimer: 'Review your query and filters. eBay search terms are not independent verification of grade, year or authenticity.'
  };
}
