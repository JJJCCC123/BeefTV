import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { automaticVideoParameters, readVideoParameters } from '../video-parameters.mjs';
import { h3Capabilities, h3Fields } from '../runtime-h3.mjs';

const capability = { ratios: ['16:9','9:16','1:1'], defaultRatio: '16:9', resolutions: ['720p','1080p'], defaultResolution: '720p' };
const doc = { nodes: [
  { id: 'controller', metadata: { redrawWorkflow: { steps: [] } } },
  { id: 'original', type: 'video', metadata: { storageKey: 'resource:landscape', naturalWidth: 1080, naturalHeight: 1920 } },
], connections: [{ fromNodeId: 'original', toNodeId: 'controller' }] };
const template = { metadata: { model: 'channel::video', size: '9:16', vquality: '720p', seconds: '15' } };
const catalog = { channels: [{ id: 'channel', models: [{ modelKey: 'video', available: true, capabilityConfig: { video: capability } }] }] };

test('current source resource determines landscape, portrait and resolution on each new video', async () => {
  const values = { landscape: { width: 1920, height: 1080 }, portrait: { width: 720, height: 1280 } };
  const calls = [];
  const runtime = { client: { call: async (tool, input) => {
    calls.push(tool);
    if (tool === 'model.catalog') return catalog;
    assert.equal(input.tool, 'business_get_resources_id'); return { resource: values[input.path.id] };
  } } };
  const current = structuredClone(doc);
  assert.deepEqual(await readVideoParameters(runtime, current, template), { size: '16:9', vquality: '1080p' });
  current.nodes[1].metadata.storageKey = 'resource:portrait';
  assert.deepEqual(await readVideoParameters(runtime, current, template), { size: '9:16', vquality: '720p' });
  assert.deepEqual(template.metadata, { model: 'channel::video', size: '9:16', vquality: '720p', seconds: '15' });
  assert(!calls.some(tool => /submit|enqueue/.test(tool)));
});

test('model capabilities select a supported output without changing the source orientation', () => {
  assert.deepEqual(automaticVideoParameters({ width: 736, height: 1280 }, capability), { size: '9:16', vquality: '720p' });
  assert.deepEqual(automaticVideoParameters({ width: 1920, height: 1080 }, { ...capability, resolutions: ['720P'] }), { size: '16:9', vquality: '720P' });
  assert.throws(() => automaticVideoParameters({ width: 720, height: 1280 }, { ...capability, ratios: ['16:9'] }), /不支持原片画幅/);
  // A resolution chosen on the canvas wins when the model offers it; otherwise the automatic one stays.
  const offered = { ...capability, resolutions: ['480p', '720p', '1080p'] };
  assert.deepEqual(automaticVideoParameters({ width: 1080, height: 1920 }, offered, '480p'), { size: '9:16', vquality: '480p' });
  assert.deepEqual(automaticVideoParameters({ width: 1080, height: 1920 }, offered, '768p'), { size: '9:16', vquality: '1080p' });
  assert.deepEqual(automaticVideoParameters({ width: 1080, height: 1920 }, offered, ''), { size: '9:16', vquality: '1080p' });
});

test('client parameters use the planned segment duration and detected format over old template fields', () => {
  const definition = { configurableItems: { prompt: { required: true }, duration: { min: 3, max: 15 },
    aspect_ratio: { choices: ['16:9 横屏','9:16 竖屏'] }, resolution: { choices: ['720P'] }, input_mode: { choices: ['ref'] } } };
  const old = { metadata: { appH3: { fields: { duration: 15, aspect_ratio: '9:16 竖屏', resolution: '720P' } } } };
  const format = automaticVideoParameters({ width: 1920, height: 1080 }, h3Capabilities(definition, old.metadata.appH3.fields));
  for (const [durationSeconds, outputSeconds] of [[4.2,5],[8.6,9]]) {
    const fields = h3Fields(definition, { metadata: { ...format, composerContent: '当前分镜原文', videoSegmentPlan: { durationSeconds, outputSeconds } } }, old);
    assert.equal(fields.duration, outputSeconds); assert.equal(fields.aspect_ratio, '16:9 横屏');
    assert.equal(fields.resolution, '720P'); assert.equal(fields.input_mode, 'ref');
  }
});

test('missing resource dimensions are probed from actual landscape and portrait media', { skip: !process.env.FFMPEG || !process.env.FFPROBE }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-auto-video-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'resources'));
  for (const [name, size, expected] of [['wide','320x180','16:9'],['tall','180x320','9:16']]) {
    await promisify(execFile)(process.env.FFMPEG, ['-y','-v','error','-f','lavfi','-i','color=c=black:s=' + size + ':r=1','-t','1','-c:v','libx264',join(root,'resources',name + '.mp4')], { windowsHide: true });
    const runtime = { boot: { dataDir: root }, config: { ffprobe: process.env.FFPROBE }, client: { call: async () => ({ resource: { provider: 'local', objectKey: name + '.mp4' } }) } };
    assert.equal((await readVideoParameters(runtime, doc, template, catalog)).size, expected);
  }
});
