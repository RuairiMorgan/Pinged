import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { acquireLocalDataLock, LocalDataLockedError } from '../server/localDataLock.mjs';

const run = promisify(execFile);
const api = fileURLToPath(new URL('../server/api.mjs', import.meta.url));
const probe = fileURLToPath(new URL('../server/verifyEbay.mjs', import.meta.url));
const moduleUrl = new URL('../server/localDataLock.mjs', import.meta.url).href;
const blockNetwork = 'data:text/javascript,globalThis.fetch=()=>{throw new Error(%22Unexpected test network request%22)}';
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('PINGED_')));
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'pinged-lock-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const directory = join(cwd, 'data');
  return { cwd, directory, lock: join(directory, '.pinged-writer.lock') };
}

test('exclusive lock rejects a second writer; release permits a subsequent operation', async t => {
  const f = await fixture(t);
  const release = acquireLocalDataLock(f.directory, 'server');
  try {
    assert.throws(() => acquireLocalDataLock(f.directory, 'verify:ebay'), LocalDataLockedError);
    const record = JSON.parse(await readFile(f.lock, 'utf8'));
    assert.equal(record.pid, process.pid);
    assert.equal(record.operation, 'server');
    if (process.platform !== 'win32') assert.equal((await stat(f.lock)).mode & 0o777, 0o600);
  } finally { release(); release(); }
  const second = acquireLocalDataLock(f.directory, 'verify:ebay');
  second();
  await assert.rejects(stat(f.lock), { code: 'ENOENT' });
});

test('both CLI entrypoints reject another writer before touching quota state or contacting eBay', async t => {
  const f = await fixture(t);
  const release = acquireLocalDataLock(f.directory, 'server');
  t.after(release);
  for (const entry of [api, probe]) {
    // A real API request is not permitted in this test; dummy credentials
    // ensure the live probe reaches the lock check rather than its no-key exit.
    await assert.rejects(run(process.execPath, ['--import', blockNetwork, entry], {
      cwd: f.cwd, env: { ...cleanEnv, PINGED_EBAY_CLIENT_ID: 'dummy-id', PINGED_EBAY_CLIENT_SECRET: 'dummy-secret' }, timeout: 3000
    }), error => error.code === 1 && /Pinged data is locked/.test(error.stderr) && error.stdout === '' && !error.stderr.includes('dummy-secret'));
  }
  await assert.rejects(stat(join(f.directory, 'ebay-quota.json')), { code: 'ENOENT' });
});

test('normal process exit releases ownership; boot-time configuration errors also unlock', async t => {
  const f = await fixture(t);
  await run(process.execPath, ['--input-type=module', '-e',
    `import {acquireLocalDataLock} from ${JSON.stringify(moduleUrl)}; acquireLocalDataLock('data','verify:ebay');`
  ], { cwd: f.cwd, env: cleanEnv });
  await assert.rejects(stat(f.lock), { code: 'ENOENT' });
  await assert.rejects(run(process.execPath, [api], {
    cwd: f.cwd, env: { ...cleanEnv, PINGED_EBAY_POLL_MINUTES: '0' }, timeout: 3000
  }), error => error.code === 1 && /Invalid PINGED_EBAY_POLL_MINUTES/.test(error.stderr));
  await assert.rejects(stat(f.lock), { code: 'ENOENT' });
});

test('abrupt termination leaves a lock and cannot silently reset the durable quota', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import {acquireLocalDataLock} from ${JSON.stringify(moduleUrl)}; acquireLocalDataLock('data','server'); console.log('ready'); setInterval(()=>{},1000);`
  ], { cwd: f.cwd, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  const exited = once(child, 'exit');
  assert.match(String((await once(child.stdout, 'data'))[0]), /ready/);
  const existingQuota = '{"version":1,"alerts":{},"ebayQuota":{"requests":[123],"cooldownUntil":0,"cooldownReason":null}}';
  const quota = join(f.directory, 'ebay-quota.json');
  await writeFile(quota, existingQuota);
  child.kill('SIGKILL');
  await exited;
  assert.throws(() => acquireLocalDataLock(f.directory, 'verify:ebay'), LocalDataLockedError);
  assert.equal(await readFile(quota, 'utf8'), existingQuota);
  // Only after confirming the child has exited, simulate authorized recovery.
  await rm(f.lock);
  const release = acquireLocalDataLock(f.directory, 'server');
  release();
  assert.equal(await readFile(quota, 'utf8'), existingQuota);
});

test('release never deletes a substituted lock file', async t => {
  const f = await fixture(t);
  const release = acquireLocalDataLock(f.directory, 'server');
  await rm(f.lock);
  await writeFile(f.lock, 'replacement', { flag: 'wx' });
  release();
  assert.equal(await readFile(f.lock, 'utf8'), 'replacement');
});
