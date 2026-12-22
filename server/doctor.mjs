// Read-only, credential-safe local preflight. Never opens provider connections,
// starts monitoring, acquires a lock, reads account data, or writes state.
import { access, lstat, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { readLocalQuotaLimits, readPollMinutes } from './localSettings.mjs';

const require = createRequire(import.meta.url);
const provided = value => typeof value === 'string' && value.length > 0;
const clean = value => provided(value) && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);

async function dataStatus(root) {
  const directory = resolve(root, 'data');
  try {
    let target=directory;
    try {
      if (!(await stat(directory)).isDirectory()) return 'not-a-directory';
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // A broken data-directory symlink is not a new writable directory.
      try { await lstat(directory); return 'unavailable'; }
      catch (linkError) { if (linkError.code !== 'ENOENT') throw linkError; }
      target=root;
    }
    await access(target, constants.R_OK | constants.W_OK | constants.X_OK);
    try { await lstat(resolve(directory, '.recovery-incomplete')); return 'recovery-incomplete'; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { await lstat(resolve(directory, '.pinged-writer.lock')); return 'locked'; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return 'accessible-unlocked';
  } catch { return 'unavailable'; }
}
async function hasBuild(root) {
  try { return (await stat(resolve(root,'dist/index.html'))).isFile(); }
  catch { return false; }
}

export async function inspectLocalReadiness({root=process.cwd(),env=process.env}={}) {
  const nodeOk=Number(process.versions.node.split('.')[0])>=20;
  let dependencies=true;
  for(const name of ['react','react-dom','vite','web-push']) {
    try { require.resolve(name); } catch { dependencies=false; }
  }
  let quota=null, pollMinutes=null;
  try { quota=readLocalQuotaLimits(env); } catch { /* report safe status below */ }
  try { pollMinutes=readPollMinutes(env); } catch { /* report safe status below */ }
  const validFlags=[env.PINGED_ACCOUNTS,env.PINGED_EBAY_SHARE_SCANS].every(value=>value===undefined||value==='0'||value==='1');
  const accounts=env.PINGED_ACCOUNTS==='1',sharedScans=env.PINGED_EBAY_SHARE_SCANS==='1';
  const credentialFields=[env.PINGED_EBAY_CLIENT_ID,env.PINGED_EBAY_CLIENT_SECRET];
  const supplied=credentialFields.filter(provided).length;
  const ebayCredentials=supplied===0?'missing':supplied!==2?'incomplete':credentialFields.every(clean)?'present-unverified':'invalid-whitespace-or-control';
  const pushFields=[env.PINGED_VAPID_PUBLIC_KEY,env.PINGED_VAPID_PRIVATE_KEY,env.PINGED_VAPID_SUBJECT];
  const pushSupplied=pushFields.filter(provided).length;
  let push=pushSupplied===0?'disabled':pushSupplied!==3?'incomplete':'invalid';
  if(pushSupplied===3&&pushFields.every(clean)) {
    try {
      const {validateVapidConfig}=await import('./push.mjs');
      validateVapidConfig({publicKey:pushFields[0],privateKey:pushFields[1],subject:pushFields[2]});
      push=accounts?'configured-unverified':'account-mode-required';
    } catch { /* no raw error or configuration is emitted */ }
  }
  const [buildFound,data]=await Promise.all([hasBuild(root),dataStatus(root)]);
  const localStartPrerequisites=Boolean(nodeOk&&dependencies&&buildFound&&data==='accessible-unlocked'&&quota&&pollMinutes&&validFlags&&
    ['missing','present-unverified'].includes(ebayCredentials)&&['disabled','account-mode-required','configured-unverified'].includes(push));
  const liveProbePrerequisites=Boolean(nodeOk&&dependencies&&data==='accessible-unlocked'&&quota&&ebayCredentials==='present-unverified');
  return {
    mode:'offline-preflight',
    node:nodeOk?'supported':'requires-20-or-newer',
    dependencies:dependencies?'resolvable':'missing-run-npm-ci',
    build:buildFound?'index-found-freshness-unverified':'missing-run-npm-build',
    data,
    settings:quota&&pollMinutes&&validFlags?'valid':'invalid-check-budget-poll-and-flags',
    localRequestBudget:quota,
    pollMinutes,
    accounts,sharedScans,
    ebayCredentials,
    push,
    localStartPrerequisites,liveProbePrerequisites,
    providerAccess:'not-verified',
    deviceDelivery:'not-verified',
    note:'No network or writes. Check authorized provider quota and terms before live use. A configured key is not proof of access. A present lock may be active or stale. This does not validate the data contents or reserve the port.'
  };
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if(args.length>1||(args.length===1&&args[0]!=='--require-live')) {
    console.error('Usage: npm run doctor -- [--require-live]');
    process.exitCode=1;
  } else {
    const report=await inspectLocalReadiness();
    console.log(JSON.stringify(report,null,2));
    if(!(args.length?report.liveProbePrerequisites:report.localStartPrerequisites))process.exitCode=1;
  }
}
