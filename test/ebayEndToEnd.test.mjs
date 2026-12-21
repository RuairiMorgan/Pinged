import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FilePollStore } from '../server/polling.mjs';
import { createEbayClient } from '../server/ebayClient.mjs';
import { checkFeed } from '../server/monitor.mjs';
import { createPingService } from '../server/service.mjs';
import { createApiServer } from '../server/api.mjs';
import { normalizeEbayCriteria } from '../src/ebayCriteria.js';
import { monitorHealth } from '../src/monitorHealth.js';

const INTERVAL = 15 * 60_000;
const filters = { marketplace: 'EBAY_US', minPrice: 50, maxPrice: 350, country: 'JP', buyingOption: 'FIXED_PRICE', conditionIds: [3000] };
const input = { request: 'PSA 10 under $350 from Japan', keyword: 'Pikachu PSA 10', sourceIds: ['ebay'], ebayCriteria: filters };
const response = (value, status = 200) => new Response(JSON.stringify(value), {status});
const item = (id, price, listedAt) => ({ itemId: id, title: 'Pikachu PSA 10 ' + id, itemWebUrl: 'https://www.ebay.com/itm/' + id, price: {value: String(price), currency: 'USD'}, itemCreationDate: listedAt, buyingOptions: ['FIXED_PRICE'], conditionId: '3000', itemLocation: {country:'JP'} });

test('HTTP create, actual client filter encoding, silent baseline, restart, new listing, dedup and edit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pinged-ebay-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'state.json');
  let clock = Date.parse('2026-12-18T08:00:00Z'), items = [item('old', 100, '2026-12-17T08:00:00Z')];
  const searches = [];
  const ebayClient = createEbayClient({clientId:'mock-id',clientSecret:'mock-secret',now:()=>clock,fetchImpl:async(url, options)=>{
    if (String(url).includes('/oauth2/token')) return response({access_token:'mock-token',expires_in:7200});
    searches.push({ url: new URL(url), headers: options.headers });
    return response({ total: items.length, itemSummaries: items });
  }});
  const createService = () => createPingService({store:new FilePollStore(path),now:()=>clock,ebayOnly:true,ebayConfigured:true,checker:(id,key,options)=>checkFeed(id,key,{...options,ebayClient,now:()=>new Date(clock)})});
  let service = createService();
  const server = createApiServer({service});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = {'X-Pinged-Client':'1','Content-Type':'application/json'};
  const send = (path,method='GET',body) => fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  const invalid = await send('/api/pings','POST',{...input,ebayCriteria:{minPrice:100,maxPrice:50}});
  assert.equal(invalid.status,400);
  const unsupported = await send('/api/pings','POST',{...input,sourceIds:['bbc-news']});
  assert.equal(unsupported.status,400);
  const created = await send('/api/pings','POST',input);
  assert.equal(created.status,201);
  const ping = await created.json();
  assert.deepEqual(ping.ebayCriteria,normalizeEbayCriteria(filters));
  const sources = (await (await send('/api/state')).json()).sources;
  assert.deepEqual(sources.map(s=>s.id),['ebay']);
  await service.runDue();
  assert.equal((await service.snapshot()).pings[0].inbox.length,0);
  assert.equal(searches[0].url.searchParams.get('q'),'Pikachu PSA 10');
  assert.equal(searches[0].url.searchParams.get('filter'),'price:[50..350],priceCurrency:USD,buyingOptions:{FIXED_PRICE},conditionIds:{3000},itemLocationCountry:JP');
  assert.equal(searches[0].headers['X-EBAY-C-MARKETPLACE-ID'],'EBAY_US');

  service = createService(); // durable restart
  clock += INTERVAL;
  items = [item('new',200,new Date(clock-1000).toISOString()),item('too-expensive',400,new Date(clock-1000).toISOString()),item('old-but-unseen',100,'2026-12-17T00:00:00Z'),
    {...item('wrong-country',100,new Date(clock-1000).toISOString()),itemLocation:{country:'US'}},
    {...item('missing-condition',100,new Date(clock-1000).toISOString()),conditionId:undefined},
    {...item('wrong-buying-option',100,new Date(clock-1000).toISOString()),buyingOptions:['AUCTION']},...items];
  await service.runDue();
  let record = (await service.snapshot()).pings[0];
  assert.deepEqual(record.inbox.map(i=>i.title),['Pikachu PSA 10 new']);
  assert.equal(record.inbox[0].price,'200');
  assert.equal(record.inbox[0].currency,'USD');
  assert.deepEqual(record.inbox[0].listingEvidence,{buyingOptions:['FIXED_PRICE'],conditionId:3000,country:'JP'});
  assert.equal(record.checks.ebay.lastSuccessfulScan.filterMismatchSkipped,2);
  assert.equal(record.checks.ebay.lastSuccessfulScan.filterEvidenceSkipped,1);
  assert.equal(record.checks.ebay.lastSuccessfulScan.priceSkipped,1);
  assert.equal(record.inbox[0].matchedKeyword,'Pikachu PSA 10');
  assert.equal(record.inbox[0].matchedEbayCriteria.maxPrice,350);
  clock += INTERVAL; await service.runDue();
  assert.equal((await service.snapshot()).pings[0].inbox.length,1);
  await service.update(ping.id,{...input,ebayCriteria:{...filters,maxPrice:250}});
  record = (await service.snapshot()).pings[0];
  assert.equal(record.ebayCriteria.maxPrice,250);
  assert.equal(record.inbox[0].matchedEbayCriteria.maxPrice,350);
  assert.equal(record.inbox[0].listingEvidence.country,'JP');
  assert.equal(record.ebayBaseline,false);
  assert.equal((await service.exportData()).pings[0].ebayCriteria.maxPrice,250);
  await service.runDue();
  assert.match(searches.at(-1).url.searchParams.get('filter'),/price:\[50\.\.250\]/);
  assert.equal((await service.snapshot()).pings[0].inbox.length,1);
});

test('legacy RSS Pings are paused without deletion and their slots are free', async () => {
  let state = {pings:[{id:'legacy',request:'news',keyword:'news',enabled:true,sourceIds:['bbc-news'],inbox:[],seen:[],checks:{},nextDueAt:0}]};
  const store={read:async()=>structuredClone(state),transaction:async fn=>fn(state)};
  const service=createPingService({store,ebayOnly:true,checker:async()=>assert.fail('Legacy source must never run')});
  await service.runDue();
  assert.equal(state.pings[0].enabled,false);
  assert.equal((await service.snapshot()).pings[0].unsupportedSource,true);
  await assert.rejects(service.setEnabled('legacy',true),/legacy Ping/);
  for(let i=0;i<3;i++) await service.create(input);
  await assert.rejects(service.create(input),/three active Pings/);
  assert.equal(state.pings.length,4);
});

test('filter changes invalidate an in-flight eBay check', async () => {
  let state={}, release, entered;
  const started = new Promise(resolve=>{entered=resolve;});
  const store={read:async()=>structuredClone(state),transaction:async fn=>fn(state)};
  const service=createPingService({store,ebayOnly:true,checker:async()=>{entered();return new Promise(resolve=>{release=resolve;});}});
  const ping=await service.create(input);
  const running=service.runDue();
  await started;
  await service.update(ping.id,{...input,ebayCriteria:{...filters,maxPrice:250}});
  release({status:'ok',matches:[{id:'old',title:'Old',link:'https://www.ebay.com/itm/old'}]});
  await running;
  assert.deepEqual(state.pings[0].seen,[]);
  assert.deepEqual(state.pings[0].checks,{});
  assert.equal(state.pings[0].ebayBaseline,false);
});

test('real Browse adapter rejects an incomplete first scan, then baselines only after a complete response', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pinged-ebay-incomplete-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-18T08:00:00Z');
  let phase = 'incomplete';
  const existing = item('existing',100,'2026-12-17T08:00:00Z');
  const ebayClient=createEbayClient({clientId:'mock-id',clientSecret:'mock-secret',now:()=>clock,fetchImpl:async url=>{
    if(String(url).includes('/oauth2/token')) return response({access_token:'mock',expires_in:7200});
    const items=phase==='new'?[item('new',200,new Date(clock-1000).toISOString()),existing]:[existing];
    return response({total:phase==='incomplete'?2:items.length,itemSummaries:items});
  }});
  const store = new FilePollStore(join(directory,'state.json'));
  const service=createPingService({store,now:()=>clock,ebayOnly:true,checker:(id,key,options)=>checkFeed(id,key,{...options,ebayClient,now:()=>new Date(clock)})});
  await service.create(input);
  await service.runDue();
  let record=(await store.read()).pings[0];
  assert.equal(Boolean(record.ebayBaseline),false);
  assert.equal(record.checks.ebay.status,'error');
  assert.deepEqual(record.seen,[]);
  assert.deepEqual(record.inbox,[]);
  clock=record.nextDueAt;
  phase='baseline';
  await service.runDue();
  record=(await store.read()).pings[0];
  assert.equal(record.ebayBaseline,true);
  assert.equal(record.checks.ebay.status,'ok');
  assert.deepEqual(record.inbox,[]);
  clock=record.nextDueAt;
  phase='new';
  await service.runDue();
  assert.deepEqual((await store.read()).pings[0].inbox.map(x=>x.title),['Pikachu PSA 10 new']);
});

test('title filters persist through HTTP, skip false matches, retain history and reset baseline on edit', async t => {
  const directory=await mkdtemp(join(tmpdir(),'pinged-title-rules-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const path=join(directory,'state.json');
  let clock=Date.parse('2026-12-18T08:00:00Z'),items=[];
  const queries=[];
  const at=()=>new Date(clock-1000).toISOString();
  const listing=(id,title)=>({...item(id,100,at()),title});
  const ebayClient=createEbayClient({clientId:'mock-id',clientSecret:'mock-secret',now:()=>clock,fetchImpl:async url=>{
    if(String(url).includes('/oauth2/token'))return response({access_token:'mock',expires_in:7200});
    queries.push(String(url));
    return response({total:items.length,itemSummaries:items});
  }});
  const makeService=()=>createPingService({store:new FilePollStore(path),now:()=>clock,ebayOnly:true,ebayConfigured:true,checker:(id,key,opts)=>checkFeed(id,key,{...opts,ebayClient,now:()=>new Date(clock)})});
  const service=makeService(),server=createApiServer({service});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const send=(route,method='GET',body)=>fetch(base+'/api/'+route,{method,headers:{'X-Pinged-Client':'1','Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const payload={...input,ebayCriteria:{...filters,titleIncludes:['1996','PSA-10'],titleExcludes:['Reprint','Proxy']}};
  const bad=await send('pings','POST',{...payload,ebayCriteria:{titleIncludes:['PSA 10'],titleExcludes:['PSA']}});
  assert.equal(bad.status,400);
  const created=await send('pings','POST',payload);
  assert.equal(created.status,201);
  const ping=await created.json();
  assert.deepEqual(ping.ebayCriteria.titleExcludes,['proxy','reprint']);
  await service.runDue();
  clock+=INTERVAL;
  items=[
    listing('match','1996 Pikachu PSA-10'),
    listing('copy','1996 Pikachu PSA 10 reprint'),
    listing('wrong','1996 Pikachu PSA 9'),
    listing('missing','Pikachu PSA 10')
  ];
  await makeService().runDue();
  let record=(await (await send('state')).json()).pings[0];
  assert.deepEqual(record.inbox.map(x=>x.title),['1996 Pikachu PSA-10']);
  assert.deepEqual(record.inbox[0].matchedEbayCriteria.titleIncludes,['1996','psa 10']);
  assert.equal(record.checks.ebay.lastSuccessfulScan.titleSkipped,3);
  assert.ok(monitorHealth(record,'ebay').warnings.some(w=>w.startsWith('3 listings did not match your required or excluded title phrases')));
  assert.ok(queries.every(q=>!q.includes('proxy')&&!q.includes('reprint')));
  const same={...payload,ebayCriteria:{...payload.ebayCriteria,titleIncludes:['psa 10','1996'],titleExcludes:['Proxy','REPRINT']}};
  const sameResponse=await send('pings/'+ping.id,'PUT',same);
  assert.equal(sameResponse.status,200);
  assert.equal((await sameResponse.json()).ebayBaseline,true);
  // An actual change resets baseline, not history.
  const changed=await send('pings/'+ping.id,'PUT',{...payload,ebayCriteria:{...payload.ebayCriteria,titleIncludes:['PSA 9'],titleExcludes:['proxy']}});
  assert.equal(changed.status,200);
  assert.equal((await changed.json()).ebayBaseline,false);
  record=(await (await send('state')).json()).pings[0];
  assert.deepEqual(record.inbox[0].matchedEbayCriteria.titleIncludes,['1996','psa 10']);
  assert.deepEqual(record.ebayCriteria.titleIncludes,['psa 9']);
  await service.runDue();
  assert.equal((await service.snapshot()).pings[0].inbox.length,1);
  clock+=INTERVAL;
  items=[listing('new-nine','Pikachu PSA 9'),...items];
  await service.runDue();
  const exported=(await (await send('export')).json()).pings[0];
  assert.deepEqual(exported.inbox.map(x=>x.title),['Pikachu PSA 9','1996 Pikachu PSA-10']);
  assert.deepEqual(exported.inbox[0].matchedEbayCriteria.titleIncludes,['psa 9']);
});
