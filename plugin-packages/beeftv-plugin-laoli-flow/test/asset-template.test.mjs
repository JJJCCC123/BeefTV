import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, settings, assets } from './fixture.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { executeImages, assetOutputs } from '../images.mjs';
import { applyLaoliTemplate } from '../template.mjs';

test('real assets replace the empty image template, connect downstream and preserve each original task on reload', async t => {
  const f = await fixture(t);
  await f.configure('setup', settings);
  await f.configure('source', { content: 'first source' });
  await f.runtime.ensureSource(await f.runtime.read());
  f.edit(doc => {
    const { stages } = workflowBinding(doc);
    stages.assets.metadata.content = JSON.stringify(assets);
    stages.assetImages.metadata.composerContent = '本画布全部图片的通用规则';
  });
  const emptyId = workflowBinding(f.get()).stages.assetImages.id;
  const intent = { stopped: () => false, retryItem: (_, operation) => operation() };
  await executeImages(f.runtime, intent);
  const doc = f.get(), { stages } = workflowBinding(doc), outputs = assetOutputs(doc);
  assert.equal(outputs.length, 2);
  assert(!doc.nodes.some(n => n.id === emptyId));
  assert(outputs.some(n => n.id === stages.assetImages.id));
  for (const output of outputs) {
    assert(doc.connections.some(e => e.fromNodeId === output.id && e.toNodeId === stages.matching.id));
    assert.equal(output.metadata.composerContent.split('本画布全部图片的通用规则').length, 2);
  }
  f.edit(current => Object.assign(current, applyLaoliTemplate(current, 'original')));
  assert.deepEqual(assetOutputs(f.get()).map(n => [n.id, n.metadata.taskId, n.metadata.storageKey]), outputs.map(n => [n.id, n.metadata.taskId, n.metadata.storageKey]));
  assert(!f.get().nodes.some(n => n.id === emptyId));
  await executeImages(f.runtime, intent);
  assert.equal(f.submissions.length, 2);
});

test('a new source restores only common image settings and generates fresh assets without carrying the first asset prompt', async t => {
  const f = await fixture(t);
  await f.configure('setup', settings);
  await f.configure('source', { content: 'first source' });
  await f.runtime.ensureSource(await f.runtime.read());
  f.edit(doc => { workflowBinding(doc).stages.assets.metadata.content = JSON.stringify(assets); });
  const intent = { stopped: () => false, retryItem: (_, operation) => operation() };
  await executeImages(f.runtime, intent);
  const old = assetOutputs(f.get()).map(n => n.metadata.taskId);
  f.edit(doc => {
    const node = workflowBinding(doc).stages.assetImages;
    node.metadata.model = 'test::updated-image';
    node.metadata.providerOptions = { imageQuality: 'high' };
    node.metadata.size = '9:16';
  });
  await f.configure('source', { content: 'second source' });
  await f.runtime.ensureSource(await f.runtime.read());
  const template = workflowBinding(f.get()).stages.assetImages;
  assert.equal(template.metadata.model, 'test::updated-image');
  assert.deepEqual(template.metadata.providerOptions, { imageQuality: 'high' });
  assert.equal(template.metadata.size, '9:16');
  assert.equal(template.metadata.taskId, undefined);
  assert.equal(template.metadata.laoliAsset, undefined);
  f.edit(doc => { workflowBinding(doc).stages.assets.metadata.content = JSON.stringify(assets); });
  await executeImages(f.runtime, intent);
  assert.equal(f.submissions.length, 4);
  assert(assetOutputs(f.get()).every(n => !old.includes(n.metadata.taskId)));
  assert(assetOutputs(f.get()).every(n => n.metadata.model === 'test::updated-image'
    && n.metadata.providerOptions.imageQuality === 'high' && n.metadata.size === '9:16'));
  const scene = assetOutputs(f.get()).find(n => n.metadata.laoliAsset.kind === 'scene');
  assert(!scene.metadata.composerContent.includes(assets.assets[0].prompt));
});
