import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAlerts, createDraft, sourceReadiness } from "../src/alertDrafts.js";
import { buildSearchPlan } from "../src/searchPlanner.js";

test("legacy alerts migrate to honest drafts, even when enabled", () => {
  const [alert] = normalizeAlerts([{ id: "old-1", keyword: "Pikachu", url: "https://example.com/items", enabled: true }]);
  assert.equal(alert.status, "draft");
  assert.equal(alert.request, "Pikachu");
  assert.equal(alert.sources[0].name, "example.com");
});

test("invalid stored values cannot crash draft rendering", () => {
  assert.deepEqual(normalizeAlerts(null), []);
  assert.deepEqual(normalizeAlerts([null, "bad", {}, { id: "valid", request: "News", sources: "oops", status: "active" }]).map(a => [a.id, a.status, a.sources]), [["valid", "draft", []]]);
});

test("draft includes only selected sources and never claims to be active", () => {
  const plan = buildSearchPlan("Find Pikachu under $100");
  const draft = createDraft(plan, ["ebay"], null, "2026-10-14T00:00:00.000Z");
  assert.equal(draft.status, "draft");
  assert.deepEqual(draft.sources.map(s => s.id), ["ebay"]);
  assert.equal(draft.keyword, "Pikachu");
  assert.equal(draft.ebayCriteria.maxPrice, 100);
  assert.equal(draft.createdAt, "2026-10-14T00:00:00.000Z");
  assert.throws(() => createDraft(plan, []), /Choose at least one/);
});

test("editing preserves the original id and created date", () => {
  const plan = buildSearchPlan("Find Pikachu under $100");
  const previous = createDraft(plan, ["ebay"], null, "2026-10-14T00:00:00.000Z");
  const updated = createDraft(plan, ["ebay"], previous, "2026-10-15T00:00:00.000Z");
  assert.equal(updated.id, previous.id);
  assert.equal(updated.createdAt, previous.createdAt);
  assert.equal(updated.updatedAt, "2026-10-15T00:00:00.000Z");
});

test("source readiness never implies a live connection", () => {
  assert.match(sourceReadiness({ mode: "rss" }), /not connected/);
  assert.equal(sourceReadiness({ mode: "integration-required" }), "Integration required");
});

test('search-first drafts preserve actual manually chosen filters and folder across edits', async () => {
  const { createSearchDraft } = await import('../src/alertDrafts.js');
  const input = { request: 'Find Pikachu under $350', keyword: 'Pikachu PSA 10', ebayCriteria: { maxPrice: 275, country: 'JP', buyingOption: 'FIXED_PRICE', conditionIds: [4000, 3000], titleIncludes: ['PSA 10','1996'], titleExcludes: ['Reprint'] }, folder: 'Cards' };
  const first = createSearchDraft(input);
  assert.equal(first.manualSearch, true);
  assert.equal(first.status, 'draft');
  assert.equal(first.ebayCriteria.maxPrice, 275);
  assert.deepEqual(first.ebayCriteria.conditionIds, [3000, 4000]);
  const updated = createSearchDraft({ ...input, ebayCriteria: { ...input.ebayCriteria, maxPrice: 300 } }, first);
  assert.equal(updated.id, first.id);
  assert.equal(updated.folder, 'Cards');
  assert.equal(updated.ebayCriteria.maxPrice, 300);
  const restored=normalizeAlerts(JSON.parse(JSON.stringify([updated])))[0];
  assert.equal(restored.manualSearch,true);
  assert.deepEqual(restored.ebayCriteria.titleIncludes,['1996','psa 10']);
  assert.deepEqual(restored.ebayCriteria.titleExcludes,['reprint']);
  assert.throws(() => createSearchDraft({ keyword: '  ' }), /keywords/);
  assert.throws(() => createSearchDraft({ keyword: 'watch', ebayCriteria: { minPrice: 100, maxPrice: 10 } }), /Minimum/);
});

test('manual draft flags unsupported requirements in keyword even when request is different', async () => {
  const { createSearchDraft } = await import('../src/alertDrafts.js');
  const draft = createSearchDraft({ request: 'Rare cards', keyword: 'PSA 10 Pikachu pop below 100', ebayCriteria: {} });
  assert.deepEqual(draft.unverifiedRequirements, ['population']);
  assert.equal(draft.keyword, 'PSA 10 Pikachu pop below 100');
});
