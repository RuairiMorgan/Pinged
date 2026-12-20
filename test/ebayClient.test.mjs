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
