import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { query } from '../ref2va.mjs';
import { duringSubmission, releaseIdleMemory, releaseMemory } from '../idle-memory.mjs';
import { fileName, mediaBlob } from '../common.mjs';

async function fixture(t) {
  const state = { running: [], pending: [], free: [], log: [], failFree: false, error: false, invalidQueue: false };
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/free') {
      state.free.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(state.failFree ? 503 : 200); res.end(); return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (path === '/queue') res.end(JSON.stringify(state.invalidQueue ? {} : { queue_running: state.running, queue_pending: state.pending }));
    else res.end(JSON.stringify({ job: { status: state.error ? { status_str: 'error' } : { completed: true },
      outputs: { '40': { gifs: [{ filename: 'clip-audio.mp4' }] } } } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { state, ctx: { config: { baseUrl: 'http://127.0.0.1:' + server.address().port }, log: message => state.log.push(message) } };
}

test('completed or failed local generation releases models only after the whole connection queue is idle', async t => {
  const { state, ctx } = await fixture(t);
  state.running = [[1, 'other-canvas-job']];
  assert.equal((await query('job', {}, ctx)).status, 'succeeded');
  assert.equal(state.free.length, 0);
  state.running = []; state.pending = [[2, 'external-job']];
  await query('job', {}, ctx); assert.equal(state.free.length, 0);
  state.pending = [];
  assert.equal((await query('job', {}, ctx)).status, 'succeeded');
  assert.deepEqual(state.free, [{ unload_models: true, free_memory: true }]);
  assert.deepEqual(state.log, []); // Official /free returns an empty HTTP 200.
  state.error = true;
  assert.equal((await query('job', {}, ctx)).status, 'failed');
  assert.equal(state.free.length, 2);
});

test('a submission preparing on another canvas prevents release; independent connections can release', async t => {
  const a = await fixture(t), b = await fixture(t);
  let entered, finish;
  const ready = new Promise(resolve => entered = resolve), barrier = new Promise(resolve => finish = resolve);
  const submit = duringSubmission(a.ctx, async () => { entered(); await barrier; });
  await ready;
  assert.equal(await releaseIdleMemory(a.ctx), false);
  assert.equal(await releaseIdleMemory(b.ctx), true);
  assert.equal(a.state.free.length, 0);
  finish(); await submit;
  assert.equal(await releaseIdleMemory(a.ctx), true);
});

test('memory release failure preserves a successful video and reports cleanup failure separately', async t => {
  const { state, ctx } = await fixture(t); state.failFree = true;
  const result = await query('job', {}, ctx);
  assert.equal(result.status, 'succeeded');
  assert.match(state.log[0], /空闲显存释放未完成/);
});

test('manual release propagates service failure and rejects invalid queue data without claiming success', async t => {
  const { state, ctx } = await fixture(t);
  state.running = [[1, 'running']]; assert.equal(await releaseMemory(ctx), false); assert.equal(state.free.length, 0);
  state.running = []; state.invalidQueue = true;
  await assert.rejects(releaseMemory(ctx), /有效队列/); assert.equal(state.free.length, 0);
  state.invalidQueue = false; state.failFree = true;
  await assert.rejects(releaseMemory(ctx), /503/); assert.equal(state.log.length, 0);
  state.failFree = false; assert.equal(await releaseMemory(ctx), true);
});

test('WAV MIME aliases retain the original audio bytes and use a wav upload filename', () => {
  for (const mime of ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave', 'audio/x-pn-wav']) {
    const blob = mediaBlob({ dataUrl: `data:${mime};base64,UklGRg==` }, 'audio', 100);
    assert.equal(fileName(blob, 'voice'), 'voice.wav');
    assert.equal(blob.size, 4);
  }
});
