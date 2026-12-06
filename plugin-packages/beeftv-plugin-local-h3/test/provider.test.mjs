import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import * as h3 from '../ref2va.mjs';
import { workflow } from '../workflow.mjs';

const image = (text = 'picture', order = 0) => ({ dataUrl: 'data:image/png;base64,' + Buffer.from(text).toString('base64'), order });
const h3Request = () => ({ model: 'h3Ref2va', prompt: 'subject_definitions:\nA character speaks.', images: [image()], duration: 3, resolution: '720p', aspectRatio: '16:9' });

function objectInfo(secondPass = false) {
  const info = {};
  for (const item of Object.values(workflow('check', [], 3, false, 42, 'check', 'localFixed', secondPass))) {
    info[item.class_type] ??= { input: { required: {} } };
    for (const [name, value] of Object.entries(item.inputs)) {
      if (typeof value === 'string') {
        const field = info[item.class_type].input.required[name] ??= [[]];
        field[0].push(value);
      }
    }
  }
  return info;
}

async function fixture(t, handler) {
  const calls = [];
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const request = new Request('http://127.0.0.1' + req.url, { method: req.method, headers: req.headers, ...(raw.length ? { body: raw } : {}) });
      calls.push({ path: req.url, method: req.method });
      const result = await handler(req.url, request, calls);
      res.writeHead(typeof result?.status === 'number' ? result.status : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result?.body ?? result ?? {}));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { ctx: { config: { baseUrl: 'http://127.0.0.1:' + server.address().port }, signal: new AbortController().signal }, calls };
}

test('H3 uploads ordered original media, submits the existing graph, and retrieves the original audio video', async t => {
  let graph, id, uploaded = [];
  const { ctx, calls } = await fixture(t, async (path, request) => {
    if (path === '/object_info') return objectInfo();
    if (path === '/upload/image') {
      const form = await request.formData();
      uploaded.push(await form.get('image').text());
      assert.equal(form.get('overwrite'), 'false');
      return { name: form.get('image').name, subfolder: 'beeftv' };
    }
    if (path === '/prompt') {
      const payload = await request.json();
      graph = payload.prompt; id = payload.prompt_id;
      return { prompt_id: id };
    }
    if (path === '/history/' + id) return { [id]: { status: { completed: true }, outputs: { '40': { gifs: [{ filename: 'silent.mp4' }, { filename: 'clip-audio.mp4', subfolder: 'clips' }] } } } };
    throw new Error('Unexpected request: ' + path);
  });
  const request = h3Request();
  request.images = [{ ...image('scene', 1), id: 'scene' }, { ...image('face', 2), id: 'face' }];
  request.audios = [{ id: 'voice', dataUrl: 'data:audio/wav;base64,' + Buffer.from('voice').toString('base64') }];
  request.prompt = '参考资产：@[node:face] @[node:scene]\n\nsubject_definitions:\n@[node:face] is the person; @[node:scene] is the environment.\n@[node:voice] is the voice.\n【参考资产顺序】\n参考1：人物\n参考2：场景\n【逐镜参考对应】\n镜头1：参考1、参考2\n【台词】\n<d>[Chinese] 请看参考1。</d>';
  const submitted = await h3.submit(request, ctx);
  assert.equal(submitted.status, 'processing');
  assert.deepEqual(uploaded, ['scene', 'face', 'voice']);
  assert.equal(graph['20'].inputs.prompt, '参考资产：<Picture 2> <Picture 1>\n\nsubject_definitions:\n<Picture 2> is the person; <Picture 1> is the environment.\n<Audio 1> is the voice.\n【参考资产顺序】\n<Picture 2>：人物\n<Picture 1>：场景\n【逐镜参考对应】\n镜头1：<Picture 2>、<Picture 1>\n【台词】\n<d>[Chinese] 请看参考1。</d>');
  assert.equal(graph['20'].inputs.length, 73);
  assert.equal(graph['25'].inputs.steps, 8);
  assert.equal(Object.values(graph).filter(node => node.class_type === 'SamplerCustomAdvanced').length, 1);
  assert.deepEqual(graph['51'].inputs.latent, ['splitAv', 0]);
  assert.deepEqual(graph['58'].inputs.samples, ['51', 0]);
  assert.deepEqual(graph['40'].inputs.audio, ['decodeAudio', 0]);
  assert.equal(JSON.parse(graph['10'].inputs.media_state)[2].name, 'Audio 1');
  const result = await h3.query(submitted.taskId, request, ctx);
  assert.equal(result.status, 'succeeded');
  const output = new URL(result.result.videos[0].url);
  assert.equal(output.searchParams.get('filename'), 'clip-audio.mp4');
  assert.equal(output.searchParams.get('subfolder'), 'clips');
  assert.equal(calls.filter(item => item.path === '/prompt').length, 1);
});

test('H3 recipes preserve 720p and first-pass audio with either refinement setting and orientation', () => {
  for (const recipe of ['localFixed', 'realism06', 'officialRef2v']) {
    for (const portrait of [false, true]) {
      for (const secondPass of [false, true]) {
      const graph = workflow('A character speaks.', ['face.png'], 8, portrait, 42, 'clip', recipe, secondPass);
      assert.equal(Object.values(graph).filter(node => node.class_type === 'SamplerCustomAdvanced').length, secondPass ? 2 : 1);
      assert.equal(graph['25'].inputs.steps, recipe === 'officialRef2v' ? 4 : 8);
      assert.equal(graph['26'].inputs.noise_seed, 42);
      assert.deepEqual(graph['splitAv'].inputs.av_latent, ['27', 1]);
      assert.deepEqual(graph['51'].inputs.latent, ['splitAv', 0]);
      assert.equal(graph['51'].inputs['mode.width'], portrait ? 736 : 1280);
      assert.equal(graph['51'].inputs['mode.height'], portrait ? 1280 : 736);
      assert.deepEqual(graph['58'].inputs.samples, [secondPass ? '57' : '51', 0]);
      if (secondPass) {
        assert.equal(graph['55'].inputs.steps, 4);
        assert.equal(graph['55'].inputs.denoise, .3);
        assert.deepEqual(graph['52'].inputs.video_latent, ['51', 0]);
        assert.deepEqual(graph.audioLocked.inputs.samples, ['splitAv', 1]);
        assert.equal(graph.audioMask.inputs.value, 0);
      }
      assert.deepEqual(graph['59'].inputs.image, ['58', 0]);
      assert.equal(graph['59'].inputs.width, portrait ? 720 : 1280);
      assert.equal(graph['59'].inputs.height, portrait ? 1280 : 720);
      assert.deepEqual(graph['decodeAudio'].inputs.samples, ['splitAv', 1]);
      assert.deepEqual(graph['40'].inputs.images, ['59', 0]);
      assert.deepEqual(graph['40'].inputs.audio, ['decodeAudio', 0]);
      for (const node of Object.values(graph)) {
        for (const value of Object.values(node.inputs)) {
          if (Array.isArray(value)) assert.ok(graph[value[0]], 'every connection has a source node');
        }
      }
      if (recipe === 'realism06') assert.deepEqual(graph['23'].inputs.model, ['realism', 0]);
      if (recipe === 'officialRef2v') assert.deepEqual(graph['2'].inputs.model, ['offLora', 0]);
      }
    }
  }
});

test('H3 submit uses the explicit second-pass setting and rejects invalid switches before contacting ComfyUI', async t => {
  const graphs = [];
  const { ctx, calls } = await fixture(t, async (path, request) => {
    if (path === '/object_info') return objectInfo(true);
    if (path === '/upload/image') return { name: (await request.formData()).get('image').name };
    if (path === '/prompt') { const body = await request.json(); graphs.push(body.prompt); return { prompt_id: body.prompt_id }; }
    throw Error('Unexpected request: ' + path);
  });
  for (const secondPass of ['true', 1, null]) {
    const result = await h3.submit({ ...h3Request(), providerOptions: { 'local-h3-ref2va': { secondPass } } }, ctx);
    assert.equal(result.status, 'failed');
    assert.match(result.message, /开关必须为布尔值/);
  }
  assert.equal(calls.length, 0);
  for (const secondPass of [true, false]) {
    const result = await h3.submit({ ...h3Request(), providerOptions: { 'local-h3-ref2va': { secondPass } } }, ctx);
    assert.equal(result.status, 'processing');
    assert.deepEqual(graphs.at(-1)['58'].inputs.samples, [secondPass ? '57' : '51', 0]);
  }
  assert.equal(graphs.length, 2);
});

test('unresolved prompt references fail before uploads or inference submission', async t => {
  const { ctx, calls } = await fixture(t, () => { throw Error('must not contact service'); });
  for (const prompt of ['@[node:missing]', '【逐镜参考对应】\n镜头1：参考2', '<Picture 0>', '<Audio 1>']) {
    const result = await h3.submit({ ...h3Request(), prompt }, ctx);
    assert.equal(result.status, 'failed');
    assert.match(result.message, /参考|素材/);
  }
  assert.equal(calls.length, 0);
});

test('H3 preparation rejects missing models and invalid references before creating a job', async t => {
  const { ctx, calls } = await fixture(t, () => ({}));
  const invalid = await h3.submit({ ...h3Request(), duration: 20 }, ctx);
  assert.equal(invalid.status, 'failed');
  assert.equal(calls.length, 0);
  const missing = await h3.submit(h3Request(), ctx);
  assert.equal(missing.status, 'failed');
  assert.match(missing.message, /缺少节点/);
  assert.equal(calls.length, 1);
});

test('H3 resume only queries queue/history, including absence and execution failure', async t => {
  let state = 'queued';
  const { ctx, calls } = await fixture(t, path => {
    if (path === '/queue') return { queue_running: state === 'queued' ? [[1, 'existing-job']] : [], queue_pending: [] };
    return state === 'failed' ? { 'existing-job': { status: { status_str: 'error', messages: [['execution_error', { exception_message: 'GPU memory exhausted' }]] } } } : {};
  });
  assert.equal((await h3.query('existing-job', {}, ctx)).status, 'processing');
  state = 'missing';
  await assert.rejects(h3.query('existing-job', {}, ctx), /不会重新提交/);
  state = 'failed';
  assert.deepEqual(await h3.query('existing-job', {}, ctx), { taskId: 'existing-job', status: 'failed', message: 'GPU memory exhausted' });
  assert.ok(calls.every(item => item.method === 'GET' || item.path === '/free'));
  assert.equal(calls.filter(item => item.path === '/prompt').length, 0);
});

test('H3 completed task with no audio output is a failure', async t => {
  const { ctx } = await fixture(t, () => ({ job: { status: { completed: true }, outputs: { '40': { gifs: [{ filename: 'silent.mp4' }] } } } }));
  assert.equal((await h3.query('job', {}, ctx)).status, 'failed');
});

test('H3 rejects non-local service addresses and honors cancellation', async () => {
  const ctx = { config: { baseUrl: 'https://external.example' } };
  assert.equal((await h3.submit(h3Request(), ctx)).status, 'failed');
  const canceled = new AbortController(); canceled.abort(new Error('cancelled'));
  await assert.rejects(h3.submit(h3Request(), { ...ctx, signal: canceled.signal }), /cancelled/);
});

test('H3 unknown submission response never triggers another submission', async t => {
  const { ctx, calls } = await fixture(t, async (path, request) => {
    if (path === '/object_info') return objectInfo();
    if (path === '/upload/image') return { name: (await request.formData()).get('image').name };
    return { status: 503, body: { error: 'connection lost after submit' } };
  });
  await assert.rejects(h3.submit(h3Request(), ctx), /connection lost/);
  assert.equal(calls.filter(item => item.path === '/prompt').length, 1);
});
