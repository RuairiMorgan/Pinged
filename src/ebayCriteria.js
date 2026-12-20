// Shared persisted search contract. All fields are optional except the marketplace,
// which defaults to eBay US. Currency follows the chosen marketplace.
export const MARKETPLACES = Object.freeze({
  EBAY_US: { name: 'United States', currency: 'USD' },
  EBAY_GB: { name: 'United Kingdom', currency: 'GBP' },
  EBAY_DE: { name: 'Germany', currency: 'EUR' },
  EBAY_AU: { name: 'Australia', currency: 'AUD' },
  EBAY_CA: { name: 'Canada', currency: 'CAD' },
  EBAY_IE: { name: 'Ireland', currency: 'EUR' }
});
export function normalizeEbayCriteria(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid eBay search filters.');
  const marketplace = input.marketplace ?? 'EBAY_US';
  if (!Object.hasOwn(MARKETPLACES, marketplace)) throw new Error('Choose a supported eBay marketplace.');
  const currency = MARKETPLACES[marketplace].currency;
  if (input.currency !== undefined && input.currency !== currency) throw new Error('Price currency must match the marketplace.');
  const result = { marketplace, currency };
  for (const key of ['minPrice', 'maxPrice']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'number' || !Number.isFinite(input[key]) || input[key] < 0 || input[key] > 1e9) throw new Error('Enter a valid non-negative price.');
    result[key] = input[key];
  }
  if (result.minPrice !== undefined && result.maxPrice !== undefined && result.minPrice > result.maxPrice) throw new Error('Minimum price cannot exceed maximum price.');
  if (input.buyingOption !== undefined) {
    if (!['FIXED_PRICE', 'AUCTION', 'ANY'].includes(input.buyingOption)) throw new Error('Choose Buy It Now, Auction, both, or the eBay default.');
    result.buyingOption = input.buyingOption;
  }
  if (input.country !== undefined) {
    if (typeof input.country !== 'string' || !/^[A-Z]{2}$/.test(input.country)) throw new Error('Item location must be a two-letter country code.');
    result.country = input.country;
  }
  if (input.conditionIds !== undefined) {
    if (!Array.isArray(input.conditionIds) || !input.conditionIds.length || input.conditionIds.length > 20 ||
      input.conditionIds.some(id => !Number.isInteger(id) || id < 1 || id > 999999)) throw new Error('Enter valid eBay condition IDs.');
    result.conditionIds = [...new Set(input.conditionIds)].sort((a, b) => a - b);
  }
  return result;
}

export function describeEbayCriteria(criteria = {}) {
  const c = normalizeEbayCriteria(criteria);
  const parts = [MARKETPLACES[c.marketplace].name];
  if (c.minPrice !== undefined) parts.push('From ' + c.minPrice + ' ' + c.currency);
  if (c.maxPrice !== undefined) parts.push('Up to ' + c.maxPrice + ' ' + c.currency);
  parts.push(c.buyingOption === 'AUCTION' ? 'Auction' : c.buyingOption === 'FIXED_PRICE' ? 'Buy It Now' : c.buyingOption === 'ANY' ? 'Buy It Now + auction' : 'Buy It Now (eBay default)');
  if (c.country) parts.push('Item location: ' + c.country);
  if (c.conditionIds) parts.push('Condition: ' + c.conditionIds.join(', '));
  return parts.join(' · ');
}
