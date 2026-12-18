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
