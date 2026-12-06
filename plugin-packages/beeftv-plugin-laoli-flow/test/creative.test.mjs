import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, settings, topics } from './fixture.mjs';
import { applyLaoliTemplate } from '../template.mjs';
import { readTopics } from '../contracts.mjs';
import { runtimeForCanvas } from '../runtime.mjs';
import { activeStages, laoliWorkflowVersion } from '../profile.mjs';
import { approvalStamp } from '../state.mjs';
import { workflowBinding, executionOrder } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { executeWorkflow } from '../../beeftv-plugin-redraw-flow/runner-core.mjs';

const run = (f, stage) => executeWorkflow({ canvasId: f.get().id, action: 'run', operationId: crypto.randomUUID(), stage }, f.runtime);
const approve = (f, stage, extra = {}) => f.configure('approve', { stage, stamp: approvalStamp(f.get(), stage), ...extra });
test('ordinary canvases retain their native runtime', async () => {
  const runtime = { boot: { request: { canvasId: 'ordinary-canvas', action: 'load' } }, read: async () => ({ nodes: [] }) };
  assert.equal(await runtimeForCanvas(runtime), runtime);
});

async function finish(f, route = 'original') {
  for (let count = 0; count < 12; count++) {
    const result = await run(f);
    if (result.status !== 'waiting') return result;
    assert.equal(result.waiting.kind, 'approval');
    await approve(f, result.waiting.stage, result.waiting.stage === 'topics' ? { choice: 'T01', route } : {});
  }
  assert.fail('flow did not finish');
}

for (const [mode, sourceType, route] of [['original'], ['adaptation', 'novel'], ['adaptation', 'script'], ['hotspot', null, 'original'], ['hotspot', null, 'benchmark']]) {
  test(`${mode}/${sourceType || route || 'default'} executes to existing export with live faces, voices and no original video`, async t => {
    const f = await fixture(t, mode);
    assert.equal((await run(f)).waiting.kind, 'setup');
    assert.equal(f.submissions.length, 0);
    await f.configure('setup', { ...settings, ...(sourceType ? { sourceType } : {}) });
    assert.equal((await run(f)).waiting.kind, 'source');
    await f.configure('source', { content: '本批第1集，小明回家，小明：“我回来了。”' });
    f.edit(doc => doc.nodes.push(
      { id: 'face', type: 'image', title: '小明', metadata: { content: '/face.png', storageKey: 'resource:face' } },
      { id: 'voice', type: 'audio', title: '小明', metadata: { content: '/voice.wav', storageKey: 'resource:voice' } },
    ));
    await f.configure('attach-references', { kind: 'characters', nodeIds: ['face'] });
    await f.configure('attach-references', { kind: 'voices', nodeIds: ['voice'] });
    f.edit(doc => {
      const stage = workflowBinding(doc).stages.script;
      stage.metadata.model = `${mode}::custom-model`; stage.metadata.composerContent = '本画布独有剧本规则';
    });
    assert.equal((await finish(f, route)).status, 'succeeded');
    const doc = f.get(), { stages, controller } = workflowBinding(doc);
    assert(!stages.sourceVideo && !stages.recognition); assert.equal(f.recognitions.length, 0);
    assert.equal(controller.metadata.redrawWorkflow.version, laoliWorkflowVersion);
    assert.equal(controller.metadata.pluginData.redrawDelivery.savedPath, 'test-export.mp4');
    const script = f.submissions.find(item => item.stage === 'script');
    assert.equal(script.model, `${mode}::custom-model`);
    assert(script.inputs.some(node => node.id === stages.source.id && node.metadata.content.includes('我回来了')));
    const image = f.submissions.find(item => item.kind === 'image' && item.references.includes('face'));
    assert(image); assert(!f.submissions.filter(item => item.kind === 'image' && item.nodeId !== image.nodeId).some(item => item.references.includes('face')));
    const videos = f.submissions.filter(item => item.kind === 'video'); assert.equal(videos.length, 1);
    const video = doc.nodes.find(node => node.id === videos[0].nodeId);
    assert(video.metadata.referenceNodeIds.includes('voice'));
    assert.deepEqual(video.metadata.videoSegmentPlan.internalShotIds, ['S01', 'S02']);
    assert.equal(video.metadata.seconds, '5'); assert.equal(video.metadata.size, '9:16');
    assert.deepEqual(video.metadata.generationExecutor, { pluginId: 'local-redraw-flow', id: 'h3-video' });
    for (const stage of activeStages(doc).filter(item => !['manual', 'source-video'].includes(item.kind))) {
      if (stage.kind === 'images') {
        assert(stages[stage.key].metadata.laoliAsset, 'the image step focuses a real asset');
        assert.equal(stages[stage.key].metadata.generationExecutor, undefined, 'a real asset retains native per-image generation');
        continue;
      }
      assert.deepEqual(stages[stage.key].metadata.generationExecutor, { pluginId: 'local-laoli-flow', id: 'stage' });
    }
    if (sourceType === 'script') {
      assert(!f.submissions.some(item => ['registration', 'ip', 'bible', 'episodes'].includes(item.stage)));
      assert.equal(stages.script.title, '外来剧本润色');
    }
    if (mode === 'hotspot') {
      assert.equal(f.submissions.filter(item => item.stage === 'recon').length, route === 'benchmark' ? 1 : 0);
      const registration = f.submissions.find(item => item.stage === 'registration');
      assert(registration.inputs.some(node => node.id === stages.topics.id && readTopics(node.metadata.content)[0].id === 'T01'));
      assert(registration.inputs.some(node => node.id === stages.setup.id && JSON.parse(node.metadata.content).topicChoice === 'T01'));
    }
    const count = f.submissions.length; await run(f); assert.equal(f.submissions.length, count, 'completed task must not be resubmitted');
  });
}

test('hotspot rejects invented candidate IDs and a new input clears the previous choice before creating a new batch', async t => {
  const f = await fixture(t, 'hotspot'); await f.configure('setup', settings);
  await f.configure('source', { content: '第一份热点资料' });
  assert.equal((await run(f)).waiting.stage, 'topics');
  await assert.rejects(approve(f, 'topics', { choice: '不存在', route: 'original' }), /当前候选/);
  await approve(f, 'topics', { choice: 'T01', route: 'original' });
  assert(!activeStages(f.get()).some(item => item.key === 'recon'));
  await f.configure('source', { content: '第二份热点资料' });
  const binding = workflowBinding(f.get());
  assert.equal(binding.settings.topicChoice, undefined); assert.equal(binding.settings.topicRoute, undefined);
  assert(activeStages(f.get()).some(item => item.key === 'recon'));
  assert.equal((await run(f)).waiting.stage, 'topics');
  assert.equal(f.submissions.filter(item => item.stage === 'topics').length, 2);
  assert(!f.submissions.some(item => item.stage === 'registration'));
  assert.throws(() => readTopics(JSON.stringify({ topics: [{ ...topics.topics[0], facts: 'invented' }] })), /不完整/);
});

test('changing adaptation input type changes its live topology without replacing authored rules', async t => {
  const f = await fixture(t, 'adaptation');
  await f.configure('setup', { ...settings, sourceType: 'novel' });
  f.edit(doc => { workflowBinding(doc).stages.script.metadata.composerContent = '我自己的润色规则'; });
  const ip = workflowBinding(f.get()).stages.ip;
  f.edit(doc => { const node = doc.nodes.find(item => item.id === ip.id); node.position = { x: 19, y: 29 }; node.metadata.content = '保留我的角色开发'; });
  await f.configure('setup', { ...settings, sourceType: 'script' });
  assert(!executionOrder(f.get()).includes('ip'));
  const archived = f.get().nodes.find(node => node.id === ip.id), folder = f.get().nodes.find(node => node.id === archived.parentId);
  assert(folder.metadata.frame.collapsed);
  assert.equal(archived.metadata.content, '保留我的角色开发');
  assert.equal(workflowBinding(f.get()).stages.script.metadata.composerContent, '我自己的润色规则');
  await f.configure('setup', { ...settings, sourceType: 'novel' });
  assert(executionOrder(f.get()).includes('ip'));
  assert.deepEqual(workflowBinding(f.get()).stages.ip.position, { x: 19, y: 29 });
  assert.equal(workflowBinding(f.get()).stages.ip.parentId, undefined);
  assert.equal(workflowBinding(f.get()).stages.script.metadata.composerContent, '我自己的润色规则');
});

test('editing hotspot input directly on the canvas cannot reuse an old topic selection', async t => {
  const f = await fixture(t, 'hotspot'); await f.configure('setup', settings);
  await f.configure('source', { content: '原热点材料' }); await run(f);
  await approve(f, 'topics', { choice: 'T01', route: 'original' });
  f.edit(doc => { workflowBinding(doc).stages.source.metadata.content = '在画布上改成新的热点材料'; });
  assert.equal((await run(f)).waiting.stage, 'topics');
  assert.equal(workflowBinding(f.get()).settings.topicChoice, undefined);
  assert.equal(f.submissions.filter(item => item.stage === 'topics').length, 2);
});

for (const mode of ['original', 'adaptation', 'hotspot']) test(`${mode} upgrades its old grid once and preserves edited positions, rules and disconnected inputs`, () => {
  const doc = applyLaoliTemplate({ id: mode, nodes: [], connections: [] }, mode);
  const { controller, stages } = workflowBinding(doc);
  controller.metadata.redrawWorkflow.version = 1;
  controller.metadata.redrawWorkflow.steps.forEach((item, index) => {
    stages[item.stage].position = { x: (index % 6) * 430, y: Math.floor(index / 6) * 360 };
    delete stages[item.stage].metadata.generationExecutor;
  });
  stages.script.position = { x: 31, y: 47 }; stages.script.metadata.composerContent = '自定义';
  doc.connections = doc.connections.filter(edge => edge.fromNodeId !== stages.script.id || edge.toNodeId !== stages.roundtable.id);
  const next = applyLaoliTemplate(doc, mode), binding = workflowBinding(next);
  assert.equal(binding.controller.metadata.redrawWorkflow.version, laoliWorkflowVersion);
  assert.deepEqual(binding.stages.script.position, { x: 31, y: 47 });
  assert.equal(binding.stages.script.metadata.composerContent, '自定义');
  assert(!next.connections.some(edge => edge.fromNodeId === stages.script.id && edge.toNodeId === stages.roundtable.id));
  assert(binding.stages.assets.position.y < binding.stages.decision.position.y);
  assert.deepEqual(applyLaoliTemplate(next, mode), next, 'loading the complete graph twice must be idempotent');
});

test('creative text failure retries three times and stops before downstream generation', async t => {
  const f = await fixture(t, 'original', { result: record => record.stage === 'registration' ? { failed: true } : undefined });
  await f.configure('setup', settings); await f.configure('source', { content: '小明的原创故事' });
  await assert.rejects(run(f), /temporary failure/);
  assert.equal(f.submissions.filter(item => item.stage === 'registration').length, 4);
  assert(!f.submissions.some(item => item.stage === 'ip'));
  assert.equal(workflowBinding(f.get()).controller.metadata.pluginData.redrawRun.steps.registration.retryCount, 3);
});
