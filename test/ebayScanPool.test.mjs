import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEbayScanPool, checkEbay } from '../server/ebayMonitor.mjs';
import { createAccounts } from '../server/accounts.mjs';
import { checkFeed } from '../server/monitor.mjs';
import { EbayDeferredError } from '../server/ebayQuota.mjs';

const at = Date.parse('2026-12-19T00:00:00Z');
const iso = time => new Date(time).toISOString();
const item = (id, listedAt = at - 1000) => ({ id, title: 'Watch ' + id, url: 'https://www.ebay.com/itm/' + id, price: '40', currency: 'USD', listedAt: iso(listedAt) });
const hash = id => createHash('sha256').update('ebay:' + id).digest('hex');

test('concurrent and nearby identical Pings share one complete scan, not private matching state', async () => {
  let clock = at, calls = 0, release;
  const client = { search: async () => {
    calls++;
    return new Promise(resolve => { release = () => resolve({ items: [item('a'), item('b',at-5000)], total: 2 }); });
  }};
  const scanPool = createEbayScanPool({ client, now: () => clock });
  const opts = { scanPool, now: () => new Date(clock) };
  const first = checkEbay('Watch', { ...opts, seen: new Set([hash('a')]), baselineAt: iso(at-10000) });
  const second = checkEbay('Watch', { ...opts, baselineAt: iso(at-2000) });
  assert.equal(calls, 1);
  release();
  assert.deepEqual((await first).matches.map(i=>i.title), ['Watch b']);
  assert.deepEqual((await second).matches.map(i=>i.title), ['Watch a']);
  clock += 1000;
  assert.equal((await checkEbay('Watch', opts)).matches.length, 2);
  assert.equal(calls,1);
  clock = at+30000;
  const fresh = checkEbay('Watch', opts);
  assert.equal(calls,2);
  release();
  await fresh;
});

test('distinct provider filters cannot share a scan; equivalent normalized conditions can', async () => {
  let calls = 0;
  const scanPool = createEbayScanPool({client:{search:async()=>{calls++;return {items:[],total:0};}},now:()=>at});
  const opts = {scanPool, now:()=>new Date(at)};
  const base={maxPrice:40,conditionIds:[4000,3000]};
  await checkEbay('Watch',{...opts,criteria:base});
  await checkEbay('Watch',{...opts,criteria:{...base,conditionIds:[3000,4000,3000]}});
  assert.equal(calls,1);
  for (const criteria of [
    {...base,maxPrice:50},
    {...base,marketplace:'EBAY_GB'},
    {...base,country:'JP'},
    {...base,buyingOption:'AUCTION'},
    {...base,conditionIds:[3000]},
    {...base,minPrice:20}
  ]) await checkEbay('Watch',{...opts,criteria});
  await checkEbay('Different Watch',{...opts,criteria:base});
  assert.equal(calls,8);
});

test('second-page failure is never cached as a successful partial baseline', async () => {
  let calls=0, fail=true;
  const scanPool=createEbayScanPool({now:()=>at,client:{search:async({offset,limit})=>{
    calls++;
    if (offset && fail) throw new EbayDeferredError('provider-rate-limit',at+300000);
    return {total:51,items:Array.from({length:offset?1:limit},(_,i)=>item(String(offset+i)))};
  }}});
  const opts={scanPool,now:()=>new Date(at)};
  await assert.rejects(checkEbay('Watch',opts),EbayDeferredError);
  assert.equal(calls,2);
  fail=false;
  const recovered=await checkEbay('Watch',opts);
  assert.equal(calls,4);
  assert.equal(recovered.matches.length,51);
  assert.equal((await checkEbay('Watch',opts)).scan.pages,2);
  assert.equal(calls,4);
});

test('pool bounds retained searches and expires old entries', async () => {
  let calls=0;
  const scanPool=createEbayScanPool({now:()=>at,client:{search:async()=>{calls++;return {items:[],total:0};}}});
  for(let i=0;i<33;i++) await scanPool.scan('Watch '+i,{});
  await scanPool.scan('Watch 0',{});
  assert.equal(calls,34);
  await scanPool.scan('Watch 32',{});
  assert.equal(calls,34);
});

test('two authenticated local accounts share public scans but retain independent baselines and inboxes', async t => {
  const directory=await mkdtemp(join(tmpdir(),'pinged-shared-scan-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let clock=at, calls=0, items=[item('original')];
  const scanPool=createEbayScanPool({now:()=>clock,client:{search:async()=>{calls++;return {items,total:items.length};}}});
  const checker=(source,keyword,opts)=>checkFeed(source,keyword,{...opts,now:()=>new Date(clock),ebayScanPool:scanPool});
  const accounts=createAccounts({directory,now:()=>clock,checker,ebayOnly:true,ebayConfigured:true});
  const a=await accounts.register({username:'collector_a',password:'a-unique-password'});
  const b=await accounts.register({username:'collector_b',password:'b-unique-password'});
  const sa=accounts.serviceFor(await accounts.authenticate(a.token));
  const sb=accounts.serviceFor(await accounts.authenticate(b.token));
  const input={request:'Watch under $50',keyword:'Watch',sourceIds:['ebay'],ebayCriteria:{maxPrice:50}};
  await sa.create(input);
  await accounts.runDue(); // A baselines; B is not monitoring yet.
  assert.equal(calls,1);
  clock+=15*60_000;
  items=[item('new',clock-1000),...items];
  await sb.create(input);
  await accounts.runDue(); // B silently baselines, A discovers the listing.
  assert.equal(calls,2); // one provider scan for both Pings on second tick
  const aState=await sa.snapshot(),bState=await sb.snapshot();
  assert.deepEqual(aState.pings[0].inbox.map(i=>i.title),['Watch new']);
  assert.deepEqual(bState.pings[0].inbox,[]);
  await sa.feedback(aState.pings[0].id,aState.pings[0].inbox[0].id,'saved');
  assert.equal((await sa.snapshot()).pings[0].inbox[0].saved,true);
  assert.deepEqual((await sb.snapshot()).pings[0].inbox,[]);
  clock+=15*60_000;
  items=[item('newer',clock-1000),...items];
  await accounts.runDue();
  assert.equal(calls,3);
  assert.deepEqual((await sa.snapshot()).pings[0].inbox.map(i=>i.title),['Watch newer','Watch new']);
  assert.deepEqual((await sb.snapshot()).pings[0].inbox.map(i=>i.title),['Watch newer']);
});

test('shared complete scans use one OAuth token and one quota reservation per Browse page', async () => {
  const {createEbayClient}=await import('../server/ebayClient.mjs');
  const {createEbayQuota}=await import('../server/ebayQuota.mjs');
  let state={}, oauth=0, browse=0;
  const store={read:async()=>structuredClone(state),transaction:async fn=>fn(state)};
  const quota=createEbayQuota({store,now:()=>at,dailyLimit:20,minuteLimit:20});
  const client=createEbayClient({clientId:'mock-id',clientSecret:'mock-secret',quota,now:()=>at,fetchImpl:async url=>{
    if(String(url).includes('/oauth2/token')){
      oauth++;
      return Response.json({access_token:'mock-token',expires_in:7200});
    }
    browse++;
    const offset=Number(new URL(url).searchParams.get('offset'));
    return Response.json({total:51,itemSummaries:Array.from({length:offset?1:50},(_,i)=>({
      itemId:String(offset+i),title:'Watch '+(offset+i),itemWebUrl:'https://www.ebay.com/itm/'+(offset+i),
      price:{value:'40',currency:'USD'},itemCreationDate:iso(at-1000)
    }))});
  }});
  const scanPool=createEbayScanPool({client,now:()=>at});
  const opts={scanPool,now:()=>new Date(at)};
  for(let i=0;i<3;i++) assert.equal((await checkEbay('Watch',opts)).matches.length,51);
  assert.equal(oauth,1);
  assert.equal(browse,2);
  assert.equal(state.ebayQuota.requests.length,3);
});

test('different private title rules reuse one provider scan but never share private filtering', async () => {
  const requests=[];
  const items=[
    {...item('genuine'),title:'1996 Pikachu PSA-10'},
    {...item('proxy'),title:'1996 Pikachu PSA 10 proxy'},
    {...item('other'),title:'1996 Pikachu PSA 9'}
  ];
  const client={search:async options=>{requests.push(options);return {items,total:items.length};}};
  const scanPool=createEbayScanPool({client,now:()=>at});
  const options={scanPool,now:()=>new Date(at)};
  const [a,b]=await Promise.all([
    checkEbay('Pikachu',{...options,criteria:{titleIncludes:['PSA 10'],titleExcludes:['proxy']}}),
    checkEbay('Pikachu',{...options,criteria:{titleIncludes:['PSA 9']}})
  ]);
  assert.equal(requests.length,1);
  assert.equal('titleIncludes' in requests[0],false);
  assert.equal('titleExcludes' in requests[0],false);
  assert.deepEqual(a.matches.map(x=>x.title),['1996 Pikachu PSA-10']);
  assert.deepEqual(b.matches.map(x=>x.title),['1996 Pikachu PSA 9']);
  assert.equal(a.scan.titleSkipped,2);
  assert.equal(b.scan.titleSkipped,2);
  // Unpooled searches also never transmit private title rules.
  await checkEbay('Pikachu',{client,now:()=>new Date(at),criteria:{titleExcludes:['proxy']}});
  assert.deepEqual(requests[1],requests[0]);
});
