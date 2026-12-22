// A fail-closed, local single-writer guard. This is not a distributed lock.
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class LocalDataLockedError extends Error {
  constructor(message = 'Pinged data is locked. Stop the other server, verification or backup process first. If it crashed, follow the recovery instructions in README.md.') {
    super(message);
    this.name = 'LocalDataLockedError';
  }
}

export function acquireLocalDataLock(directory, operation) {
  if (!['server', 'verify:ebay', 'backup:local'].includes(operation)) throw new Error('Invalid local data operation');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Refuse partially written recovery staging directories if accidentally
  // moved into the active data location.
  try {
    lstatSync(join(directory, '.recovery-incomplete'));
    throw new LocalDataLockedError('Pinged recovery is incomplete. Do not remove its marker or activate this directory; stage a new recovery.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const path = join(directory, '.pinged-writer.lock');
  let fd;
  try { fd = openSync(path, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw new LocalDataLockedError();
    throw error;
  }
  const identity = fstatSync(fd);
  let released = false;
  function release() {
    if (released) return;
    released = true;
    try {
      // Do not remove a replacement file if an operator tampered with the lock.
      const current = lstatSync(path);
      if (current.dev === identity.dev && current.ino === identity.ino) unlinkSync(path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally { closeSync(fd); }
  }
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, operation, startedAt: new Date().toISOString() }) + '\n');
  } catch (error) {
    release();
    throw error;
  }

  // Keep ownership until the process exits, even while the server drains
  // active requests and scheduled/network work after SIGINT or SIGTERM.
  // Abrupt termination may leave the file; recovery is deliberately manual.
  const onExit = () => {
    try { release(); }
    catch { console.error('Could not remove Pinged data lock; see README.md.'); }
  };
  process.once('exit', onExit);
  return () => {
    process.off('exit', onExit);
    release();
  };
}
