import test from 'node:test';
import assert from 'node:assert/strict';
import {createPingService} from '../server/service.mjs';
test('eBay initial baseline is silent and later new listings enter inbox',async()=>{
 let state={version:1,alerts:{}}, time=0, calls=0;
 const store={read:async()=>structuredClone(state),transaction:async fn=>fn(state)};
 const item=id=>({id,title:'Watch '+id,link:'https://www.ebay.com/itm/'+id});
 const service=createPingService({store,now:()=>time,checker:async()=>({status:'ok',matches:++calls===1?[item('old')]:[item('old'),item('new')]})});
 await service.create({request:'Find watch',keyword:'watch',sourceIds:['ebay']});
 await service.runDue();
 assert.equal((await service.snapshot()).pings[0].inbox.length,0);
 time+=15*60*1000;
 await service.runDue();
 assert.deepEqual((await service.snapshot()).pings[0].inbox.map(x=>x.id),['new']);
});
