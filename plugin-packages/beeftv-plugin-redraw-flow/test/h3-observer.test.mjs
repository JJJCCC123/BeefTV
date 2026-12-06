import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { h3ClientMutex, sharedH3Observation, H3_POLL_INTERVAL } from '../h3-observer.mjs';
import { h3QueueReader } from '../h3-queue.mjs';
import { h3ItemPhase, h3ItemReceipt } from '../h3-progress.mjs';

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'h3-observation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('separate canvas readers share one minute observation and refresh after TTL or mutation', async t => {
  const root = await workspace(t), file = join(root, 'queue.json');
  let time = Date.now(), calls = 0;
  const options = { delay, now: () => time };
  const call = async () => ({ occupied: ++calls });
  const a = h3QueueReader(call, { shared: sharedH3Observation(file, options), now: options.now });
  const b = h3QueueReader(call, { shared: sharedH3Observation(file, options), now: options.now });
  assert.deepEqual((await Promise.all([a.read(), b.read()])).map(q => q.occupied), [1,1]);
  time += H3_POLL_INTERVAL;
  assert.deepEqual((await Promise.all([a.read(), b.read()])).map(q => q.occupied), [2,2]);
  await a.invalidate();
  assert.equal((await a.read()).occupied, 3);
  assert.equal((await b.read({ fresh: true })).occupied, 4);
});

test('independent processes coalesce their queue query through the same cache', { timeout: 10000 }, async t => {
  const root = await workspace(t), script = join(root, 'reader.mjs'), trace = join(root, 'calls.txt');
  // Use the real module URL, including Windows drive and non-ASCII paths.
  await writeFile(script, `
    import { sharedH3Observation } from ${JSON.stringify(new URL('../h3-observer.mjs', import.meta.url).href)};
    import { appendFile } from 'node:fs/promises';
    import { setTimeout as delay } from 'node:timers/promises';
    const observer = sharedH3Observation(process.argv[2], { delay });
    console.log(JSON.stringify(await observer.read(async () => {
      await appendFile(process.argv[3], 'query\\n'); await delay(100); return { occupied: 2 };
    })));
  `);
  const run = () => promisify(execFile)(process.execPath, [script, join(root, 'queue.json'), trace], { windowsHide: true });
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(results.map(result => JSON.parse(result.stdout)), [{ occupied: 2 }, { occupied: 2 }]);
  assert.equal((await readFile(trace, 'utf8')).trim(), 'query');
});

test('mutex recovers an exited owner, releases on error and respects stop without stealing a live lock', async t => {
  const root = await workspace(t), file = join(root, 'mutex');
  const child = spawn(process.execPath, ['-e', ''], { windowsHide: true });
  await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
  await writeFile(file + '.lock', JSON.stringify({ pid: child.pid }));
  const mutex = h3ClientMutex(file, { delay });
  assert.equal(await mutex(async () => 42), 42);
  await assert.rejects(mutex(async () => { throw new Error('operation failed'); }), /operation failed/);
  assert.equal(await mutex(async () => 43), 43);
  const owner = JSON.stringify({ pid: process.pid });
  await writeFile(file + '.lock', owner);
  let stopped = false;
  const waiting = h3ClientMutex(file, { delay: async () => { stopped = true; }, checkStopped: () => { if (stopped) throw new Error('stopped'); } });
  await assert.rejects(waiting(async () => assert.fail('must not enter live lock')), /stopped/);
  assert.equal(await readFile(file + '.lock', 'utf8'), owner);
});

test('a failed cache invalidation does not permanently poison future queue reads', async () => {
  let fail = true, calls = 0;
  const reader = h3QueueReader(async () => ({ occupied: ++calls }), { shared: {
    invalidate: async () => { if (fail) { fail = false; throw new Error('temporary cache error'); } },
    read: call => call(),
  } });
  await assert.rejects(reader.invalidate(), /temporary cache error/);
  assert.equal((await reader.read()).occupied, 1);
  await reader.invalidate();
  assert.equal((await reader.read()).occupied, 2);
});

test('client upload, server queue, rendering, download and cancellation retain distinct progress', () => {
  assert.equal(h3ItemPhase({ status: 'dispatched', submitting: true }), 'submitting');
  assert.equal(h3ItemPhase({ status: 'dispatched', queueTaskId: 'remote-queue', backendStatus: 'QUEUED' }), 'queued');
  assert.equal(h3ItemPhase({ status: 'dispatched', taskId: 'render', serverAccepted: true }), 'generating');
  assert.equal(h3ItemPhase({ status: 'completed', url: true }), 'downloading');
  assert.equal(h3ItemPhase({ status: 'completed', downloadPath: 'result.mp4' }), 'ready');
  assert.equal(h3ItemPhase({ status: 'failed', retryAt: 1 }), 'queued');
  assert.equal(h3ItemPhase({ status: 'failed', taskId: 'original', failure: { reason: 'network_failed' } }), 'checking');
  assert.equal(h3ItemPhase({ status: 'failed', taskId: 'original', failure: { reason: 'definite_program_error' } }), 'failed');
  assert.equal(h3ItemPhase({ status: 'dispatched', retryAt: 1, serverAccepted: false }), 'queued');
  assert.equal(h3ItemPhase({ status: 'canceled' }), 'canceled');
  assert.deepEqual(h3ItemReceipt({ queueId: 'local', executionId: 'run' }, { queueTaskId: 'remote', status: 'dispatched', backendStatus: 'QUEUED', progress: 0 }),
    { queueId: 'local', executionId: 'run', queueTaskId: 'remote', phase: 'queued', progress: 0 });
});
