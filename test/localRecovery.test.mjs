import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, stat, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createAccounts } from '../server/accounts.mjs';
import { FilePollStore } from '../server/polling.mjs';
import { createEbayQuota, EbayDeferredError } from '../server/ebayQuota.mjs';
import { backupLocal, restoreLocal } from '../server/localRecovery.mjs';
import { acquireLocalDataLock, LocalDataLockedError } from '../server/localDataLock.mjs';
import { inspectLocalReadiness } from '../server/doctor.mjs';

const clock = Date.parse('2026-12-21T09:00:00Z');
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pinged-recovery-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const source = join(root,'data'), bundle = join(root,'backup.json'), recovered = join(root,'recovered');
  await mkdir(source);
  return { root, source, bundle, recovered };
}
const basic = () => ({version:1,alerts:{}});
const writeState = (path,state) => writeFile(path,JSON.stringify(state));
const read = async path => JSON.parse(await readFile(path,'utf8'));

test('real local account, Ping and saved history survive recovery; old sessions and push are removed',async t=>{
  const f=await fixture(t);
  const options={now:()=>clock,ebayOnly:true,checker:async()=>assert.fail('network should not be called')};
  const accounts=createAccounts({directory:f.source,...options});
  const session=await accounts.register({username:'qa_account',password:'synthetic-test-password'});
  const user=await accounts.authenticate(session.token);
  const ping=await accounts.serviceFor(user).create({request:'Seiko watch',keyword:'Seiko',sourceIds:['ebay'],ebayCriteria:{maxPrice:100}});
  const p=join(f.source,'users',user.id+'.json');
  const original=new FilePollStore(p);
  await original.transaction(state=>{
    state.pings[0].inbox=[{id:'mock',title:'Watch',sourceId:'ebay',saved:true,discoveredAt:new Date(clock).toISOString()}];
    state.pings[0].delivery='push';
    state.pushSubscriptions=[{subscription:{endpoint:'private-test-endpoint',keys:{auth:'secret-test-auth'}}}];
    state.pushOutbox=[{status:'pending',id:'mock-job'}];
  });
  const before=await readFile(p,'utf8');
  await writeState(join(f.source,'ebay-quota.json'),{...basic(),ebayQuota:{requests:[clock-100],cooldownUntil:0,cooldownReason:null}});
  const b=await backupLocal({directory:f.source,destination:f.bundle,now:()=>clock});
  assert.equal(b.files,3);
  assert.equal(await readFile(p,'utf8'),before);
  assert.equal((await stat(f.bundle)).mode&0o777,process.platform==='win32'?(await stat(f.bundle)).mode&0o777:0o600);
  const raw=await readFile(f.bundle,'utf8');
  assert.ok(!raw.includes('private-test-endpoint')&&!raw.includes('secret-test-auth')&&!raw.includes('mock-job')&&!raw.includes(session.token));
  const restored=await restoreLocal({bundle:f.bundle,directory:f.recovered,now:()=>clock+1000});
  assert.equal(restored.allPingsPaused,true);
  const restoredAccounts=createAccounts({directory:f.recovered,...options});
  assert.equal(await restoredAccounts.authenticate(session.token),null);
  const loggedIn=await restoredAccounts.login({username:'qa_account',password:'synthetic-test-password'});
  const restoredUser=await restoredAccounts.authenticate(loggedIn.token);
  const restoredService=restoredAccounts.serviceFor(restoredUser);
  const result=(await restoredService.snapshot()).pings[0];
  assert.equal(result.id,ping.id);
  assert.equal(result.enabled,false);
  assert.equal(result.delivery,'silent');
  assert.equal(result.ebayCriteria.maxPrice,100);
  assert.equal(result.inbox[0].saved,true);
  assert.equal((await restoredService.snapshot()).notifications.devices,0);
  const quotaPath=join(f.recovered,'ebay-quota.json');
  assert.deepEqual((await read(quotaPath)).ebayQuota.requests,[clock-100]);
  const q=createEbayQuota({store:new FilePollStore(quotaPath),now:()=>clock+1000});
  await assert.rejects(q.reserve(),error=>error instanceof EbayDeferredError&&error.retryAt===clock+1000+86400000);
  await assert.rejects(stat(join(f.recovered,'.recovery-incomplete')),{code:'ENOENT'});
});

test('backup refuses an active writer and existing output; original bytes and lock remain',async t=>{
  const f=await fixture(t);
  const p=join(f.source,'pinged.json');await writeState(p,basic());
  const lock=acquireLocalDataLock(f.source,'server');
  try {
    await assert.rejects(backupLocal({directory:f.source,destination:f.bundle}),LocalDataLockedError);
    await assert.rejects(stat(f.bundle),{code:'ENOENT'});
  }finally{lock();}
  await writeFile(f.bundle,'do not overwrite');
  await assert.rejects(backupLocal({directory:f.source,destination:f.bundle}),{code:'EEXIST'});
  assert.equal(await readFile(f.bundle,'utf8'),'do not overwrite');
  assert.deepEqual(await read(p),basic());
  await assert.rejects(stat(join(f.source,'.pinged-writer.lock')),{code:'ENOENT'});
});

test('restore refuses corrupt data, removed entries, duplicate paths, traversal and pre-existing destinations',async t=>{
  const f=await fixture(t);
  await writeState(join(f.source,'pinged.json'),basic());
  await writeState(join(f.source,'ebay-quota.json'),basic());
  await backupLocal({directory:f.source,destination:f.bundle});
  const good=await read(f.bundle);
  const variants=[
    x=>{x.files[0].content='{}';},
    x=>{x.files.pop();},
    x=>{x.files.push(x.files[0]);},
    x=>{x.files[0].path='../outside.json';}
  ];
  for(const mutate of variants){
    const copy=structuredClone(good);mutate(copy);await writeState(f.bundle,copy);
    await assert.rejects(restoreLocal({bundle:f.bundle,directory:f.recovered}),/corrupt/);
    await assert.rejects(stat(f.recovered),{code:'ENOENT'});
  }
  await writeState(f.bundle,good);
  await mkdir(f.recovered);await writeFile(join(f.recovered,'sentinel'),'preserved');
  await assert.rejects(restoreLocal({bundle:f.bundle,directory:f.recovered}),{code:'EEXIST'});
  assert.equal(await readFile(join(f.recovered,'sentinel'),'utf8'),'preserved');
  await assert.rejects(stat(join(f.root,'outside.json')),{code:'ENOENT'});
});

test('backup refuses symlinked state and data paths; incomplete recovery blocks all CLI writers and doctor', {skip:process.platform==='win32'},async t=>{
  const f=await fixture(t);
  const outside=join(f.root,'outside.json');await writeState(outside,basic());
  await symlink(outside,join(f.source,'pinged.json'));
  await assert.rejects(backupLocal({directory:f.source,destination:f.bundle}),/corrupt/);
  await assert.rejects(stat(f.bundle),{code:'ENOENT'});
  await writeFile(join(f.source,'.recovery-incomplete'),'incomplete');
  for(const operation of ['server','verify:ebay','backup:local']) assert.throws(()=>acquireLocalDataLock(f.source,operation),LocalDataLockedError);
  assert.equal((await inspectLocalReadiness({root:f.root,env:{}})).data,'recovery-incomplete');
});

test('longer provider cooldown is preserved instead of overwritten by recovery hold',async t=>{
  const f=await fixture(t);
  const later=clock+3*86400000;
  await writeState(join(f.source,'ebay-quota.json'),{...basic(),ebayQuota:{requests:[],cooldownUntil:later,cooldownReason:'provider-rate-limit'}});
  await backupLocal({directory:f.source,destination:f.bundle,now:()=>clock});
  await restoreLocal({bundle:f.bundle,directory:f.recovered,now:()=>clock});
  assert.deepEqual((await read(join(f.recovered,'ebay-quota.json'))).ebayQuota,{requests:[],cooldownUntil:later,cooldownReason:'provider-rate-limit'});
});

test('actual CLI backup and staged restore refuse the live directory and never call the network',async t=>{
  const f=await fixture(t);
  await writeState(join(f.source,'pinged.json'),basic());
  const run=promisify(execFile),script=fileURLToPath(new URL('../server/localRecovery.mjs',import.meta.url));
  const options={cwd:f.root,timeout:3000};
  const block='data:text/javascript,globalThis.fetch=()=>{throw new Error(%22Unexpected network%22)}';
  const call=(...args)=>run(process.execPath,['--import',block,script,...args],options);
  assert.equal(JSON.parse((await call('backup',f.bundle)).stdout).files,1);
  await assert.rejects(call('restore',f.bundle,'data'),error=>error.code===1&&!error.stderr.includes(f.source));
  await assert.rejects(call('restore',f.bundle,'data/staging'),error=>error.code===1);
  const result=JSON.parse((await call('restore',f.bundle,f.recovered)).stdout);
  assert.equal(result.allPingsPaused,true);
  assert.deepEqual(await read(join(f.recovered,'pinged.json')),basic());
  assert.deepEqual(await read(join(f.source,'pinged.json')),basic());
});
