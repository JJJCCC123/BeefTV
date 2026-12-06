import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runVideoQueue } from '../video-queue.mjs';
import { retryOperation } from '../retry.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const retryItem = (_, operation) => retryOperation(operation);

test('two canvases share three real upstream slots, including outside occupancy, and refill before downloads finish', { timeout: 3000 }, async () => {
  const items = [], active = new Set(['outside']), allAdmitted = deferred(), download = deferred();
  let maxActive = active.size;
  const dispatch = () => {
    for (const item of items.filter(item => item.state === 'pending')) {
      if (active.size >= 3) break;
      active.add(item.key); item.state = 'running';
      maxActive = Math.max(maxActive, active.size);
    }
  };
  const enqueue = (canvas, nodeId) => {
    const item = { canvas, nodeId, key: canvas + '/' + nodeId, state: 'pending', completed: deferred() };
    items.push(item); dispatch();
    if (items.length === 8) allAdmitted.resolve();
    return item;
  };
  const finish = item => {
    assert(active.delete(item.key)); item.state = 'complete'; dispatch(); item.completed.resolve();
  };
  const run = canvas => runVideoQueue(['1','2','3','4'], { retryItem,
    submit: async id => enqueue(canvas, id),
    collect: async item => { await item.completed.promise; await download.promise; return item.key; },
  });
  const a = run('A'), b = run('B');
  await allAdmitted.promise;
  assert.equal(active.size, 3);
  assert.equal(items.filter(item => item.state === 'pending').length, 6);
  active.delete('outside'); dispatch();
  assert.equal(items.filter(item => item.state === 'running').length, 3);
  const first = items.find(item => item.state === 'running');
  finish(first);
  assert.equal(active.size, 3, 'the global queue refills while the first download is held');
  while (active.size) finish(items.findLast(item => item.state === 'running'));
  download.resolve();
  assert.deepEqual(await a, ['A/1','A/2','A/3','A/4']);
  assert.deepEqual(await b, ['B/1','B/2','B/3','B/4']);
  assert.equal(maxActive, 3);
});

test('stop prevents additional admissions and retains the receipt already accepted', async () => {
  let stopped = false;
  const submitted = [], collected = [];
  await assert.rejects(runVideoQueue(['a','b','c'], { retryItem, stopped: () => stopped,
    submit: async nodeId => { submitted.push(nodeId); stopped = true; return { nodeId, taskId: 'kept' }; },
    collect: async receipt => collected.push(receipt),
  }), { flowCode: 'flow-stopped' });
  assert.deepEqual(submitted, ['a']);
  assert.deepEqual(collected, [{ nodeId: 'a', taskId: 'kept' }]);
});

test('a retrieval retry keeps the original paid task and never reruns a successful sibling', async () => {
  const receipts = new Map(), waits = new Map(), paid = [], attempts = {};
  const result = await runVideoQueue(['slow','fast'], {
    retryItem: (id, operation) => retryOperation(operation, { state: attempts[id] ||= {} }),
    submit: async nodeId => {
      if (!receipts.has(nodeId)) { receipts.set(nodeId, { nodeId, taskId: 'original-' + nodeId }); paid.push(nodeId); }
      return receipts.get(nodeId);
    },
    collect: async receipt => {
      const count = (waits.get(receipt.nodeId) || 0) + 1; waits.set(receipt.nodeId, count);
      if (receipt.nodeId === 'slow' && count < 3) throw new Error('original download is incomplete');
      return receipt.taskId;
    },
  });
  assert.deepEqual(paid, ['slow','fast']);
  assert.deepEqual(result, ['original-slow','original-fast']);
  assert.equal(waits.get('fast'), 1);
  assert.equal(attempts.slow.retryCount, 2);
});

test('an exhausted segment drains other accepted results and retains its independent three-retry budget', async () => {
  const states = {}, collected = [], receipts = new Map();
  await assert.rejects(runVideoQueue(['bad','good'], {
    retryItem: (id, operation) => retryOperation(operation, { state: states[id] ||= {} }),
    submit: async nodeId => {
      if (!receipts.has(nodeId)) receipts.set(nodeId, { nodeId, taskId: nodeId });
      return receipts.get(nodeId);
    },
    collect: async receipt => {
      if (receipt.nodeId === 'bad') throw new Error('confirmed failure');
      collected.push(receipt.taskId);
    },
  }), /confirmed failure/);
  assert.equal(states.bad.attempt, 4);
  assert.equal(states.bad.exhausted, true);
  assert.equal(states.good.attempt, 1);
  assert.deepEqual(collected, ['good']);
  assert.equal(receipts.size, 2);
});

test('an uncertain submission is never re-enqueued and delivered items bypass collection', async () => {
  let paid = 0, pending = false, complete = 0;
  await assert.rejects(runVideoQueue(['uncertain','done'], { retryItem,
    submit: async id => {
      if (id === 'done') return { done: true, nodeId: id };
      if (!pending) { pending = true; paid++; }
      throw Object.assign(new Error('receipt pending confirmation'), { uncertain: true });
    },
    collect: async () => { complete++; },
  }), /receipt pending confirmation/);
  assert.equal(paid, 1);
  assert.equal(complete, 0);
});
