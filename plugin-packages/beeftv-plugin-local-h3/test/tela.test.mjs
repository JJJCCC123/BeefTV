import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTelaServer } from '../tela-server.mjs';
import { identity, readJSON, writeJSON } from '../tela-jobs.mjs';
import * as provider from '../tela.mjs';
import { videoModels } from '../../beeftv-plugin-redraw-flow/video-settings.mjs';
import { runJob } from '../tela-worker.mjs';

const media = (id, order) => ({ id, order, role: 'reference_image', dataUrl: 'data:image/png;base64,aGVsbG8=' });
const request = key => ({ model: 'h3Tela', prompt: '<Picture 1> stands still. @[node:person]', duration: 5,
  aspectRatio: '16:9', resolution: '720p', images: [media('person', 2), media('scene', 1)],
  extra: { idempotencyKey: key, generateAudio: true } });
const waitUntil = async predicate => {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const value = await predicate(); if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for worker');
};

test('Tela queues real worker jobs, preserves references and recovers after bridge restart without rendering twice', async t => {
  const bin = process.env.BEEFTV_FFMPEG_TEST_DIR;
  if (!bin) return t.skip('Set BEEFTV_FFMPEG_TEST_DIR for native worker integration');
  const root = await mkdtemp(join(tmpdir(), 'beeftv-tela-'));
  const previousCwd = process.cwd();
  process.chdir(root);
  const config = { executable: process.execPath, args: [], ffprobe: join(bin, 'ffprobe.exe'), ffmpegBin: bin, dataDir: join(root, 'jobs') };
  // Node is a real CLI fixture named "render"; it records its received
  // arguments and uses FFmpeg to produce an actual audiovisual MP4.
  await writeFile(join(root, 'render'), `
    const fs = require('node:fs'); const path = require('node:path'); const cp = require('node:child_process');
    const args = process.argv.slice(2), get = name => args[args.indexOf(name) + 1];
    const output = get('-o'), directory = path.dirname(output);
    fs.appendFileSync(path.join(directory, 'executions.txt'), 'run\\n');
    fs.writeFileSync(path.join(directory, 'received.json'), JSON.stringify({ args, prompt: fs.readFileSync(get('--prompt').slice(1), 'utf8') }));
    setTimeout(() => {
      const result = cp.spawnSync(${JSON.stringify(join(bin, 'ffmpeg.exe'))}, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=' + get('--size') + ':r=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-frames:v', get('--frames'), '-c:v', 'libx264', '-preset', 'ultrafast',
        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', output]); process.exit(result.status ?? 1);
    }, 600);
  `);
  let server = await createTelaServer(config);
  let ctx;
  const start = async () => {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    ctx = { config: { baseUrl: 'http://127.0.0.1:' + server.address().port } };
  };
  const close = async () => { server.close(); server.closeAllConnections(); await once(server, 'close'); };
  t.after(async () => { await close(); process.chdir(previousCwd); await rm(root, { recursive: true, force: true }); });
  await start();
  const models = await provider.models(ctx);
  assert.equal(models[0].id, 'h3Tela');
  assert.equal(videoModels({ channels: [{ id: 'tela', models: [{ modelKey: 'h3Tela', available: true,
    capability: 'video', protocol: 'local-h3-tela', capabilityConfig: { video: models[0].videoCapabilities } }] }] })[0].mode, 'local');
  const original = request('one');
  const receipts = await Promise.all([provider.submit(original, ctx), provider.submit(original, ctx)]);
  assert.equal(receipts[0].taskId, receipts[1].taskId);
  const first = receipts[0].taskId;
  await waitUntil(async () => (await readJSON(join(config.dataDir, first, 'state.json'))).workerPid);
  assert.equal(await provider.releaseMemory(ctx), false);
  await close();
  server = await createTelaServer(config); await start();
  const second = (await provider.submit(request('two'), ctx)).taskId;
  for (const id of [first, second]) {
    const result = await waitUntil(async () => { const value = await provider.query(id, {}, ctx); return value.status !== 'processing' && value; });
    assert.equal(result.status, 'succeeded', result.message);
    const bytes = await (await fetch(result.result.videos[0].url)).arrayBuffer(); assert.ok(bytes.byteLength > 1000);
    assert.equal(await readFile(join(config.dataDir, id, 'executions.txt'), 'utf8'), 'run\n');
    const received = await readJSON(join(config.dataDir, id, 'received.json'));
    assert.equal(received.prompt, '<Picture 1> stands still. <Picture 2>');
    assert.equal(received.args[received.args.indexOf('--frames') + 1], '124');
    assert.equal(received.args[received.args.indexOf('--seed') + 1], '42');
    assert.equal((await readJSON(join(config.dataDir, id, 'media-info.json'))).streams.some(stream => stream.codec_type === 'audio'), true);
  }
  assert.equal(await provider.releaseMemory(ctx), true);
  const rejected = await fetch(ctx.config.baseUrl + '/jobs', { method: 'POST', headers: { Origin: 'https://example.invalid', 'Content-Type': 'application/json' }, body: JSON.stringify(original) });
  assert.equal(rejected.status, 403);
  const invalid = { ...request('invalid'), audios: [media('a'), media('b')] };
  const invalidResult = await provider.submit(invalid, ctx);
  assert.equal(invalidResult.status, 'failed');
  assert.match(invalidResult.message, /最多 1 份声音参考/);
  assert.equal((await readdir(config.dataDir)).includes(identity(invalid)), false);
});

test('Tela never resubmits interrupted/unknown work and surfaces native launch errors', async t => {
  const root = await mkdtemp(join(tmpdir(), 'beeftv-tela-unknown-'));
  const directory = join(root, 'original'); await mkdir(directory);
  await writeJSON(join(directory, 'state.json'), { taskId: 'original', status: 'processing', workerPid: 2147483647 });
  const server = await createTelaServer({ executable: process.execPath, ffprobe: process.execPath, args: [], dataDir: root });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.close(); server.closeAllConnections(); await once(server, 'close'); await rm(root, { recursive: true, force: true }); });
  const ctx = { config: { baseUrl: 'http://127.0.0.1:' + server.address().port } };
  await assert.rejects(provider.query('original', {}, ctx), /不会自动重新生成/);
  assert.equal(await provider.releaseMemory(ctx), false);
  await assert.rejects(provider.query('missing', {}, ctx), /没有找到原 Tela 任务/);
  await assert.rejects(provider.query('../escape', {}, ctx), /任务号无效/);
  const rejected = join(root, 'native-failure'); await mkdir(rejected);
  await writeJSON(join(rejected, 'state.json'), { taskId: 'native-failure', status: 'queued' });
  await writeJSON(join(rejected, 'input.json'), { executable: process.execPath, args: ['-e', 'process.exit(2)'] });
  await runJob(rejected);
  const failure = await readJSON(join(rejected, 'state.json'));
  assert.equal(failure.status, 'failed'); assert.match(failure.message, /退出码 2/);
  await runJob(rejected); // exclusive receipt lock prevents another execution
  assert.deepEqual(await readJSON(join(rejected, 'state.json')), failure);
});
