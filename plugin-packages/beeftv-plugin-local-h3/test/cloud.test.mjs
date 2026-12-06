import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import * as cloud from '../cloud.mjs';
import { cloudModel } from '../cloud-catalog.mjs';

async function fixture(t, handle) {
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks), body = req.headers['content-type']?.includes('application/json') && raw.length ? JSON.parse(raw) : raw;
    const call = { path: req.url, method: req.method, headers: req.headers, body };
    calls.push(call);
    try {
      const result = await handle(call, calls);
      res.writeHead(typeof result.status === 'number' ? result.status : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result.body ?? result));
    } catch (error) { res.writeHead(500); res.end(JSON.stringify({ error: { message: error.message } })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  return { ctx: { config: { baseUrl, apiKey: 'fixture-secret' } }, calls, baseUrl };
}
const media = (id, kind, order = 0) => ({ id, order, dataUrl: `data:${kind === 'image' ? 'image/png' : kind === 'audio' ? 'audio/wav' : 'video/mp4'};base64,` + Buffer.from(id).toString('base64') });
const draft = () => ({ model: 'service-video', prompt: '本段歌词原文', images: [], audios: [], extra: { idempotencyKey: 'stable-request' } });
const live = overrides => ({ id: 'new-service-model', output: 'video', display_name: '实时模型', capability_revision: 'revision-4',
  modes: { text_to_video: { inputs: [] }, multimodal_reference: { inputs: [
    { media_type: 'image', min: 1, max: 7 }, { media_type: 'audio', min: 0, max: 2 }, { media_type: 'video', min: 0, max: 1 }] } },
  parameters: { duration: { minimum: 4, maximum: 18, multipleOf: 1, default: 6 },
    resolution: { default: '720p', allowedValues: ['480p', '720p'] }, aspect_ratio: { default: '16:9', allowedValues: ['16:9', '9:16'] },
    generate_audio: { default: true } }, ...overrides });

test('cloud uploads in order, submits original lyrics and stable identity, and retrieves the original task', async t => {
  let uploaded = 0, payload;
  const env = await fixture(t, call => {
    if (call.path === '/uploads') return { asset_id: 'asset-' + (++uploaded), state: 'PENDING', upload: { method: 'PUT', url: env.baseUrl + '/storage', headers: { 'Content-Type': call.body.content_type } } };
    if (call.path === '/storage') { assert.equal(call.headers.authorization, undefined); return {}; }
    if (call.path.endsWith('/complete')) return { state: 'READY' };
    if (call.path === '/generations') { payload = call.body; assert.equal(call.headers['idempotency-key'], 'stable-request'); return { id: 'original-task', status: 'queued' }; }
    if (call.path === '/generations/original-task') return { id: 'original-task', status: 'succeeded', outputs: [{ media_type: 'video', asset_id: 'result' }] };
    if (call.path === '/assets/result') return { download_url: env.baseUrl + '/result.mp4', content_type: 'video/mp4' };
    throw new Error('Unexpected path');
  });
  const request = { ...draft(), images: [media('face', 'image', 2), media('scene', 'image', 1)], audios: [media('voice', 'audio')],
    duration: 6, resolution: '720p', aspectRatio: '16:9', extra: { idempotencyKey: 'stable-request', generateAudio: true },
    prompt: '参考资产：@[node:face] @[node:scene]\n【逐镜参考对应】\n镜头1：参考1、参考2\n【声音】\n@[node:voice] 唱法和情绪参考。女歌手：“本段歌词原文”' };
  assert.deepEqual(await cloud.submit(request, env.ctx), { taskId: 'original-task', status: 'processing' });
  assert.equal(payload.prompt, '参考资产：<Picture 2> <Picture 1>\n【逐镜参考对应】\n镜头1：<Picture 2>、<Picture 1>\n【声音】\n@音频1 唱法和情绪参考。女歌手：“本段歌词原文”');
  assert.deepEqual(payload.inputs, [{ asset_id: 'asset-1', role: 'reference_image' }, { asset_id: 'asset-2', role: 'reference_image' }, { asset_id: 'asset-3', role: 'reference_audio' }]);
  assert.equal(payload.optimize_prompt, false);
  assert.deepEqual(payload.parameters, { duration: 6, resolution: '720p', aspect_ratio: '16:9', generate_audio: true });
  const result = await cloud.query('original-task', draft(), env.ctx);
  assert.equal(result.status, 'succeeded'); assert.equal(result.result.videos[0].url, env.baseUrl + '/result.mp4');
  assert.equal(env.calls.filter(call => call.path === '/generations').length, 1);
});

test('live cloud catalog follows declarations instead of model names and includes reference capacity', async t => {
  const env = await fixture(t, () => ({ data: [live(), live({ id: 'other', output: 'image' })] }));
  const [model] = await cloud.models(env.ctx);
  assert.equal(model.id, 'new-service-model'); assert.equal(model.videoCapabilitiesVersion, 'revision-4');
  assert.equal(model.videoCapabilities.references.maxAudios, 2);
  assert.equal(model.videoCapabilities.duration.max, 18);
  assert.equal(model.videoCapabilities.defaultOperation, 'reference_to_video');
  assert.equal(cloudModel(live({ modes: { unsupported: {} } })), null);
});

test('ready assets skip upload; video and independent audio use API aliases; absent audio option stays absent', async t => {
  let payload;
  const env = await fixture(t, call => {
    if (call.path === '/uploads') return { asset_id: 'asset-' + call.body.filename.slice(0, 8), reused: true, state: 'READY' };
    payload = call.body; return { id: 'video-task', status: 'running' };
  });
  const request = { ...draft(), prompt: '@[node:clip] 的动作，@[node:voice] 的音色。', videos: [media('clip', 'video')], audios: [media('voice', 'audio')], generateAudio: false };
  assert.equal((await cloud.submit(request, env.ctx)).status, 'processing');
  assert.equal(payload.prompt, '<Video 1> 的动作，@音频1 的音色。');
  assert.equal('generate_audio' in payload.parameters, false);
  assert.equal(env.calls.some(call => call.method === 'PUT' || call.path.endsWith('/complete')), false);
});

test('explicit silence and first-frame roles survive submission', async t => {
  let payload;
  const env = await fixture(t, call => {
    if (call.path === '/uploads') return { asset_id: 'frame', reused: true, state: 'READY' };
    payload = call.body; return { id: 'frame-task', status: 'processing' };
  });
  const request = { ...draft(), prompt: '@[node:first] 中的人向右走', images: [{ ...media('first', 'image'), role: 'first_frame' }],
    extra: { idempotencyKey: 'stable-request', generateAudio: false } };
  assert.equal((await cloud.submit(request, env.ctx)).status, 'processing');
  assert.equal(payload.mode, 'frames_to_video'); assert.equal(payload.inputs[0].role, 'first_frame');
  assert.equal(payload.prompt, '首帧画面 中的人向右走'); assert.equal(payload.parameters.generate_audio, false);
});

test('upload errors identify the reference and redact secrets before any paid creation', async t => {
  const env = await fixture(t, () => ({ status: 429, body: { error: { message: 'too many fixture-secret https://internal.invalid/path' } } }));
  const result = await cloud.submit({ ...draft(), images: [media('face', 'image')] }, env.ctx);
  assert.equal(result.status, 'failed'); assert.match(result.message, /第 1 张参考图/);
  assert(!result.message.includes('fixture-secret')); assert(!result.message.includes('internal.invalid'));
  assert.equal(env.calls.some(call => call.path === '/generations'), false);
});

test('create rejections are explicit; ambiguous server failures are not resubmitted', async t => {
  for (const status of [422, 503]) {
    const env = await fixture(t, () => ({ status, body: { error: { message: 'service failure' } } }));
    if (status === 422) assert.equal((await cloud.submit(draft(), env.ctx)).status, 'failed');
    else await assert.rejects(cloud.submit(draft(), env.ctx));
    assert.equal(env.calls.length, 1);
  }
});

test('queries never recreate failed, unknown or mismatched tasks', async t => {
  for (const response of [{ id: 'original', status: 'failed', error: { message: 'failed upstream' } },
    { id: 'original', status: 'unknown' }, { id: 'different', status: 'running' }]) {
    const env = await fixture(t, () => response);
    if (response.status === 'failed') assert.equal((await cloud.query('original', draft(), env.ctx)).status, 'failed');
    else await assert.rejects(cloud.query('original', draft(), env.ctx));
    assert.deepEqual(env.calls.map(call => call.method), ['GET']);
  }
});

test('documented cloud lifecycle keeps querying the original task until its terminal result', async t => {
  const statuses = ['queued', 'confirming', 'delayed', 'generating', 'cancelling', 'generating', 'finalizing'];
  let index = 0;
  const env = await fixture(t, call => {
    assert.equal(call.method, 'GET');
    assert.equal(call.path, '/generations/original');
    return { id: 'original', status: statuses[index++] ?? 'succeeded',
      outputs: [{ media_type: 'video', download_url: env.baseUrl + '/result.mp4' }] };
  });
  for (const _status of statuses) {
    assert.deepEqual(await cloud.query('original', draft(), env.ctx), { taskId: 'original', status: 'processing' });
  }
  const result = await cloud.query('original', draft(), env.ctx);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.result.videos[0].url, env.baseUrl + '/result.mp4');
  assert.equal(env.calls.length, statuses.length + 1);
});

test('missing identity or reference fails before upload', async t => {
  const env = await fixture(t, () => assert.fail('must not call upstream'));
  for (const request of [{ ...draft(), extra: {} }, { ...draft(), prompt: '@[node:missing]' }]) {
    assert.equal((await cloud.submit(request, env.ctx)).status, 'failed');
  }
  assert.equal(env.calls.length, 0);
});
