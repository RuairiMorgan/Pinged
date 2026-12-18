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
