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

test('grading population limits never become listing-price bounds', () => {
  for (const population of ['with a population below 100', 'population of less than 100', 'population: 100 or fewer', 'pop under 100', 'pop 1', 'low-pop']) {
    const p = buildSearchPlan('Find Pikachu PSA 10 ' + population);
    assert.equal(p.keyword, 'Pikachu PSA 10', population);
    assert.deepEqual(p.ebayCriteria, { marketplace: 'EBAY_US' }, population);
    assert.deepEqual(p.unverifiedRequirements, ['population'], population);
  }
  const p = buildSearchPlan('Find Pikachu PSA 10 with a population under 100 and under $350');
  assert.equal(p.ebayCriteria.maxPrice, 350);
  assert.equal(p.keyword, 'Pikachu PSA 10');
});

test('shipping and delivered cost requirements are not silently treated as item-price filters', () => {
  for (const phrase of ['under $350 including shipping to Korea', 'under $350 shipped to Korea', 'shipping cost under $20', 'under $350 shipped', 'total cost below $350', 'with free shipping under $350']) {
    const p = buildSearchPlan('Find Seiko ' + phrase);
    assert.equal(p.keyword, 'Seiko', phrase);
    assert.deepEqual(p.ebayCriteria, { marketplace: 'EBAY_US' }, phrase);
    assert.deepEqual(p.unverifiedRequirements, ['shipping'], phrase);
  }
  const p = buildSearchPlan('Find Seiko under $350 from Japan shipping to Korea');
  assert.equal(p.ebayCriteria.country, 'JP');
  assert.equal(p.ebayCriteria.maxPrice, undefined);
});

test('complex collector request preserves request, and warns without inventing external verification', () => {
  const request = 'Find any original Japanese Pokémon card from 1996, graded PSA 10, with a population below 100, costing less than $350 including shipping to Korea.';
  const p = buildSearchPlan(request);
  assert.equal(p.request, request);
  assert.equal(p.criteria.year, 1996);
  assert.equal(p.criteria.grade, 10);
  assert.deepEqual(p.unverifiedRequirements, ['population','shipping']);
  assert.equal(p.ebayCriteria.maxPrice, undefined);
  assert.equal(p.ebayCriteria.country, undefined);
  assert.doesNotMatch(p.keyword, /population|350|shipping|Korea|costing/i);
});

test('product names are not mistaken for population or delivery requirements', () => {
  for (const keyword of ['Funko Pop','shipping container','delivery van','PSA 10 Funko Pop']) {
    const p = buildSearchPlan('Find ' + keyword + ' under $50');
    assert.equal(p.keyword, keyword);
    assert.equal(p.ebayCriteria.maxPrice, 50);
    assert.deepEqual(p.unverifiedRequirements, []);
  }
});

test('ambiguous population wording requires review rather than a guessed USD filter', () => {
  const p = buildSearchPlan('Find PSA 10 Pikachu with population preferably below 100');
  assert.equal(p.ebayCriteria.maxPrice, undefined);
  assert.deepEqual(p.unverifiedRequirements, ['population']);
});
