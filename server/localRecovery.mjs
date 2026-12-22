// Offline local preview recovery. Never contacts eBay or sends notifications.
// Bundles contain sensitive account password hashes and search history; keep private.
import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLocalDataLock } from './localDataLock.mjs';

const FORMAT = 'pinged-local-recovery-v1';
const MAX_FILE = 32 * 1024 * 1024;
const MAX_BUNDLE = 96 * 1024 * 1024;
const MAX_CONTENT = 48 * 1024 * 1024;
const MAX_FILES = 103;
const DAY = 24 * 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const rootNames = ['accounts.json', 'ebay-quota.json', 'pinged.json'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const validPath = path => typeof path === 'string' && (rootNames.includes(path) ||
  (/^users\/[0-9a-f-]{36}\.json$/.test(path) && UUID.test(path.slice(6, -5))));
const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
};
const invalid = () => new Error('Invalid, unsupported or corrupt local recovery data.');

async function readBounded(path, limit) {
  // Reject links and non-regular files. O_NOFOLLOW protects the final component
  // on platforms that support it. This is for a trusted, stopped local workspace.
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > limit) throw invalid();
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const current = await fd.stat();
    if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.size > limit) throw invalid();
    const chunks = [];
    let total = 0;
    while (true) {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, limit + 1 - total));
      const { bytesRead } = await fd.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > limit) throw invalid();
      chunks.push(buffer.subarray(0, bytesRead));
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } finally { await fd.close(); }
}

function parse(text) {
  try { return JSON.parse(text); } catch { throw invalid(); }
}

function validateStore(path, state) {
  if (!validPath(path) || !object(state) || state.version !== 1 || !object(state.alerts)) throw invalid();
  if (path === 'accounts.json') {
    if (state.users !== undefined && (!Array.isArray(state.users) || state.users.length > 100 ||
      state.users.some(user => !object(user) || !UUID.test(user.id || '') || typeof user.username !== 'string' ||
      typeof user.salt !== 'string' || typeof user.key !== 'string' || !/^[0-9a-f]{32}$/.test(user.salt) ||
      !/^[0-9a-f]{128}$/.test(user.key)))) throw invalid();
    const ids = (state.users || []).map(u => u.id);
    if (new Set(ids).size !== ids.length) throw invalid();
  }
  if (path === 'ebay-quota.json' && state.ebayQuota !== undefined) {
    const q = state.ebayQuota;
    if (!object(q) || !Array.isArray(q.requests) || q.requests.length > 10000 ||
      q.requests.some(n => !Number.isSafeInteger(n) || n < 0 || n > 8_640_000_000_000_000 - DAY) ||
      !Number.isSafeInteger(q.cooldownUntil) || q.cooldownUntil < 0 || q.cooldownUntil > 8_640_000_000_000_000 ||
      (q.cooldownUntil && !['local-quota','provider-rate-limit','provider-unavailable'].includes(q.cooldownReason))) throw invalid();
  }
  if (state.pings !== undefined && (!Array.isArray(state.pings) || state.pings.length > 100 ||
    state.pings.some(p => !object(p) || typeof p.id !== 'string' || typeof p.keyword !== 'string' ||
      !Array.isArray(p.sourceIds) || !Array.isArray(p.inbox) || !Array.isArray(p.seen)))) throw invalid();
}

// Deliberately strip operational secrets and pause monitoring. Retain password
// hashes (needed for account login), inbox, explicit searches and quota ledger.
function recoveryState(path, state) {
  validateStore(path, state);
  const copy = structuredClone(state);
  if (path === 'accounts.json') for (const user of copy.users || []) user.sessions = [];
  for (const ping of copy.pings || []) {
    ping.enabled = false;
    ping.delivery = 'silent';
    delete ping.checking;
  }
  delete copy.pushSubscriptions;
  delete copy.pushOutbox;
  delete copy.pushQueueOverflow;
  return copy;
}
function encode(path, state) {
  const content = JSON.stringify(recoveryState(path, state));
  if (Buffer.byteLength(content) > MAX_FILE) throw invalid();
  return { path, sha256: hash(content), content };
}

async function directoryPath(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
  return realpath(path);
}

export async function backupLocal({ directory, destination, now = Date.now }) {
  const source = await directoryPath(directory);
  const output = resolve(await realpath(dirname(resolve(destination))), basename(resolve(destination)));
  if (inside(source, output)) throw new Error('Choose a new backup file outside the local data directory.');
  const release = acquireLocalDataLock(source, 'backup:local');
  try {
    const files = [];
    let contentBytes = 0;
    function add(entry) {
      contentBytes += Buffer.byteLength(entry.content);
      if (contentBytes > MAX_CONTENT || files.length >= MAX_FILES) throw invalid();
      files.push(entry);
    }
    for (const path of rootNames) {
      try { add(encode(path, parse(await readBounded(resolve(source, path), MAX_FILE)))); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    let userDir;
    try { userDir = await directoryPath(resolve(source, 'users')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (userDir) {
      for (const name of (await readdir(userDir)).sort()) {
        if (!name.endsWith('.json')) continue; // Temp files from a crash are not committed state.
        const path = 'users/' + name;
        if (!validPath(path) || files.length >= MAX_FILES) throw invalid();
        add(encode(path, parse(await readBounded(resolve(userDir, name), MAX_FILE))));
      }
    }
    if (!files.length) throw new Error('No committed Pinged data files found.');
    const createdAt = new Date(now()).toISOString();
    const manifestHash = hash(JSON.stringify([FORMAT, createdAt, files.map(({path, sha256}) => [path, sha256])]));
    const bundle = JSON.stringify({ format: FORMAT, createdAt, manifestHash, files });
    if (Buffer.byteLength(bundle) > MAX_BUNDLE) throw invalid();
    // Exclusive output: refusing to replace an existing recovery file is intentional.
    await writeFile(output, bundle + '\n', { flag: 'wx', mode: 0o600 });
    return { files: files.length, mode: 'private-local-backup' };
  } finally { release(); }
}

export async function restoreLocal({ bundle, directory, now = Date.now }) {
  const data = parse(await readBounded(resolve(bundle), MAX_BUNDLE + 1));
  if (!object(data) || data.format !== FORMAT || !Array.isArray(data.files) || !data.files.length || data.files.length > MAX_FILES) throw invalid();
  const files = new Map();
  let contentBytes = 0;
  for (const entry of data.files) {
    if (!object(entry) || !validPath(entry.path) || files.has(entry.path) || typeof entry.content !== 'string' ||
      Buffer.byteLength(entry.content) > MAX_FILE || hash(entry.content) !== entry.sha256) throw invalid();
    contentBytes += Buffer.byteLength(entry.content);
    if (contentBytes > MAX_CONTENT) throw invalid();
    files.set(entry.path, recoveryState(entry.path, parse(entry.content)));
  }
  if (typeof data.createdAt !== 'string' || !Number.isFinite(Date.parse(data.createdAt)) ||
    hash(JSON.stringify([FORMAT, data.createdAt, data.files.map(({path, sha256}) => [path, sha256])])) !== data.manifestHash) throw invalid();
  // Calls made since the snapshot are unknown. Preserve its quota evidence and
  // impose a full rolling-day local cooldown before any restored provider calls.
  const at = now();
  if (!Number.isSafeInteger(at) || at < 0 || at > 8_640_000_000_000_000 - DAY) throw invalid();
  const quota = files.get('ebay-quota.json') || { version: 1, alerts: {} };
  quota.ebayQuota ||= { requests: [], cooldownUntil: 0, cooldownReason: null };
  if (quota.ebayQuota.cooldownUntil < at + DAY) {
    quota.ebayQuota.cooldownUntil = at + DAY;
    quota.ebayQuota.cooldownReason = 'local-quota';
  }
  files.set('ebay-quota.json', quota);
  // NEVER replace a live store or an existing directory. A staging directory
  // is intentionally not activated automatically, and a failed write stays
  // marked incomplete until the operator discards it.
  const target = resolve(directory);
  await mkdir(target, { mode: 0o700 });
  await writeFile(resolve(target, '.recovery-incomplete'), 'Recovery not yet complete.\n', { flag: 'wx', mode: 0o600 });
  if ([...files.keys()].some(path => path.startsWith('users/'))) await mkdir(resolve(target, 'users'), { mode: 0o700 });
  for (const [path, state] of files) await writeFile(resolve(target, path), JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await unlink(resolve(target, '.recovery-incomplete'));
  return { files: files.size, mode: 'recovered-to-new-directory', allPingsPaused: true, noOldPushJobs: true, quotaCooldownUntil: new Date(quota.ebayQuota.cooldownUntil).toISOString() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [operation, first, second, ...extra] = process.argv.slice(2);
  try {
    if (operation === 'backup' && first && !second) {
      console.log(JSON.stringify(await backupLocal({ directory: resolve('data'), destination: first })));
    } else if (operation === 'restore' && first && second && !extra.length) {
      // The CLI always stages elsewhere, even if the ordinary data path is absent.
      const live = resolve('data'), target = resolve(second);
      const parent = await realpath(dirname(target));
      const physicalTarget = resolve(parent, basename(target));
      let physicalLive = live;
      try { physicalLive = await realpath(live); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (inside(live, target) || inside(physicalLive, physicalTarget)) throw new Error('Restore to a NEW directory outside data.');
      console.log(JSON.stringify(await restoreLocal({ bundle: first, directory: target })));
    } else throw new Error('Usage: npm run backup:local -- NEW_FILE or npm run restore:local -- BACKUP NEW_DIRECTORY');
  } catch (error) {
    // Do not print paths, raw JSON, account names, or secret values.
    console.error('Recovery operation failed. Stop running Pinged processes, use a new private destination, and review README.md.');
    process.exitCode = 1;
  }
}
