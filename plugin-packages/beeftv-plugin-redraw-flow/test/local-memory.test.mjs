import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { releaseVideoMemory } from '../runtime-local.mjs';
import { publicFailure } from '../faults.mjs';

test('manual release uses the selected configured connection and installed protocol without editing canvas or submitting', async t => {
  let running = false, fail = false, frees = 0;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    if (req.url === '/queue') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ queue_running: running ? [[1, 'other-canvas']] : [], queue_pending: [] })); }
    else if (req.url === '/free') {
      assert.deepEqual(JSON.parse(Buffer.concat(chunks)), { unload_models: true, free_memory: true });
      frees++; res.writeHead(fail ? 503 : 200); res.end();
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  const channel = { id: 'chosen', enabled: true, baseUrl: 'http://127.0.0.1:' + server.address().port };
  const calls = [];
  const runtime = {
    videoOptions: async () => ({ models: [{ key: 'chosen::any-name', channelId: 'chosen', mode: 'local', protocol: 'local-h3-ref2va' }, { key: 'api::other', mode: 'api' }] }),
    client: { call: async (tool, args) => {
      assert.equal(tool, 'business_call'); calls.push(args.tool);
      if (args.tool === 'business_get_workspace_model_config') return { config: { channels: [{ id: 'unrelated', enabled: true, baseUrl: 'http://127.0.0.1:1' }, channel] } };
      assert.equal(args.tool, 'business_get_plugins');
      return { plugins: [{ status: 'enabled', packageDir: fileURLToPath(new URL('../../beeftv-plugin-local-h3/', import.meta.url)),
        manifest: { contributes: { providers: [{ id: 'local-h3-ref2va', module: './ref2va.mjs' }] } } }] };
    } },
  };
  assert.deepEqual(await releaseVideoMemory(runtime, 'chosen::any-name'), { released: true });
  assert.equal(frees, 1);
  running = true;
  const busy = await releaseVideoMemory(runtime, 'chosen::any-name').catch(publicFailure);
  assert.equal(busy.code, 'memory-busy'); assert.match(busy.message, /仍有任务/); assert.equal(frees, 1);
  running = false; fail = true; await assert.rejects(releaseVideoMemory(runtime, 'chosen::any-name'), /503/);
  await assert.rejects(releaseVideoMemory(runtime, 'api::other'), /请选择已配置的本地/);
  channel.enabled = false; await assert.rejects(releaseVideoMemory(runtime, 'chosen::any-name'), /已停用/);
  assert(calls.every(tool => ['business_get_workspace_model_config', 'business_get_plugins'].includes(tool)));
});
