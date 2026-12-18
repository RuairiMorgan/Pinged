import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';
import { FilePollStore } from '../server/polling.mjs';
import { createEbayQuota } from '../server/ebayQuota.mjs';
import { createEbayClient } from '../server/ebayClient.mjs';
import { createPushSender } from '../server/push.mjs';
import { createAccounts } from '../server/accounts.mjs';
import { createApiServer } from '../server/api.mjs';
import { checkFeed } from '../server/monitor.mjs';

test('authenticated eBay Ping reaches encrypted push outbox only after baseline; delivery retries independently', async t => {
  const directory=await mkdtemp(join(tmpdir(),'pinged-ebay-push-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let clock=Date.parse('2026-12-19T00:00:00Z'), searches=0, sends=0, listNew=false;
  const now=()=>clock;
  const response=(value,status=200)=>new Response(JSON.stringify(value),{status});
  const listing=(id,at)=>({itemId:id,title:'Private Pikachu PSA 10 '+id,itemWebUrl:'https://www.ebay.com/itm/'+id,price:{value:'200',currency:'USD'},itemCreationDate:at});
  const quota=createEbayQuota({store:new FilePollStore(join(directory,'quota.json')),now});
  const ebayClient=createEbayClient({clientId:'mock-id',clientSecret:'mock-secret',now,quota,fetchImpl:async url=>{
    if(String(url).includes('/oauth2/token')) return response({access_token:'mock',expires_in:7200});
    searches++;
    const items=[listing('old','2026-12-18T00:00:00Z'),...(listNew?[listing('new','2026-12-19T00:01:00Z')]:[])];
    return response({total:items.length,itemSummaries:items});
  }});
  // Ephemeral test-only keys and injected transport: no real device, provider,
  // credentials or network services are used. The actual payload is encrypted.
  const pushConfig={...webpush.generateVAPIDKeys(),subject:'mailto:fixture@example.com'};
  const pushSender=createPushSender(pushConfig,{resolveAddress:async()=> '8.8.8.8',request:(url,options,callback)=>{
    assert.equal(url.hostname,'fcm.googleapis.com');
    const req=new EventEmitter();
    req.end=encrypted=>{
      sends++;
      assert.ok(Buffer.isBuffer(encrypted)&&encrypted.length>100);
      assert.equal(encrypted.includes(Buffer.from('Private Pikachu')),false);
      assert.match(options.headers.Authorization||options.headers.authorization,/vapid/);
      const statusCode=sends===1?503:201;
      queueMicrotask(()=>callback({statusCode,destroy(){}}));
    };
    return req;
  }});
  const accounts=createAccounts({directory,now,ebayOnly:true,ebayConfigured:true,pushConfig,pushSender,checker:(source,key,options)=>checkFeed(source,key,{...options,ebayClient,now:()=>new Date(clock)})});
  const server=createApiServer({accounts});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const request=(path,method='GET',body,cookie)=>fetch(base+path,{method,headers:{'X-Pinged-Client':'1','Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const register=async username=>{
    const r=await request('register','POST',{username,password:'a long fixture password'});
    assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];
  };
  const owner=await register('owner'), other=await register('other');
  const ec=createECDH('prime256v1');ec.generateKeys();
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/mock',keys:{p256dh:ec.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
  assert.equal((await request('push/subscription','POST',subscription,owner)).status,200);
  const created=await request('pings','POST',{request:'Private Pikachu search',keyword:'Pikachu PSA 10',sourceIds:['ebay'],ebayCriteria:{maxPrice:350},delivery:'push'},owner);
  assert.equal(created.status,201);
  const state=async cookie=>await (await request('state','GET',undefined,cookie)).json();
  await accounts.runDue();
  assert.equal(searches,1);
  assert.equal(sends,0);
  assert.equal((await state(owner)).pings[0].inbox.length,0);
  clock+=15*60_000;listNew=true;
  await accounts.runDue();
  let current=await state(owner);
  assert.deepEqual(current.pings[0].inbox.map(x=>x.title),['Private Pikachu PSA 10 new']);
  assert.equal(current.notifications.delivery[0].status,'pending');
  assert.equal(sends,1);
  assert.deepEqual((await state(other)).pings,[]);
  assert.deepEqual((await state(other)).notifications.delivery,[]);
  assert.equal(JSON.stringify(current.notifications).includes('fcm.googleapis.com'),false);
  clock+=30_000;
  await accounts.runDue();
  current=await state(owner);
  assert.equal(current.notifications.delivery[0].status,'accepted');
  assert.equal(current.notifications.delivery[0].attempts,2);
  assert.equal(searches,2); // retrying push does not refetch eBay
  assert.equal(sends,2);
  clock+=15*60_000;await accounts.runDue();
  assert.equal((await state(owner)).pings[0].inbox.length,1);
  assert.equal(sends,2); // duplicate listing cannot create another event
});
