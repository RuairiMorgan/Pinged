import test from 'node:test';
import assert from 'node:assert/strict';
import {checkEbay} from '../server/ebayMonitor.mjs';
test('deduplicates discoveries within and across checks',async()=>{
 const item={id:'123',title:'Watch',url:'https://www.ebay.com/itm/123',price:'50',currency:'USD',listedAt:null};
 const client={search:async()=>({items:[item,item],total:2})};
 const first=await checkEbay('watch',{client});
 assert.equal(first.matches.length,1);
 const second=await checkEbay('watch',{client,seen:new Set([first.matches[0].id])});
 assert.equal(second.matches.length,0);
});
test('rejects unsafe listing links',async()=>{
 const client={search:async()=>({items:[{id:'1',title:'Watch',url:'https://example.com/itm/1'}],total:1})};
 assert.equal((await checkEbay('watch',{client})).matches.length,0);
});

test('scans bounded pages and exposes incomplete coverage',async()=>{
 const offsets=[];
 const client={search:async({offset,limit})=>{
   offsets.push(offset);
   return {total:350,items:Array.from({length:limit},(_,i)=>({id:String(offset+i),title:'Card',url:'https://www.ebay.com/itm/'+(offset+i)}))};
 }};
 const result=await checkEbay('card',{client});
 assert.deepEqual(offsets,[0,50,100,150,200]);
 assert.equal(result.matches.length,250);
 assert.equal(result.truncated,true);
});

test('failure on a later page fails entire check instead of accepting a partial baseline',async()=>{
 const client={search:async({offset})=>{
   if(offset) throw new Error('eBay Browse HTTP 429');
   return {total:51,items:Array.from({length:50},(_,i)=>({id:String(i),title:'Card',url:'https://www.ebay.com/itm/'+i}))};
 }};
 await assert.rejects(checkEbay('card',{client}),/429/);
});

test('an unexpectedly empty advertised page cannot silently commit a baseline',async()=>{
 const client={search:async()=>({total:1,items:[]})};
 await assert.rejects(checkEbay('watch',{client}),/Incomplete eBay page/);
});

test('explicit filters reject conflicting and absent provider evidence, without additional requests',async()=>{
 const example={title:'Card',url:'https://www.ebay.com/itm/card',price:'50',currency:'USD',buyingOptions:['FIXED_PRICE','BEST_OFFER'],conditionId:'3000',country:'JP'};
 const variants=[
  {},
  {buyingOptions:['AUCTION']},
  {buyingOptions:null},
  {conditionId:'4000'},
  {conditionId:'unknown'},
  {country:'US'},
  {country:null},
  {price:'  '},
  {price:'0x20'},
  {price:'-2'},
  {currency:'GBP'},
  {price:'50.01'}
 ];
 const items=variants.map((v,i)=>({...example,...v,id:String(i)}));
 let calls=0;
 const client={search:async()=>{calls++;return {items,total:items.length};}};
 const result=await checkEbay('Card',{client,criteria:{maxPrice:50,buyingOption:'FIXED_PRICE',conditionIds:[3000],country:'JP'}});
 assert.equal(calls,1);
 assert.equal(result.matches.length,1);
 assert.deepEqual(result.matches[0].listingEvidence,{buyingOptions:['FIXED_PRICE','BEST_OFFER'],conditionId:3000,country:'JP'});
 assert.equal(result.scan.filterMismatchSkipped,3);
 assert.equal(result.scan.filterEvidenceSkipped,3);
 assert.equal(result.scan.priceSkipped,5);
});

test('both buying formats are explicit; legacy unspecified query does not require extra evidence',async()=>{
 const items=['FIXED_PRICE','AUCTION','CLASSIFIED_AD',null].map((option,i)=>({id:String(i),title:String(i),url:'https://www.ebay.com/itm/'+i,buyingOptions:option?[option]:null}));
 const client={search:async()=>({items,total:items.length})};
 const result=await checkEbay('Card',{client,criteria:{buyingOption:'ANY'}});
 assert.deepEqual(result.matches.map(x=>x.title),['0','1']);
 assert.equal(result.scan.filterMismatchSkipped,1);
 assert.equal(result.scan.filterEvidenceSkipped,1);
 assert.equal((await checkEbay('Card',{client})).matches.length,4);
});

test('minimum-only filtering rejects oversized and malformed provider prices',async()=>{
 const items=['9'.repeat(400),{toString:'invalid'},true, '15.00'].map((price,i)=>({id:String(i),title:String(i),url:'https://www.ebay.com/itm/'+i,price,currency:'USD'}));
 const result=await checkEbay('Card',{client:{search:async()=>({items,total:items.length})},criteria:{minPrice:10}});
 assert.deepEqual(result.matches.map(x=>x.title),['3']);
 assert.equal(result.scan.priceSkipped,3);
});

test('a nonempty terminal page shorter than the advertised total fails the whole scan',async()=>{
 const item={id:'1',title:'Watch',url:'https://www.ebay.com/itm/1'};
 await assert.rejects(checkEbay('watch',{client:{search:async()=>({items:[item],total:2})}}),/Incomplete eBay page/);
});

test('unbounded searches keep matches but omit invalid price evidence',async()=>{
 const item={title:'Watch',url:'https://www.ebay.com/itm/1'};
 const items=[{price:{unexpected:'value'},currency:'USD'},{price:'50',currency:'not currency'},{price:'-2',currency:'USD'},{price:'12.00',currency:'USD'}].map((v,i)=>({...item,...v,id:String(i)}));
 const result=await checkEbay('watch',{client:{search:async()=>({items,total:items.length})}});
 assert.deepEqual(result.matches.map(({price,currency,summary})=>({price,currency,summary})),[
   ...Array.from({length:3},()=>({price:null,currency:null,summary:''})),
   {price:'12.00',currency:'USD',summary:'12.00 USD'}
 ]);
});

test('new listing evidence needs a real calendar timestamp with an explicit timezone', async () => {
 const items=['2026-02-30T12:00:00Z','2026-03-02','2026-03-02T12:00:00',
   ['2026-03-02T12:00:00Z'],'2026-03-02T21:00:00+09:00'].map((listedAt,i)=>({id:String(i),title:String(i),url:'https://www.ebay.com/itm/'+i,listedAt}));
 const result=await checkEbay('watch',{client:{search:async()=>({items,total:items.length})},
   baselineAt:'2026-02-28T00:00:00.000Z',now:()=>new Date('2026-03-03T00:00:00.000Z')});
 assert.equal(result.scan.undatedSkipped,4);
 assert.deepEqual(result.matches.map(x=>x.published),['2026-03-02T12:00:00.000Z']);
});
