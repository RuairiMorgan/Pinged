import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import webpush from 'web-push';
import { inspectLocalReadiness } from '../server/doctor.mjs';
import { validateVapidConfig, createPushSender } from '../server/push.mjs';
import { readLocalQuotaLimits, readPollMinutes } from '../server/localSettings.mjs';

const run=promisify(execFile);
const script=fileURLToPath(new URL('../server/doctor.mjs',import.meta.url));
const cleanEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PINGED_')));
const blockNetwork='data:text/javascript,globalThis.fetch=()=>{throw new Error(%22Unexpected test network request%22)}';
const credentialFixture={PINGED_EBAY_CLIENT_ID:'dummy-id-do-not-echo',PINGED_EBAY_CLIENT_SECRET:'dummy-secret-do-not-echo'};
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'pinged-doctor-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'dist'));
  await writeFile(join(root,'dist','index.html'),'<html>test fixture</html>');
  return root;
}

test('offline preflight distinguishes a local preview from unverified live eBay prerequisites', async t=>{
  const root=await fixture(t);
  let report=await inspectLocalReadiness({root,env:{}});
  assert.equal(report.localStartPrerequisites,true);
  assert.equal(report.liveProbePrerequisites,false);
  assert.equal(report.ebayCredentials,'missing');
  assert.equal(report.push,'disabled');
  assert.deepEqual(report.localRequestBudget,{dailyLimit:1000,minuteLimit:30});
  assert.equal(report.pollMinutes,15);
  await assert.rejects(stat(join(root,'data')),{code:'ENOENT'});
  report=await inspectLocalReadiness({root,env:credentialFixture});
  assert.equal(report.liveProbePrerequisites,true);
  assert.equal(report.providerAccess,'not-verified');
  const output=JSON.stringify(report);
  assert.ok(Object.values(credentialFixture).every(value=>!output.includes(value)));
  await rm(join(root,'dist'),{recursive:true});
  report=await inspectLocalReadiness({root,env:credentialFixture});
  assert.equal(report.localStartPrerequisites,false);
  assert.equal(report.liveProbePrerequisites,true); // the read-only eBay probe does not require a dashboard build
});

test('budget, polling, credential and flag errors are safe and specific',async t=>{
  const root=await fixture(t);
  for(const env of [{PINGED_EBAY_DAILY_BUDGET:'0'},{PINGED_EBAY_MINUTE_BUDGET:'301'},{PINGED_EBAY_POLL_MINUTES:'1.5'},{PINGED_ACCOUNTS:'true'},{PINGED_EBAY_SHARE_SCANS:'yes'}]) {
    const report=await inspectLocalReadiness({root,env});
    assert.equal(report.settings,'invalid-check-budget-poll-and-flags');
    assert.equal(report.localStartPrerequisites,false);
  }
  assert.throws(()=>readLocalQuotaLimits({PINGED_EBAY_DAILY_BUDGET:'0'}),/Invalid local eBay request limits/);
  assert.throws(()=>readPollMinutes({PINGED_EBAY_POLL_MINUTES:'0'}),/Invalid PINGED_EBAY_POLL_MINUTES/);
  assert.equal((await inspectLocalReadiness({root,env:{PINGED_EBAY_CLIENT_ID:'id'}})).ebayCredentials,'incomplete');
  assert.equal((await inspectLocalReadiness({root,env:{...credentialFixture,PINGED_EBAY_CLIENT_SECRET:' secret '}})).ebayCredentials,'invalid-whitespace-or-control');
});

test('an existing lock and quota are only observed, never removed or read into output',async t=>{
  const root=await fixture(t),data=join(root,'data');
  await mkdir(data);
  const lock=join(data,'.pinged-writer.lock'),quota=join(data,'ebay-quota.json');
  const lockText='test lock metadata private';
  const quotaText='test quota data private';
  await writeFile(lock,lockText);await writeFile(quota,quotaText);
  const report=await inspectLocalReadiness({root,env:credentialFixture});
  assert.equal(report.data,'locked');
  assert.equal(report.localStartPrerequisites,false);
  assert.equal(report.liveProbePrerequisites,false);
  assert.equal(await readFile(lock,'utf8'),lockText);
  assert.equal(await readFile(quota,'utf8'),quotaText);
  assert.ok(!JSON.stringify(report).includes(lockText));
  assert.ok(!JSON.stringify(report).includes(quotaText));
  await rm(data,{recursive:true});
  await writeFile(data,'not a directory');
  assert.equal((await inspectLocalReadiness({root,env:{}})).data,'not-a-directory');
});

test('broken data symlink is not reported as an available fresh data directory',{skip:process.platform==='win32'},async t=>{
  const root=await fixture(t);
  await symlink(join(root,'nonexistent'),join(root,'data'));
  assert.equal((await inspectLocalReadiness({root,env:{}})).data,'unavailable');
});

test('push setup checks actual local VAPID keypair and never prints contact or keys',async t=>{
  const root=await fixture(t),pair=webpush.generateVAPIDKeys(),other=webpush.generateVAPIDKeys();
  const subject='mailto:private-contact@example.com';
  const env={PINGED_VAPID_PUBLIC_KEY:pair.publicKey,PINGED_VAPID_PRIVATE_KEY:pair.privateKey,PINGED_VAPID_SUBJECT:subject};
  assert.equal((await inspectLocalReadiness({root,env})).push,'account-mode-required');
  const report=await inspectLocalReadiness({root,env:{...env,PINGED_ACCOUNTS:'1'}});
  assert.equal(report.push,'configured-unverified');
  assert.equal(report.deviceDelivery,'not-verified');
  assert.ok(Object.values(env).every(value=>!JSON.stringify(report).includes(value)));
  assert.equal((await inspectLocalReadiness({root,env:{PINGED_VAPID_PUBLIC_KEY:pair.publicKey}})).push,'incomplete');
  assert.equal((await inspectLocalReadiness({root,env:{...env,PINGED_ACCOUNTS:'1',PINGED_VAPID_PRIVATE_KEY:other.privateKey}})).push,'invalid');
  assert.throws(()=>validateVapidConfig({...pair,privateKey:other.privateKey,subject}),/Invalid VAPID configuration/);
  assert.throws(()=>createPushSender({...pair,subject:'not-a-url-private-contact'}, {request:()=>assert.fail('no network')}),error=>error.message==='Invalid VAPID configuration. Check the matching public/private keypair and contact subject.');
  assert.doesNotThrow(()=>validateVapidConfig({...pair,subject}));
});

test('CLI live readiness flag returns nonzero when missing keys without contacting eBay',async t=>{
  const root=await fixture(t);
  const args=['--import',blockNetwork,script,'--require-live'];
  await assert.rejects(run(process.execPath,args,{cwd:root,env:cleanEnv,timeout:3000}),error=>{
    assert.equal(error.code,1);
    assert.equal(JSON.parse(error.stdout).liveProbePrerequisites,false);
    return error.stderr==='';
  });
  const {stdout,stderr}=await run(process.execPath,args,{cwd:root,env:{...cleanEnv,...credentialFixture},timeout:3000});
  assert.equal(JSON.parse(stdout).liveProbePrerequisites,true);
  assert.equal(JSON.parse(stdout).providerAccess,'not-verified');
  assert.equal(stderr,'');
  assert.ok(Object.values(credentialFixture).every(value=>!stdout.includes(value)));
  await assert.rejects(stat(join(root,'data')),{code:'ENOENT'});
});
