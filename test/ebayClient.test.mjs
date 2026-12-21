import test from 'node:test';
import assert from 'node:assert/strict';
import {createEbayClient} from '../server/ebayClient.mjs';
const json = (data,status=200) => new Response(JSON.stringify(data),{status});
test('caches OAuth token and normalizes search results',async()=>{
  const calls=[];
  const client=createEbayClient({clientId:'test',clientSecret:'test',fetchImpl:async(url,options)=>{
    calls.push([String(url),options]);
    return String(url).includes('/oauth2/token') ? json({access_token:'mock',expires_in:7200}) : json({total:1,itemSummaries:[{itemId:'v1|123|0',title:'Card',price:{value:'20.00',currency:'USD'},buyingOptions:['FIXED_PRICE'],conditionId:'3000',itemLocation:{country:'JP'}}]});
  }});
  const result=await client.search({query:'PSA 10'});
  await client.search({query:'watch'});
  assert.equal(calls.length,3);
  assert.equal(result.items[0].price,'20.00');
  assert.equal(result.items[0].listedAt,null);
  assert.deepEqual(result.items[0].buyingOptions,['FIXED_PRICE']);
  assert.equal(result.items[0].conditionId,'3000');
  assert.equal(result.items[0].country,'JP');
  assert.equal(calls[1][1].headers.Authorization,'Bearer mock');
});
test('rejects invalid query without network',async()=>{
  const client=createEbayClient({fetchImpl:()=>assert.fail('unexpected network')});
  await assert.rejects(client.search({query:' '}),/Invalid search query/);
});
test('reports rate limiting without pretending results are empty',async()=>{
  const client=createEbayClient({clientId:'test',clientSecret:'test',fetchImpl:async(url)=>String(url).includes('/oauth2/token')?json({access_token:'mock',expires_in:7200}):json({},429)});
  await assert.rejects(client.search({query:'watch'}),/429/);
});
test('refreshes token once on unauthorized search',async()=>{
  let tokens=0, searches=0;
  const client=createEbayClient({clientId:'test',clientSecret:'test',fetchImpl:async(url)=>{
    if(String(url).includes('/oauth2/token')) return json({access_token:String(++tokens),expires_in:7200});
    return ++searches===1?json({},401):json({total:0});
  }});
  assert.deepEqual(await client.search({query:'watch'}),{items:[],total:0});
  assert.equal(tokens,2);
});

test('encodes advanced filters',async()=>{
 let search;
 const client=createEbayClient({clientId:'test',clientSecret:'test',fetchImpl:async(url)=>{
  if(String(url).includes('/oauth2/token')) return json({access_token:'mock',expires_in:7200});
  search=new URL(url); return json({total:0});
 }});
 await client.search({query:'PSA 10',maxPrice:350,buyingOption:'FIXED_PRICE',conditionIds:[3000],country:'JP'});
 assert.equal(search.searchParams.get('filter'),'price:[..350],priceCurrency:USD,buyingOptions:{FIXED_PRICE},conditionIds:{3000},itemLocationCountry:JP');
 await client.search({query:'watch',minPrice:100,buyingOption:'ANY'});
 assert.equal(search.searchParams.get('filter'),'price:[100],priceCurrency:USD,buyingOptions:{FIXED_PRICE|AUCTION}');
 await assert.rejects(client.search({query:'watch',minPrice:100,maxPrice:50}),/Invalid price range/);
});

test('rejects successful HTTP responses with invalid listing data instead of accepting an empty scan', async () => {
  for (const data of [{}, {total:1}, {total:1,itemSummaries:[null]}, {total:0,errors:[{}]}, {total:-1,itemSummaries:[]}]) {
    const client=createEbayClient({clientId:'id',clientSecret:'secret',fetchImpl:async url=>String(url).includes('/oauth2/token')?json({access_token:'mock',expires_in:7200}):json(data)});
    await assert.rejects(client.search({query:'watch'}),/Invalid eBay search response|Incomplete eBay result/);
  }
});

test('oversized OAuth response fails before a Browse request and cancels the stream', async () => {
  let calls = 0, cancelled = false;
  const client = createEbayClient({ clientId:'id', clientSecret:'secret', fetchImpl: async () => {
    calls++;
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(64 * 1024 + 1)); },
      cancel() { cancelled = true; }
    }));
  }});
  await assert.rejects(client.search({query:'watch'}), /response too large/);
  assert.equal(calls, 1);
  assert.equal(cancelled, true);
});

test('Browse body limit applies to actual streamed bytes, even with a small content length', async () => {
  let calls = 0, cancelled = false;
  const client = createEbayClient({clientId:'id',clientSecret:'secret',fetchImpl:async url=>{
    calls++;
    if(String(url).includes('/oauth2/token')) return json({access_token:'mock',expires_in:7200});
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024)); controller.enqueue(Uint8Array.of(1)); },
      cancel() { cancelled = true; }
    }), {headers:{'content-length':'1'}});
  }});
  await assert.rejects(client.search({query:'watch'}), /response too large/);
  assert.equal(calls,2);
  assert.equal(cancelled,true);
});

test('invalid UTF-8 and malformed JSON fail without echoing the provider response', async () => {
  for(const body of [Uint8Array.from([0x7b,0xff,0x7d]), '{invalid private data']) {
    const client=createEbayClient({clientId:'id',clientSecret:'secret',fetchImpl:async url=>String(url).includes('/oauth2/token')?json({access_token:'mock',expires_in:7200}):new Response(body)});
    await assert.rejects(client.search({query:'watch'}), error=>error.message==='Invalid eBay JSON response');
  }
});

test('impossible empty total and excessive required listing fields fail the page', async () => {
  for(const data of [
    {total:0, itemSummaries:[{itemId:'id',title:'Watch'}]},
    {total:2, itemSummaries:[{itemId:'id',title:'Watch'}]},
    {total:1, itemSummaries:[{itemId:'x'.repeat(513),title:'Watch'}]},
    {total:1, itemSummaries:[{itemId:'id',title:'x'.repeat(1001)}]}
  ]) {
    const client=createEbayClient({clientId:'id',clientSecret:'secret',fetchImpl:async url=>String(url).includes('/oauth2/token')?json({access_token:'mock',expires_in:7200}):json(data)});
    await assert.rejects(client.search({query:'watch'}), /Invalid eBay page size|Incomplete eBay result/);
  }
});
