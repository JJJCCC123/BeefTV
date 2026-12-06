import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, assets, shots, feed } from './fixture.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { assertVideoDraft } from '../../beeftv-plugin-redraw-flow/video-contract.mjs';
import { stageBasis } from '../state.mjs';

async function prepared(t, options = {}) {
  const f = await fixture(t, 'original', options);
  f.edit(doc => {
    const { controller, stages } = workflowBinding(doc);
    controller.metadata.redrawWorkflow.executionId = 'current';
    const engineering = structuredClone(shots);
    engineering.shots[0].text += '\n状态：低头→抬头\n卡 ID：CARD-01';
    const catalogue = structuredClone(assets), delivery = structuredClone(feed);
    for (const id of options.extraAssets || []) catalogue.assets.push({ id, kind: 'prop', name: id, prompt: id, dependsOn: [] });
    delivery.units[0].assetIds.push(...options.extraAssets || []);
    stages.assets.metadata.content = JSON.stringify(catalogue);
    stages.storyboard.metadata.content = JSON.stringify(engineering);
    stages.feed.metadata.content = JSON.stringify(delivery);
    stages.qc.metadata.content = '{"passed":true,"issues":[]}';
    for (const asset of catalogue.assets) doc.nodes.push({ id: 'image-' + asset.id, type: 'image', metadata: {
      storageKey: 'resource:' + asset.id, laoliAsset: { id: asset.id },
      redrawOutput: { controllerNodeId: controller.id, executionId: 'current', stage: 'assetImages' } } });
  });
  const result = await f.runtime.prepareVideoDrafts();
  const video = () => f.get().nodes.find(n => n.id === result.nodeIds[0]);
  return { ...f, video };
}

test('the native submit entry accepts cleaned feed with exact dialogue and sound, and preserves its source', async t => {
  const f = await prepared(t), node = f.video();
  assert(!node.metadata.composerContent.includes('卡 ID：CARD-01'));
  assert(node.metadata.videoSegmentPlan.sourceShots[0].text.includes('卡 ID：CARD-01'));
  assert.doesNotThrow(() => assertVideoDraft(f.get(), node));
  const receipt = await f.runtime.submitGeneration(node.id, 'video');
  assert.equal(f.submissions.length, 1);
  assert.equal(f.submissions[0].model, 'test::video');
  assert(f.submissions[0].prompt.includes('我回来了。'));
  assert(f.submissions[0].prompt.includes('门响。'));
  f.edit(doc => workflowBinding(doc).stages.feed.metadata.content += 'changed');
  assert.equal((await f.runtime.submitGeneration(node.id, 'video')).taskId, receipt.taskId);
  assert.equal(f.submissions.length, 1, 'accepted work stays collectible after an upstream edit');
});

test('changes to speech, sound, feed, storyboard, source identity or only the video prompt block paid submission', async t => {
  for (const change of [
    (doc, node) => { node.metadata.composerContent = node.metadata.prompt = node.metadata.prompt.replace('我回来了。', '我到了。'); },
    (doc, node) => { node.metadata.videoSegmentPlan.videoMotionPrompt = node.metadata.videoSegmentPlan.videoMotionPrompt.replace('门响。', ''); },
    doc => { workflowBinding(doc).stages.feed.metadata.content += '\n '; },
    doc => { workflowBinding(doc).stages.storyboard.metadata.content += '\n '; },
    (doc, node) => { node.metadata.videoSegmentPlan.laoliFeedSource.unitId = 'other'; },
    (doc, node) => { node.metadata.videoSegmentPlan.sourceShots[0].text = 'changed'; },
    (doc, node) => { node.metadata.laoliVoiceRoles = []; },
  ]) {
    const f = await prepared(t), id = f.video().id;
    f.edit(doc => change(doc, doc.nodes.find(n => n.id === id)));
    await assert.rejects(f.runtime.submitGeneration(id, 'video'), { flowCode: 'video-storyboard-changed' });
    assert.equal(f.submissions.length, 0);
    assert.equal(f.calls.filter(c => c.tool === 'canvas.generation.propose').length, 0);
  }
});

test('matching uses the installed reference policy, keeps scene and character images and records omitted props', async t => {
  const extraAssets = Array.from({ length: 8 }, (_, i) => 'P0' + i);
  const selected = [...assets.assets.map(a => a.id), ...extraAssets.slice(0, -1)];
  const f = await prepared(t, { extraAssets, referenceAssetIds: selected }), node = f.video();
  assert.deepEqual(node.metadata.referenceNodeIds, selected.map(id => 'image-' + id));
  assert.equal(node.metadata.videoReferenceOrder.length, 9);
  assert.equal(node.metadata.videoSegmentPlan.referenceAdjustments[0].omittedPropAssetIds[0], 'P07');
  assert.equal(f.get().nodes.filter(n => n.type === 'image').length, 11, 'this isolated video fixture retains its original image configuration entry');
  assert.equal(JSON.parse(workflowBinding(f.get()).stages.feed.metadata.content).units[0].assetIds.length, 10);
  const mapping = JSON.parse(workflowBinding(f.get()).stages.matching.metadata.content).units[0];
  assert.deepEqual(mapping.assets.map(a => a.assetId), selected);
  assert.deepEqual(mapping.omittedPropAssetIds, ['P07']);
  assert.doesNotThrow(() => assertVideoDraft(f.get(), node));
  assert(node.metadata.composerContent.includes('门响。'));
  assert(!f.get().connections.some(e => e.fromNodeId === 'image-P07' && e.toNodeId === node.id));
  const before = f.get();
  await f.runtime.prepareVideoDrafts();
  assert.deepEqual(f.get().nodes, before.nodes);
  assert.equal(f.submissions.length, 0, 'preparation is free');
});

test('a capacity conflict preserves the original unit without extra splits or paid work', async t => {
  await assert.rejects(prepared(t, { videoCapability: { references: { maxImages: 1 } } }), { flowCode: 'video-shot-over-limit' });
});

test('matching cannot reuse a completed review after its upstream or selected video model changes', async t => {
  for (const change of [
    doc => { workflowBinding(doc).stages.feed.metadata.content += '\n'; },
    doc => { workflowBinding(doc).stages.video.metadata.model = 'other::video'; },
  ]) {
    const f = await prepared(t);
    f.edit(doc => {
      const qc = workflowBinding(doc).stages.qc;
      qc.metadata.taskId = 'review-task';
      qc.metadata.laoliStageReceipt = { basis: stageBasis(doc, qc, 'qc') };
    });
    await f.runtime.prepareVideoDrafts();
    f.edit(change);
    await assert.rejects(f.runtime.prepareVideoDrafts(), { flowCode: 'video-review-stale' });
    assert.equal(f.submissions.length, 0);
  }
});
