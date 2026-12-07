import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import * as reelbox from '../reelbox.mjs';
import { reelboxModel, selectedPresets } from '../reelbox-catalog.mjs';

const preset = (name, family = 'template', overrides = {}) => ({ name, family, label: name, available: true,
  durations: Array.from({ length: 14 }, (_, i) => i + 2), default_seconds: 8,
  canvas_width: 1344, canvas_height: 768, max_images: 9, max_ref_videos: 3, max_ref_audios: 3, ...overrides });
const catalog = () => ({ presets: [preset('dialogue_scene'), preset('martial_arts'), preset('mood_film'),
  preset('standard', 'recipe', { width: 1344, height: 768, default_seconds: 15, max_images: 7 }),
  preset('standard_portrait', 'recipe', { width: 768, height: 1344, default_seconds: 15, max_images: 7 }),
  preset('plus_30', 'recipe', { width: 1184, height: 672, durations: [30], default_seconds: 30 }),
  preset('plus_30_portrait', 'recipe', { width: 672, height: 1184, durations: [30], default_seconds: 30 }),
  preset('plus_20', 'recipe', { durations: [20] }), preset('reference', 'basic', { durations: [2, 8] }),
  preset('upscale', 'upscale'), preset('tail_frame', 'basic'), preset('motion_transfer', 'motion')] });
const draft = () => ({ model: 'dialogue_scene', prompt: '人物说：“今天的雨下得真大。”', extra: { idempotencyKey: 'stable-request' } });
const media = (id, kind, order = 0) => ({ id, order,
  dataUrl: `data:${{ image: 'image/png', audio: 'audio/wav', video: 'video/mp4' }[kind]};base64,` + Buffer.from(id).toString('base64') });

async function fixture(t, handle) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const call = { path: req.url, method: req.method, headers: req.headers,
      body: req.headers['content-type']?.includes('application/json') && raw.length ? JSON.parse(raw) : raw };
    calls.push(call);
    try {
      const result = await handle(call, calls);
      res.writeHead(result.status ?? 200, { 'Content-Type': 'application/json', ...result.headers });
      res.end(result.raw ?? JSON.stringify(result.body ?? result));
    } catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: error.message })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  return { calls, baseUrl, ctx: { config: { baseUrl, apiKey: 'fixture-secret' } } };
}

test('catalog exposes the selected seven with current identifiers and declared limits', () => {
  const entries = selectedPresets(catalog());
  assert.deepEqual(entries.map(({ model }) => model.id), ['dialogue_scene', 'martial_arts', 'mood_film',
    'standard', 'standard_portrait', 'plus_30', 'plus_30_portrait']);
  const profiles = entries.map(({ model }) => model);
  assert.deepEqual(profiles[0].videoCapabilities.ratios, ['16:9', '9:16']);
  assert.deepEqual(profiles[0].videoCapabilities.operations, ['text_to_video', 'reference_to_video']);
  assert.equal(profiles[0].videoCapabilities.operationReferences.text_to_video.maxImages, 0);
  assert.deepEqual(profiles[4].videoCapabilities.ratios, ['9:16']);
  assert.equal(profiles[3].videoCapabilities.references.maxImages, 7);
  assert.deepEqual(profiles[5].videoCapabilities.duration, { selection: 'range', min: 30, max: 30, step: 1, default: 30 });
  const changed = reelboxModel(preset('dialogue_scene', 'template', { max_ref_audios: 2 }));
  assert.equal(changed.videoCapabilities.references.maxAudios, 2);
  assert.notEqual(changed.videoCapabilitiesVersion, profiles[0].videoCapabilitiesVersion);
  assert.equal(reelboxModel(preset('dialogue_scene', 'template', { available: false })), null);
  assert.throws(() => selectedPresets({}));
});

test('direct upload uses alternate storage without auth and submits committed references in canvas order', async t => {
  let count = 0, payload;
  const env = await fixture(t, call => {
    if (call.path === '/presets') return catalog();
    if (call.path === '/uploads/presign') return { key: 'key-' + (++count), ref: 'temporary-do-not-use', contentType: call.body.mime,
      urls: [env.baseUrl + '/storage-failed', env.baseUrl + '/storage'] };
    if (call.path.startsWith('/storage')) {
      assert.equal(call.headers.authorization, undefined);
      assert.equal(call.method, 'PUT');
      return { status: call.path === '/storage-failed' ? 503 : 200 };
    }
    if (call.path === '/uploads/commit') return { item: { ref: 'committed-' + call.body.key } };
    if (call.path === '/jobs') { payload = call.body; assert.equal(call.headers['idempotency-key'], 'stable-request'); return { job: { id: 42, status: 'pending' } }; }
    if (call.path === '/jobs/42') return { job: { id: 42, status: 'done', has_video: true } };
    if (call.path === '/jobs/42/video?download=1') return { status: 302, headers: { Location: env.baseUrl + '/signed.mp4' } };
    throw new Error('unexpected route');
  });
  const request = { ...draft(), images: [media('face', 'image', 2), media('scene', 'image', 1)],
    audios: [media('voice', 'audio')], videos: [media('action', 'video')], aspectRatio: '9:16', duration: 6,
    prompt: '参考资产：@[node:face] @[node:scene]\n【逐镜参考对应】\n镜头1：参考1、参考2\n【声音】\n@[node:voice]，@[node:action]。人物说：“今天的雨下得真大。”' };
  assert.deepEqual(await reelbox.submit(request, env.ctx), { taskId: '42', status: 'processing' });
  assert.equal(payload.workflow_id, 'dialogue_scene'); assert.equal('preset' in payload, false);
  assert.equal(payload.client_request_id, 'stable-request');
  assert.equal(payload.seconds, 6); assert.equal(payload.width, 768); assert.equal(payload.height, 1344);
  assert.deepEqual(payload.images, ['committed-key-1', 'committed-key-2']);
  assert.deepEqual(payload.ref_videos, ['committed-key-3']); assert.deepEqual(payload.ref_audios, ['committed-key-4']);
  assert.equal(payload.prompt, '参考资产：<Picture 2> <Picture 1>\n【逐镜参考对应】\n镜头1：<Picture 2>、<Picture 1>\n【声音】\n<Audio 1>，<Video 1>。人物说：“今天的雨下得真大。”');
  const result = await reelbox.query('42', request, env.ctx);
  assert.equal(result.status, 'succeeded'); assert.equal(result.result.videos[0].url, env.baseUrl + '/signed.mp4');
  assert.equal(env.calls.some(call => call.path === '/signed.mp4'), false);
  assert.equal(env.calls.filter(call => call.path === '/jobs').length, 1);
});

test('recipes send their current names and fixed dimensions without rewriting the two-part script', async t => {
  let payload;
  const env = await fixture(t, call => {
    if (call.path === '/presets') return catalog();
    payload = call.body; return { job: { id: 43, status: 'running' } };
  });
  const prompt = '第一段：城市的早晨。\n---\n第二段：同一城市的夜晚。';
  assert.equal((await reelbox.submit({ ...draft(), model: 'plus_30_portrait', prompt, aspectRatio: '16:9' }, env.ctx)).status, 'processing');
  assert.equal(payload.preset, 'plus_30_portrait'); assert.equal('workflow_id' in payload, false);
  assert.equal(payload.seconds, 30); assert.equal(payload.width, 672); assert.equal(payload.height, 1184);
  assert.equal(payload.prompt, prompt);
});

test('ambiguous creation recovers by stable request identity and never repeats POST', async t => {
  const env = await fixture(t, call => {
    if (call.path === '/presets') return catalog();
    if (call.path === '/jobs') return { status: 503, body: { error: 'upstream_busy', message: 'response lost' } };
    assert.equal(call.path, '/jobs/by-request/stable-request');
    return { job: { id: 'job-alpha-42', status: 'running' } };
  });
  assert.deepEqual(await reelbox.submit(draft(), env.ctx), { taskId: 'job-alpha-42', status: 'processing' });
  assert.equal(env.calls.filter(call => call.method === 'POST').length, 1);
});

test('definite rejection is explicit; unrecoverable receipt remains uncertain and redacts key and URLs', async t => {
  for (const status of [422, 429, 503]) {
    const env = await fixture(t, call => call.path === '/presets' ? catalog()
      : { status, body: { error: 'rejected', message: 'fixture-secret https://internal.invalid/path unavailable' } });
    if (status === 503) await assert.rejects(reelbox.submit(draft(), env.ctx), error => !/fixture-secret|internal.invalid/.test(error.message));
    else {
      const result = await reelbox.submit(draft(), env.ctx);
      assert.equal(result.status, 'failed'); assert(!/fixture-secret|internal.invalid/.test(result.message));
    }
    assert.equal(env.calls.filter(call => call.method === 'POST').length, 1);
  }
});

test('queries preserve original task and never submit when delayed, failed, malformed or mismatched', async t => {
  for (const job of [{ id: 42, status: 'running' }, { id: 42, status: 'failed', error: { message: 'render failed' } },
    { id: 42, status: 'cancelled' }, { id: 42, status: 'done', has_video: false }, { id: 42, status: 'unknown' }, { id: 99, status: 'running' }]) {
    const env = await fixture(t, () => ({ job }));
    if (['running', 'failed', 'cancelled'].includes(job.status) && job.id === 42) {
      const result = await reelbox.query('42', draft(), env.ctx);
      assert.equal(result.taskId, '42');
      if (job.status === 'failed') assert.equal(result.message, 'render failed');
    } else await assert.rejects(reelbox.query('42', draft(), env.ctx));
    assert.deepEqual(env.calls.map(call => call.method), ['GET']);
  }
});

test('missing identity, invalid reference, and failed upload cannot create a paid order', async t => {
  for (const request of [{ ...draft(), extra: {} }, { ...draft(), prompt: '@[node:missing]' }, { ...draft(), images: [media('face', 'image')] }]) {
    const env = await fixture(t, call => call.path === '/presets' ? catalog()
      : { status: 400, body: { error: 'invalid_upload', message: 'fixture-secret https://internal.invalid/file' } });
    const result = await reelbox.submit(request, env.ctx);
    assert.equal(result.status, 'failed'); assert(!/fixture-secret|internal.invalid/.test(result.message));
    if (request.images?.length) assert.match(result.message, /第 1 张参考图/);
    assert.equal(env.calls.some(call => call.path === '/jobs'), false);
  }
});
