import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchPlan, PLAN_LIMITS } from '../src/searchPlanner.js';

test('collectible query preserves grade and year as keywords and extracts price and buying option', () => {
  const p = buildSearchPlan('Find 1996 Japanese Pikachu PSA 10 under $500 Buy It Now');
  assert.equal(p.category, 'collectibles');
  assert.deepEqual(p.criteria, { year: 1996, gradeCompany: 'PSA', grade: 10, minPrice: null, maxPrice: 500, currency: 'USD' });
  assert.equal(p.keyword, '1996 Japanese Pikachu PSA 10');
  assert.deepEqual(p.ebayCriteria, { marketplace: 'EBAY_US', maxPrice: 500, buyingOption: 'FIXED_PRICE' });
  assert.deepEqual(p.recommendedSources.map(s => s.id), ['ebay']);
  assert.equal(p.schedule.intervalHours, 0.25);
  assert.equal(p.status, 'draft');
});

test('extracts price range, explicit country and auction option', () => {
  const p = buildSearchPlan('Find vintage Seiko above £30 below £200 from Japan auctions only');
  assert.equal(p.keyword, 'vintage Seiko');
  assert.deepEqual(p.ebayCriteria, { marketplace: 'EBAY_GB', minPrice: 30, maxPrice: 200, buyingOption: 'AUCTION', country: 'JP' });
});

test('unsupported or conflicting currencies require manual review rather than silent conversion', () => {
  for (const request of ['Find watch under ₩100,000', 'Find watch above $100 below £200']) {
    const p = buildSearchPlan(request);
    assert.equal(p.requiresPriceReview, true);
    assert.equal(p.ebayCriteria.maxPrice, undefined);
    assert.equal(p.ebayCriteria.minPrice, undefined);
  }
});

test('all drafts recommend only eBay, including generic requests', () => {
  assert.deepEqual(buildSearchPlan('latest climate news').recommendedSources.map(s => s.id), ['ebay']);
  assert.deepEqual(buildSearchPlan('Pokémon card').recommendedSources.map(s => s.id), ['ebay']);
});

test('invalid requests and plans are rejected', () => {
  assert.throws(() => buildSearchPlan(' '));
  assert.throws(() => buildSearchPlan('Pikachu', 'enterprise'));
  assert.throws(() => buildSearchPlan('Pikachu', 'pro'));
});

test('eBay-only limit matches actual capabilities', () => {
  assert.equal(PLAN_LIMITS.free.maxAlerts, 3);
  assert.equal(PLAN_LIMITS.free.maxSourcesPerAlert, 1);
  assert.deepEqual(Object.keys(PLAN_LIMITS), ['free']);
});
