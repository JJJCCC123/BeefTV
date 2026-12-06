import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { videoModels, videoModelDefaults } from '../video-settings.mjs';
import { applyTemplate } from '../template.mjs';
import { workflowBinding, nodeConfiguration } from '../model.mjs';

test('cloud defaults come from the preset and live catalog; missing Prism does not select another model', async () => {
  const preferences = JSON.parse(await readFile(new URL('../assets/video-defaults.json', import.meta.url), 'utf8'));
  const model = id => ({ id, protocol: 'hi-run-h3', available: true, capability: 'video', capabilityConfig: { video: { operations: ['reference_to_video'] } } });
  const models = videoModels({ channels: [{ id: 'arbitrary-channel-id', models: ['h3-video', 'h3-video-flex', 'h3-video-prism'].map(model) }] });
  assert.equal(videoModelDefaults(models, preferences).api, 'arbitrary-channel-id::h3-video-prism');
  assert.equal(videoModelDefaults(models.slice(0, 2), preferences).api, undefined);
});

test('loading the same mode preserves each canvas recognition, rendering, prompts and references independently', () => {
  const blueprint = { nodes: [
    { id: 'source', type: 'video', metadata: {} },
    { id: 'recognition', type: 'text', metadata: { model: 'mimo::default', redrawWorkflow: { steps: [{ stage: 'video', nodeId: 'video' }] } } },
    { id: 'video', type: 'video', metadata: { model: 'preset::video', redrawTemplate: { controllerNodeId: 'recognition', stage: 'video' } } },
  ], connections: [{ fromNodeId: 'source', toNodeId: 'recognition' }] };
  const a = applyTemplate({ id: 'a', nodes: [], connections: [] }, blueprint);
  const b = applyTemplate({ id: 'b', nodes: [], connections: [] }, blueprint);
  a.sourceDirectory = 'folder-a'; b.sourceDirectory = 'folder-b';
  workflowBinding(a).controller.metadata.model = 'mimo::a';
  workflowBinding(a).stages.video.metadata = { ...workflowBinding(a).stages.video.metadata, model: 'local::chosen', composerContent: 'A规则', referenceNodeIds: ['A音色'] };
  workflowBinding(b).controller.metadata.model = 'recognition::b';
  workflowBinding(b).stages.video.metadata = { ...workflowBinding(b).stages.video.metadata, model: 'cloud::prism', composerContent: 'B规则', referenceNodeIds: ['B音色'] };
  const loadedA = applyTemplate(a, blueprint), loadedB = applyTemplate(b, blueprint);
  assert.equal(workflowBinding(loadedA).controller.metadata.model, 'mimo::a');
  assert.equal(workflowBinding(loadedB).controller.metadata.model, 'recognition::b');
  assert.equal(nodeConfiguration(workflowBinding(loadedA).stages.video).model, 'local::chosen');
  assert.equal(nodeConfiguration(workflowBinding(loadedB).stages.video).model, 'cloud::prism');
  assert.equal(workflowBinding(loadedA).stages.video.metadata.composerContent, 'A规则');
  assert.deepEqual(workflowBinding(loadedB).stages.video.metadata.referenceNodeIds, ['B音色']);
  workflowBinding(loadedA).stages.video.metadata.model = 'changed-again';
  assert.equal(workflowBinding(loadedB).stages.video.metadata.model, 'cloud::prism');
  assert.equal(loadedA.sourceDirectory, 'folder-a'); assert.equal(loadedB.sourceDirectory, 'folder-b');
});
