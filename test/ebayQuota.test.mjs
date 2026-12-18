import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FilePollStore } from '../server/polling.mjs';
import { createEbayQuota, EbayDeferredError, retryAfterAt } from '../server/ebayQuota.mjs';
import { createEbayClient } from '../server/ebayClient.mjs';
import { createPingService } from '../server/service.mjs';
import { createAccounts } from '../server/accounts.mjs';
import { checkFeed } from '../server/monitor.mjs';

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const response = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers });
const token = () => response({ access_token:'mock', expires_in: 7200 });
const item = (id, listedAt) => ({ itemId:id, title:'Pikachu ' + id, itemWebUrl:'https://www.ebay.com/itm/'+id, price:{value:'100', currency:'USD'}, itemCreationDate:listedAt });
const input = { request:'PSA 10 Pokémon under $350', keyword:'Pikachu PSA 10', sourceIds:['ebay'], ebayCriteria:{maxPrice:350} };

async function fixture(t, limits = {}) {
  const directory = await mkdtemp(join(tmpdir(),'pinged-quota-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  let clock = Date.parse('2026-12-19T00:00:00Z');
  const now = () => clock;
  const path = join(directory,'quota.json');
  const store = new FilePollStore(path);
  const gate = (s = store) => createEbayQuota({store:s,now,...limits});
  return { directory, path, store, gate, now, advance:ms=>{clock+=ms;} };
}

test('persistent rolling budget serializes concurrent reservations and recovers at each boundary', async t => {
  const f = await fixture(t, { dailyLimit:3, minuteLimit:2 });
  const gate = f.gate();
  const results = await Promise.allSettled([gate.reserve(),gate.reserve(),gate.reserve()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,2);
  const error = results.find(r=>r.status==='rejected').reason;
  assert.ok(error instanceof EbayDeferredError);
  assert.equal(error.reason,'local-quota');
  assert.equal(error.retryAt,f.now()+MINUTE);
  // Recreating the limiter and the file store does not replenish the budget.
  const restart = f.gate(new FilePollStore(f.path));
  await assert.rejects(restart.reserve(), e=>e.retryAt===f.now()+MINUTE);
  f.advance(MINUTE);
  await restart.reserve();
  await assert.rejects(restart.reserve(), e=>e.retryAt===f.now()+DAY-MINUTE);
  f.advance(DAY-MINUTE);
  await restart.reserve();
  assert.equal((await f.store.read()).ebayQuota.requests.length,2);
});

test('provider Retry-After protects all clients and persists across restarts', async t => {
  const f = await fixture(t);
  let calls = 0;
  const gate = f.gate();
  const makeClient = (quota, limiting) => createEbayClient({clientId:'mock-id',clientSecret:'mock-secret',now:f.now,quota,fetchImpl:async url=>{
    calls++;
    if(String(url).includes('/oauth2/token')) return token();
    return limiting ? response({private:'not logged'},429,{'Retry-After':'3600'}) : response({total:0});
  }});
  await assert.rejects(makeClient(gate,true).search({query:'watch'}), e=>e instanceof EbayDeferredError && e.reason==='provider-rate-limit' && e.retryAt===f.now()+60*MINUTE);
  assert.equal(calls,2);
  const second = makeClient(f.gate(new FilePollStore(f.path)),false);
  await assert.rejects(second.search({query:'watch'}), e=>e.reason==='provider-rate-limit');
  assert.equal(calls,2); // no token request reaches the provider during cooldown
  f.advance(60*MINUTE);
  assert.deepEqual(await second.search({query:'watch'}),{items:[],total:0});
  assert.equal(calls,4);
});

test('OAuth and retry requests also consume the budget', async t => {
  const f = await fixture(t,{dailyLimit:3,minuteLimit:3});
  let calls=0;
  const client=createEbayClient({clientId:'id',clientSecret:'secret',quota:f.gate(),now:f.now,fetchImpl:async url=>{
    calls++;
    return String(url).includes('/oauth2/token') ? token() : response({},401);
  }});
  await assert.rejects(client.search({query:'watch'}), e=>e instanceof EbayDeferredError && e.reason==='local-quota');
  assert.equal(calls,3); // token, search, refresh; retry search blocked
  assert.equal((await f.store.read()).ebayQuota.requests.length,3);
});

test('Retry-After handles seconds, HTTP dates and invalid values conservatively', () => {
  const at = Date.parse('2026-12-19T00:00:00Z');
  assert.equal(retryAfterAt('0',at),at+MINUTE);
  assert.equal(retryAfterAt('3600',at),at+60*MINUTE);
  assert.equal(retryAfterAt(new Date(at+8*MINUTE).toUTCString(),at),at+8*MINUTE);
  assert.equal(retryAfterAt('invalid',at),at+5*MINUTE);
  assert.throws(()=>createEbayQuota({store:{transaction(){},read(){}},dailyLimit:0}),/Invalid/);
});

test('partially throttled baseline does not commit; later successful and deferred checks preserve inbox across restart', async t => {
  const f=await fixture(t);
  const quota=f.gate();
  const statePath=join(f.directory,'pings.json');
  let phase='partial', calls=0;
  const ebayClient=createEbayClient({clientId:'id',clientSecret:'secret',now:f.now,quota,fetchImpl:async url=>{
    calls++;
    if (String(url).includes('/oauth2/token')) return token();
    const offset=Number(new URL(url).searchParams.get('offset'));
    if (phase==='partial') return offset ? response({},429,{'Retry-After':'3600'}) : response({total:51,itemSummaries:Array.from({length:50},(_,i)=>item('old'+i,'2026-12-18T23:00:00Z'))});
    if (phase==='outage') return response({},503,{'Retry-After':'1800'});
    if (phase==='baseline') return response({total:1,itemSummaries:[item('old','2026-12-18T23:00:00Z')]});
    return response({total:3,itemSummaries:[item('new',new Date(f.now()-1000).toISOString()),item('undated',null),item('old-unseen','2026-12-18T23:00:00Z')]});
  }});
  const makeService=()=>createPingService({store:new FilePollStore(statePath),now:f.now,ebayOnly:true,ebayConfigured:true,checker:(id,key,options)=>checkFeed(id,key,{...options,ebayClient,now:()=>new Date(f.now())})});
  let service=makeService(); await service.create(input);
  assert.equal((await service.runDue())[0].status,'deferred');
  let record=(await service.snapshot()).pings[0];
  assert.equal(record.ebayBaseline,undefined);
  assert.deepEqual(record.seen,[]);
  assert.equal(record.checks.ebay.reason,'provider-rate-limit');
  assert.equal(record.nextDueAt,f.now()+60*MINUTE);
  assert.equal(record.failures,0);
  const previousCalls=calls;
  service=makeService();
  f.advance(30*MINUTE);
  assert.deepEqual(await service.runDue(),[]);
  assert.equal(calls,previousCalls);
  phase='baseline'; f.advance(30*MINUTE);
  await service.runDue();
  record=(await service.snapshot()).pings[0];
  assert.equal(record.ebayBaseline,true);
  assert.equal(record.inbox.length,0);
  phase='matches'; f.advance(15*MINUTE);
  await service.runDue();
  record=(await service.snapshot()).pings[0];
  assert.deepEqual(record.inbox.map(x=>x.title),['Pikachu new']);
  assert.equal(record.checks.ebay.undatedSkipped,1);
  const lastSuccess=record.checks.ebay.lastSuccessfulAt;
  phase='outage'; f.advance(15*MINUTE);
  await service.runDue(); record=(await service.snapshot()).pings[0];
  assert.equal(record.checks.ebay.status,'deferred');
  assert.equal(record.checks.ebay.reason,'provider-unavailable');
  assert.equal(record.checks.ebay.lastSuccessfulAt,lastSuccess);
  assert.equal(record.nextDueAt,f.now()+30*MINUTE);
  assert.equal(record.inbox.length,1);
});

test('account scheduler is single-flight and rotates the leading account', async t => {
  const f=await fixture(t);
  const accounts=createAccounts({directory:f.directory,now:f.now,ebayOnly:true,checker:async()=>({status:'ok',matches:[]})});
  const a=await accounts.register({username:'Alpha',password:'alpha-long-password'});
  const b=await accounts.register({username:'Beta',password:'beta-long-password'});
  await accounts.serviceFor(a.user).create(input);
  await accounts.serviceFor(b.user).create(input);
  const first=accounts.runDue(), overlapping=accounts.runDue();
  assert.equal(first,overlapping);
  assert.deepEqual((await first).map(x=>x.userId),[a.user.id,b.user.id]);
  await accounts.runDue(); // Idle ticks must not undo rotation.
  f.advance(15*MINUTE);
  assert.deepEqual((await accounts.runDue()).map(x=>x.userId),[b.user.id,a.user.id]);
});

test('operator may use a one-minute cadence without changing default quota enforcement', async t => {
  const f=await fixture(t);
  let calls=0;
  const service=createPingService({store:new FilePollStore(join(f.directory,'cadence.json')),now:f.now,ebayOnly:true,pollIntervalMs:MINUTE,checker:async()=>{calls++;return {status:'ok',matches:[]};}});
  await service.create(input);
  assert.equal((await service.snapshot()).limits.pollIntervalMinutes,1);
  await service.runDue(); assert.equal(calls,1);
  f.advance(MINUTE-1); await service.runDue(); assert.equal(calls,1);
  f.advance(1); await service.runDue(); assert.equal(calls,2);
  assert.throws(()=>createPingService({store:f.store,pollIntervalMs:1000}),/Invalid poll interval/);
});
