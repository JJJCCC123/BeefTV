import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const H3_POLL_INTERVAL = 60000;

// This is a disposable observation cache, never a second task queue. Independent
// canvas runners read the same client snapshot; enqueue receipts stay per job.
export function h3ClientMutex(file, { delay, now = Date.now, checkStopped = () => {} }) {
  const json = async path => {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
  };
  return async operation => {
    await mkdir(dirname(file), { recursive: true });
    const lockFile = file + '.lock';
    let handle;
    while (!handle) {
      checkStopped();
      try {
        handle = await open(lockFile, 'wx');
        try { await handle.writeFile(JSON.stringify({ pid: process.pid })); }
        catch (error) {
          await handle.close(); handle = undefined;
          await unlink(lockFile);
          throw error;
        }
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const owner = await json(lockFile);
        let alive = true;
        if (Number.isInteger(owner?.pid) && owner.pid > 0) {
          try { process.kill(owner.pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; }
        } else {
          const info = await stat(lockFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
          alive = info && now() - info.mtimeMs < 30000;
        }
        if (!alive) await unlink(lockFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
        else await delay(100);
      }
    }
    try { return await operation(); }
    finally { await handle.close(); await unlink(lockFile).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  };
}

export function sharedH3Observation(file, options) {
  const now = options.now || Date.now;
  const locked = h3ClientMutex(file, options);
  return {
    invalidate: () => locked(() => unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; })),
    read: (call, { fresh = false } = {}) => locked(async () => {
      let saved;
      try { saved = JSON.parse(await readFile(file, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
      if (!fresh && saved?.snapshot && now() >= saved.observedAt && now() - saved.observedAt < H3_POLL_INTERVAL) return saved.snapshot;
      const snapshot = await call('queue');
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, JSON.stringify({ observedAt: now(), snapshot }));
        await rename(temporary, file);
      } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
      return snapshot;
    }),
  };
}
