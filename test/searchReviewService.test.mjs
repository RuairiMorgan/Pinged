import test from 'node:test';
import assert from 'node:assert/strict';
import { createPingService } from '../server/service.mjs';
import { createApiServer } from '../server/api.mjs';

const INTERVAL=15*60_000;
const request='Find Pikachu PSA 10 population below 100 under $350 including shipping to Korea';
const input={request,keyword:'Pikachu PSA 10',sourceIds:['ebay'],ebayCriteria:{maxPrice:300}};
const storeFor=state=>({read:async()=>structuredClone(state),transaction:async fn=>fn(state)});

test('HTTP activation rejects unreviewed constraints and persists server-derived acknowledgments',async t=>{
  const state={};
  const service=createPingService({store:storeFor(state),ebayOnly:true});
  const api=createApiServer({service});
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>api.close(resolve)));
  const send=async(method,path,body)=>fetch('http://127.0.0.1:'+api.address().port+path,{
    method,headers:{'X-Pinged-Client':'1','Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)
  });
  for(const body of [input,{...input,unverifiedRequirements:[]},{...input,acknowledgeUnverified:'true'}]){
    const response=await send('POST','/api/pings',body);
    assert.equal(response.status,400);
    assert.match((await response.json()).error,/unverified requirements/);
  }
  assert.equal(state.pings?.length??0,0);
  const accepted=await send('POST','/api/pings',{...input,acknowledgeUnverified:true,unverifiedRequirements:['fabricated']});
  assert.equal(accepted.status,201);
  const ping=await accepted.json();
  assert.deepEqual(ping.unverifiedRequirements,['population','shipping']);
  assert.equal(ping.ebayCriteria.maxPrice,300); // explicitly chosen listing-price cap
  const rejected=await send('PUT','/api/pings/'+ping.id,{...input,request:'Find Pikachu PSA 10 low-pop'});
  assert.equal(rejected.status,400);
  assert.equal(state.pings[0].request,request);
  const exported=await service.exportData();
  assert.deepEqual(exported.pings[0].unverifiedRequirements,['population','shipping']);
  assert.equal(exported.pings[0].reviewRequired,false);
});

test('old unreviewed Pings pause before any provider call and resume only after explicit edit',async()=>{
  let scans=0;
  const state={pings:[{id:'legacy-pop',...input,enabled:true,createdAt:'2026-12-18T00:00:00Z',nextDueAt:0,failures:0,checks:{},inbox:[{id:'kept'}],seen:[]}]};
  const service=createPingService({store:storeFor(state),ebayOnly:true,checker:async()=>{scans++;return {status:'ok',matches:[]};}});
  const before=(await service.snapshot()).pings[0];
  assert.equal(before.enabled,false);
  assert.equal(before.reviewRequired,true);
  assert.deepEqual(before.unverifiedRequirements,['population','shipping']);
  await assert.rejects(service.setEnabled('legacy-pop',true),/confirm unverified/);
  await service.runDue();
  assert.equal(scans,0);
  assert.equal(state.pings[0].enabled,false);
  assert.equal(state.pings[0].inbox.length,1);
  await assert.rejects(service.update('legacy-pop',input),/unverified requirements/);
  const edited=await service.update('legacy-pop',{...input,acknowledgeUnverified:true});
  assert.equal(edited.enabled,false);
  assert.equal((await service.snapshot()).pings[0].reviewRequired,undefined);
  await service.setEnabled('legacy-pop',true);
  await service.runDue();
  assert.equal(scans,1);
  assert.equal(state.pings[0].inbox.length,1);
});

test('new discoveries preserve original request and unverified requirements after edit',async()=>{
  let clock=Date.parse('2026-12-19T00:00:00Z'), items=[];
  const state={};
  const service=createPingService({store:storeFor(state),ebayOnly:true,now:()=>clock,checker:async()=>({status:'ok',matches:items})});
  const ping=await service.create({...input,acknowledgeUnverified:true});
  await service.runDue();
  clock+=INTERVAL;
  items=[{id:'new',title:'Pikachu PSA 10',link:'https://www.ebay.com/itm/1',price:'200',currency:'USD',published:new Date(clock-1000).toISOString()}];
  await service.runDue();
  const discovery=state.pings[0].inbox[0];
  assert.equal(discovery.matchedRequest,request);
  assert.deepEqual(discovery.matchedUnverifiedRequirements,['population','shipping']);
  await service.update(ping.id,{...input,request:'Pikachu PSA 10 under $300'});
  assert.deepEqual(state.pings[0].unverifiedRequirements,[]);
  assert.deepEqual(state.pings[0].inbox[0].matchedUnverifiedRequirements,['population','shipping']);
  assert.equal(state.pings[0].inbox[0].matchedRequest,request);
});

test('manual keyword requirements cannot bypass server review using an unrelated descriptive request',async()=>{
  const service=createPingService({store:storeFor({}),ebayOnly:true});
  const body={request:'Rare cards',keyword:'Pikachu PSA 10 pop below 100',sourceIds:['ebay']};
  await assert.rejects(service.create(body),/unverified requirements/);
  const ping=await service.create({...body,acknowledgeUnverified:true});
  assert.deepEqual(ping.unverifiedRequirements,['population']);
});
