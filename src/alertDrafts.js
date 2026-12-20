import { normalizeEbayCriteria } from './ebayCriteria.js';
import { reviewRequirements } from './searchReview.js';
import { SOURCE_CATALOG } from './searchPlanner.js';

// Pure draft helpers: no saved alert is considered actively monitored.
export const STORAGE_KEY = "pinged.alerts.v2";
export const LEGACY_STORAGE_KEY = "pinged.alerts.v1";

export function normalizeAlerts(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(item => item && typeof item === "object" && typeof item.id === "string")
    .map(item => {
      if (typeof item.request === "string") {
        return { ...item, status: "draft", sources: Array.isArray(item.sources) ? item.sources.filter(source => source && typeof source === "object" && typeof source.name === "string") : [] };
      }
      // Migrate the first URL/keyword prototype without pretending its enabled flag meant monitoring.
      const url = typeof item.url === "string" ? item.url : "";
      let name = url;
      try { name = new URL(url).hostname; } catch { /* Keep the original text. */ }
      return {
        id: item.id,
        request: typeof item.keyword === "string" ? item.keyword : "Legacy alert",
        category: "general",
        criteria: {},
        sources: url ? [{ id: `legacy-${item.id}`, name, url, mode: "integration-required" }] : [],
        createdAt: null,
        updatedAt: null,
        status: "draft"
      };
    });
}

export function sourceReadiness(source) {
  if (source?.mode === "ebay-api") return "Browse API · live access requires configuration";
  return source?.mode === "rss" ? "RSS candidate · not connected" : "Integration required";
}

export function createDraft(plan, selectedIds, previous = null, now = new Date().toISOString()) {
  if (!plan || typeof plan.request !== "string" || !plan.request.trim()) {
    throw new Error("Describe what you want to follow.");
  }
  const ids = new Set(selectedIds);
  const sources = [...(plan.recommendedSources || []), ...(plan.alternativeSources || [])]
    .filter(source => ids.has(source.id));
  if (!sources.length) throw new Error("Choose at least one suggested source.");
  return {
    id: previous?.id || crypto.randomUUID(),
    request: plan.request,
    category: plan.category,
    criteria: plan.criteria,
    keyword: plan.keyword,
    ebayCriteria: plan.ebayCriteria,
    requiresPriceReview: plan.requiresPriceReview,
    unverifiedRequirements: plan.unverifiedRequirements || [],
    sources,
    createdAt: previous?.createdAt || now,
    updatedAt: now,
    status: "draft"
  };
}


// Manually entered filters are the source of truth for a search-first draft.
// They must not be interpreted again by the natural-language planner.
export function createSearchDraft(input, previous = null, now = new Date().toISOString()) {
  const keyword = typeof input?.keyword === 'string' ? input.keyword.trim() : '';
  if (!keyword || keyword.length > 100) throw new Error('Enter search keywords (up to 100 characters).');
  const request = typeof input.request === 'string' && input.request.trim() ? input.request.trim() : keyword;
  if (request.length > 1000) throw new Error('The original request must be at most 1,000 characters.');
  const folder = typeof input.folder === 'string' ? input.folder.trim() : '';
  if (folder.length > 60) throw new Error('Folder must be at most 60 characters.');
  return {
    id: previous?.id || crypto.randomUUID(),
    request, keyword, category: previous?.category || 'general',
    criteria: {}, ebayCriteria: normalizeEbayCriteria(input.ebayCriteria),
    folder: folder || 'Discoveries', manualSearch: true,
    requiresPriceReview: false, unverifiedRequirements: reviewRequirements(request, keyword),
    sources: [SOURCE_CATALOG.ebay], createdAt: previous?.createdAt || now,
    updatedAt: now, status: 'draft'
  };
}
