import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { h3QueueStatus, h3QueueReader, ownedH3QueueIds, assertManagedH3Queue, resumeH3Queue } from '../h3-queue.mjs';
import { hash } from '../shared.mjs';

test('live capacity includes existing occupancy; missing CLI capacity stays unknown', () => {
  assert.deepEqual(h3QueueStatus({ dispatching: true, concurrencyLimit: 3, occupied: 2, items: [{ status: 'pending' }] }),
    { dispatching: true, concurrencyLimit: 3, occupied: 2, available: 1, waiting: 1 });
  assert.equal(h3QueueStatus({ concurrencyLimit: 3, occupied: 6 }).available, 0);
  for (const queue of [{}, { concurrencyLimit: 3 }, { concurrencyLimit: '3', occupied: 1 }, { concurrencyLimit: 0, occupied: 0 }]) {
    assert.equal(h3QueueStatus(queue).available, null);
    assert.equal(h3QueueStatus(queue).occupied, null);
  }
});

test('collectors coalesce queue reads and mutations invalidate the previous snapshot', async () => {
  let calls = 0;
  const queue = h3QueueReader(async command => { assert.equal(command, 'queue'); return { occupied: ++calls }; });
  const first = await Promise.all([queue.read(), queue.read(), queue.read()]);
  assert.deepEqual(first.map(item => item.occupied), [1,1,1]);
  queue.invalidate();
  assert.equal((await queue.read()).occupied, 2);
  assert.equal((await queue.read({ fresh: true })).occupied, 3);
  const offline = h3QueueReader(async () => { throw new Error('offline'); });
  await assert.rejects(offline.read(), /offline/);
  await assert.rejects(offline.read(), /offline/);
});

test('separate canvas receipts authorize their shared paused queue, without starting unrelated jobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-h3-shared-'));
  try {
    const readJSON = async file => {
      try { return JSON.parse(await readFile(file, 'utf8')); }
      catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
    };
    for (const canvas of ['A','B']) {
      const job = { executionId: 'run-' + canvas, nodeId: 'segment', queueId: 'queue-' + canvas, state: 'accepted' };
      const dir = join(root, hash(canvas), 'app-h3', hash([job.executionId, job.nodeId]));
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'job.json'), JSON.stringify(job));
    }
    const queue = { dispatching: false, items: ['A','B'].map(key => ({ queueId: 'queue-' + key, status: 'pending' })) };
    const owned = await ownedH3QueueIds(root, { readJSON }, queue);
    assert.deepEqual(owned, new Set(['queue-A','queue-B']));
    const calls = [];
    await resumeH3Queue(async command => calls.push(command), queue, 'queue-A', owned);
    assert.deepEqual(calls, ['queue-start']);
    queue.items.push({ queueId: 'unrelated', status: 'pending' });
    assert.throws(() => assertManagedH3Queue(queue, owned), /其他/);
    await assert.rejects(resumeH3Queue(async command => calls.push(command), queue, 'queue-B', owned), /其他/);
    assert.deepEqual(calls, ['queue-start']);
    await assert.rejects(resumeH3Queue(async () => assert.fail(), queue, 'missing', owned), /不存在/);
    queue.dispatching = true;
    await resumeH3Queue(async () => assert.fail(), queue, 'queue-A', owned);
  } finally { await rm(root, { recursive: true, force: true }); }
});
