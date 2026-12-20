// Conservative free, local recognition of requests we cannot enforce through
// the current Browse search. These warnings are not an exhaustive AI parser.
export const UNVERIFIED_REQUIREMENTS = Object.freeze({
  population: 'Grading population (including low-pop counts) is not checked against a grading database.',
  shipping: 'Shipping availability, delivery costs, taxes and total delivered price are not verified. Any price filter applies to the listing price only.'
});
const POP_CONTEXT = /\b(?:PSA|BGS|CGC|SGC)(?:\b|(?=\d))|\b(?:graded cards?|trading cards?|pikachu|charizard|pok[eé]mon)\b/i;
const COMPARISON = '(?:under|below|less than|fewer than|no more than|at most|exactly|up to|over|above|at least|max(?:imum)?|min(?:imum)?|of|is|must be|[<>]=?|=)';
const COUNT = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?![\\d.])';
const COUNTRIES = '(?:South Korea|North Korea|United Kingdom|United States|New Zealand|Hong Kong|South Africa|Korea|Japan|Ireland|Germany|Australia|Canada|France|Italy|Spain|China|Singapore|Thailand|UK|USA|US|KR|JP|GB|IE|DE|AU|CA)';
const MONEY = '(?:(?:USD|GBP|EUR|AUD|CAD|KRW|JPY)\\s*|[$£€₩¥])?\\d[\\d,]*(?:\\.\\d{1,2})?(?:\\s*(?:USD|GBP|EUR|AUD|CAD|KRW|JPY))?';
const WITH = '(?:\\b(?:with|having|and)\\s+(?:an?\\s+)?)?';

export function reviewSearchRequest(request) {
  if (typeof request !== 'string') return { queryText: '', unverifiedRequirements: [] };
  let text = request;
  const flags = new Set();
  const omit = (pattern, code) => { text = text.replace(pattern, () => { flags.add(code); return ' '; }); };
  // "Pop" alone can be a product name (Funko Pop). Only interpret the
  // abbreviation in a graded/trading-card context and with population syntax.
  const pop = POP_CONTEXT.test(request) && !/\bfunko\s+pop\b/i.test(request) ? '(?:population(?:\\s+count)?|pop)' : 'population(?:\\s+count)?';
  omit(new RegExp(WITH + '\\b' + pop + '\\s*:?\\s*(?:' + COMPARISON + '\\s*){0,2}' + COUNT + '\\b(?:\\s+or\\s+(?:less|fewer|more))?', 'gi'), 'population');
  omit(new RegExp(WITH + '\\b(?:low|small|rare)[ -]+' + pop + '\\b', 'gi'), 'population');

  const ambiguousPopulation = POP_CONTEXT.test(request) && new RegExp('\\b' + pop + '\\b', 'i').test(text);
  if (ambiguousPopulation) flags.add('population');

  // Remove recognized destination and cost language before the price parser.
  // Other destination wording is flagged but left for keyword review; it is not guessed or silently treated
  // as item location. The original full request always remains visible.
  omit(new RegExp(WITH + '\\b(?:including|inclusive of|incl\\.?|with)\\s+(?:shipping|postage|delivery)(?:\\s+(?:and|&)\\s+(?:tax(?:es)?|duties|fees))?(?:\\s+to\\s+' + COUNTRIES + ')?\\b', 'gi'), 'shipping');
  omit(new RegExp(WITH + '\\b(?:free\\s+(?:shipping|postage|delivery)|(?:ships?|shipped|shipping|delivered|delivery|postage)\\s+to\\s+' + COUNTRIES + ')\\b', 'gi'), 'shipping');
  omit(new RegExp(WITH + '\\b(?:shipping|postage|delivery)(?:\\s+(?:costs?|fees?))?\\s*' + COMPARISON + '\\s*' + MONEY, 'gi'), 'shipping');
  if (/\b(?:ships?|shipped|shipping|delivered|delivery|postage)\s+to\b/i.test(text)) flags.add('shipping');
  omit(/\b(?:all[ -]in(?:\s+(?:price|cost|budget))?|landed\s+(?:price|cost)|total\s+(?:price|cost|budget)|including\s+(?:tax(?:es)?|duties)|tax(?:es)?\s+included|shipping\s+included)\b/gi, 'shipping');
  // Common suffix "under $350 shipped", without treating "shipping
  // container" or "delivery van" as a delivery request.
  omit(/\b(?:shipped|delivered)\s*(?=$|[,.!?;])/gi, 'shipping');
  return { queryText: text, unverifiedRequirements: [...flags].sort(), ambiguousPopulation };
}

export function unverifiedMessages(requirements = []) {
  return requirements.filter(code => Object.hasOwn(UNVERIFIED_REQUIREMENTS, code)).map(code => UNVERIFIED_REQUIREMENTS[code]);
}


// A manual keyword can contain requirements as well as the original request.
// Review both, so changing an explicit keyword cannot bypass acknowledgement.
export function reviewRequirements(...texts) {
  return [...new Set(texts.flatMap(text => reviewSearchRequest(text).unverifiedRequirements))].sort();
}
