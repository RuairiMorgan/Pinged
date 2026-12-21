import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEbayCriteria, providerEbayCriteria, matchesTitlePhrases, describeEbayCriteria } from '../src/ebayCriteria.js';

test('optional title rules are normalized, deduplicated and order-independent', () => {
  const criteria=normalizeEbayCriteria({titleIncludes:[' PSA-10 ','１９９６','PSA 10'],titleExcludes:['Reprint','Proxy','proxy']});
  assert.deepEqual(criteria,{marketplace:'EBAY_US',currency:'USD',titleIncludes:['1996','psa 10'],titleExcludes:['proxy','reprint']});
  assert.deepEqual(normalizeEbayCriteria({titleIncludes:['PSA 10','1996'],titleExcludes:['proxy','reprint']}),criteria);
  assert.deepEqual(normalizeEbayCriteria({titleIncludes:[],titleExcludes:[]}),normalizeEbayCriteria());
  assert.match(describeEbayCriteria(criteria),/Title requires: 1996, psa 10 · Title excludes: proxy, reprint/);
  assert.deepEqual(providerEbayCriteria(criteria),normalizeEbayCriteria());
});

test('whole-word title phrase matching requires every phrase and excludes any forbidden phrase', () => {
  const criteria=normalizeEbayCriteria({titleIncludes:['PSA 10','1996'],titleExcludes:['proxy','reprint','lot']});
  for(const title of ['1996 Pikachu PSA-10','ＰＳＡ １０ / １９９６ card','PSA 10 1996 Lotus']) assert.equal(matchesTitlePhrases(title,criteria),true,title);
  for(const title of ['1996 Pikachu PSA 100','1996 Pikachu PSA10','1996 proxy PSA-10','1996 Pikachu PSA-10 reprint','PSA 10 1996 card lot','Pikachu PSA 10','1996 PSA 9','1996 PSA card 10']) assert.equal(matchesTitlePhrases(title,criteria),false,title);
  assert.equal(matchesTitlePhrases('1996 PSA 9',normalizeEbayCriteria()),true);
  assert.equal(matchesTitlePhrases('한국 카드 PSA 10',normalizeEbayCriteria({titleIncludes:['한국 카드']})),true);
  assert.equal(matchesTitlePhrases('日本語 ポケモン',normalizeEbayCriteria({titleExcludes:['ポケモン']})),false);
});

test('invalid or contradictory local title criteria fail closed', () => {
  for(const value of ['PSA 10',null,[123],[''],['---'],['x'.repeat(81)],Array(9).fill('word'),Array(1)]) {
    assert.throws(()=>normalizeEbayCriteria({titleIncludes:value}),/title phrase/i);
  }
  assert.throws(()=>normalizeEbayCriteria({titleIncludes:['PSA 10'],titleExcludes:['psa']}),/required title phrase contains an excluded phrase/);
  assert.doesNotThrow(()=>normalizeEbayCriteria({titleIncludes:['PSA 10'],titleExcludes:['PSA 10 proxy']}));
});
