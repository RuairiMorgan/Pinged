import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FilePollStore } from '../server/polling.mjs';
import { createPingService } from '../server/service.mjs';
import { checkFeed } from '../server/monitor.mjs';
import { EbayDeferredError } from '../server/ebayQuota.mjs';
import { monitorHealth } from '../src/monitorHealth.js';

const INTERVAL = 15 * 60_000;
const input = { request:'PSA 10', keyword:'Pikachu PSA 10', sourceIds:['ebay'] };
async function fixture(t, checker) {
  const directory=await mkdtemp(join(tmpdir(),'pinged-monitor-health-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let clock=Date.parse('2026-12-19T00:00:00Z');
  const path=join(directory,'state.json');
  const options={now:()=>clock,ebayOnly:true,ebayConfigured:true,checker};
  return {now:()=>clock,advance:ms=>{clock+=ms;},makeService:()=>createPingService({...options,store:new FilePollStore(path)}),store:new FilePollStore(path)};
}
const iso = n=>new Date(n).toISOString();
const item=(id, clock)=>({id,title:'Card '+id,url:'https://www.ebay.com/itm/'+id,price:'50',currency:'USD',listedAt:iso(clock)});

test('successful scan metrics survive a later deferred attempt and restart; future dated items are not alerted',async t=>{
  let items=[], failure=null;
  const f=await fixture(t,(id,key,options)=>checkFeed(id,key,{...options,now:()=>new Date(f.now()),ebayClient:{search:async()=>{
    if(failure) throw new EbayDeferredError('provider-rate-limit',f.now()+INTERVAL);
    return {items,total:items.length};
  }}}));
  let service=f.makeService();await service.create(input);
  await service.runDue();
  let ping=(await service.snapshot()).pings[0];
  const baseline=ping.checks.ebay.lastSuccessfulScan;
  assert.equal(baseline.baseline,true);
  assert.equal(baseline.scanned,0);
  f.advance(INTERVAL);
  items=[item('one',f.now()-1000),item('future',f.now()+60_000),{...item('undated',f.now()-1000),listedAt:null},item('old',f.now()-INTERVAL-2000),item('one',f.now()-1000)];
  await service.runDue();
  ping=(await service.snapshot()).pings[0];
  assert.deepEqual(ping.inbox.map(i=>i.title),['Card one']);
  const scan=ping.checks.ebay.lastSuccessfulScan;
  assert.equal(scan.scanned,5);assert.equal(scan.pages,1);assert.equal(scan.undatedSkipped,2);
  assert.equal(scan.duplicateSkipped,1);assert.equal(scan.olderSkipped,1);assert.equal(scan.newMatches,1);
  failure=true;f.advance(INTERVAL);service=f.makeService();await service.runDue();
  ping=(await service.snapshot()).pings[0];
  assert.equal(ping.checks.ebay.status,'deferred');
  assert.deepEqual(ping.checks.ebay.lastSuccessfulScan,scan);
  const health=monitorHealth(ping,'ebay');
  assert.equal(health.label,'eBay rate limited');assert.ok(health.lastSuccess);
  assert.match(health.coverage,/5 listings scanned.*1 new match/);
  assert.ok(health.warnings.some(w=>w.includes('2 listings skipped')));
  const exported=await service.exportData();assert.deepEqual(exported.pings[0].checks.ebay.lastSuccessfulScan,scan);
  assert.equal('ebaySeenDates' in ping,false);
  assert.equal('ebaySeenDates' in exported.pings[0],false);
});

test('in-flight status is truthful and disappears on criteria edit and restart',async t=>{
  let entered,release;
  const started=new Promise(r=>{entered=r;});
  const pending=new Promise(r=>{release=r;});
  const f=await fixture(t,async()=>{entered();await pending;return {status:'ok',matches:[]};});
  const service=f.makeService();const ping=await service.create(input);
  const running=service.runDue();await started;
  assert.equal((await service.snapshot()).pings[0].checking,true);
  assert.equal(monitorHealth((await service.snapshot()).pings[0],'ebay').label,'Checking now…');
  // Restart sees no active work, while the durable scheduled reservation remains.
  assert.equal((await f.makeService().snapshot()).pings[0].checking,false);
  await service.update(ping.id,{...input,keyword:'Seiko'});
  assert.equal((await service.snapshot()).pings[0].checking,false);
  release();await running;
  assert.equal((await service.snapshot()).pings[0].checking,false);
  assert.deepEqual((await service.snapshot()).pings[0].checks,{});
});

test('high-volume deduplication floor preserves date evidence after bounded ID eviction and saved findings survive churn',async t=>{
  let items=[];
  const f=await fixture(t,(id,key,options)=>checkFeed(id,key,{...options,now:()=>new Date(f.now()),ebayClient:{search:async({limit,offset})=>({items:items.slice(offset,offset+limit),total:items.length})}}));
  let service=f.makeService();const ping=await service.create(input);
  await service.runDue();
  let evicted;
  for(let batch=0;batch<9;batch++){
    f.advance(INTERVAL);
    items=Array.from({length:250},(_,i)=>item(batch+'-'+i,f.now()-1000-i));
    if(batch===0)evicted=items[249];
    await service.runDue();
    if(batch===0){
      const p=(await service.snapshot()).pings[0];
      assert.equal(p.inbox[0].title,'Card 0-0'); // provider's order preserved
      await service.feedback(ping.id,p.inbox[0].id,'saved');
    }
  }
  let state=(await service.snapshot()).pings[0];
  assert.equal(state.seen.length,2000);
  assert.equal(state.inbox.length,101);
  assert.ok(state.inbox.some(i=>i.saved&&i.title==='Card 0-0'));
  assert.ok(state.ebayDedupFloorAt);
  assert.equal(monitorHealth(state,'ebay').warnings.some(w=>w.includes('High-volume')),true);
  const stored=(await f.store.read()).pings[0];
  assert.equal(Object.keys(stored.ebaySeenDates).length,2000);
  assert.equal('ebaySeenDates' in state,false);
  // Evicted listing is beyond both the ID cache and inbox but its listing date is
  // older than the conservative floor. It cannot be classified as a new match.
  f.advance(INTERVAL);items=[item('new-after-restart',f.now()-1000),evicted];
  service=f.makeService();await service.runDue();state=(await service.snapshot()).pings[0];
  assert.equal(state.checks.ebay.newMatches,1);
  assert.equal(state.checks.ebay.lastSuccessfulScan.olderSkipped,1);
  assert.equal(state.inbox[0].title,'Card new-after-restart');
  assert.ok(state.inbox.some(i=>i.saved&&i.title==='Card 0-0'));
  await service.update(ping.id,{...input,keyword:'New criterion'});
  assert.equal((await service.snapshot()).pings[0].ebayDedupFloorAt,undefined);
});

test('saved capacity is explicit and new activity never evicts a saved discovery',async t=>{
  let matches=[];
  const f=await fixture(t,async()=>({status:'ok',matches}));
  const service=f.makeService();const ping=await service.create(input);
  await service.runDue();
  f.advance(INTERVAL);
  matches=Array.from({length:100},(_,i)=>({id:'s'+i,title:'Card '+i,link:'https://www.ebay.com/itm/'+i,published:iso(f.now()-1000)}));
  await service.runDue();
  for(const match of matches) await service.feedback(ping.id,match.id,'saved');
  f.advance(INTERVAL);
  matches=Array.from({length:150},(_,i)=>({id:'u'+i,title:'New '+i,link:'https://www.ebay.com/itm/u'+i,published:iso(f.now()-1000)}));
  await service.runDue();
  let p=(await service.snapshot()).pings[0];
  assert.equal(p.inbox.length,200);assert.equal(p.inbox.filter(i=>i.saved).length,100);
  await assert.rejects(service.feedback(ping.id,p.inbox[0].id,'saved'),/100 saved discoveries/);
  await service.feedback(ping.id,'s0','saved');
  await service.feedback(ping.id,'u0','saved');
  p=(await service.snapshot()).pings[0];
  assert.equal(p.inbox.filter(i=>i.saved).length,100);
});

test('health view never claims a paused or checking Ping has an imminent scheduled execution',()=>{
  const ping={enabled:false,checking:false,nextDueAt:Date.now(),checks:{ebay:{status:'error',checkedAt:iso(Date.now())}}};
  const h=monitorHealth(ping,'ebay');assert.equal(h.next,null);assert.equal(h.lastSuccess,null);assert.equal(h.label,'Previous check failed');
  assert.equal(monitorHealth({...ping,enabled:true,checking:true},'ebay').next,null);
});
