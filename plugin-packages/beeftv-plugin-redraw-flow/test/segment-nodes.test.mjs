import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareSegmentNodes, executeKeyframes } from '../runtime-segments.mjs';
import { executeVideos } from '../runtime-videos.mjs';
import { assertVideoDraft } from '../video-contract.mjs';
import { serialExecutor } from '../shared.mjs';
import { stageState } from '../model.mjs';
import { segmentCanvas, segmentRuntime, finishKeyframes, script } from './fixtures/segment-canvas.mjs';

const owned = (doc, stage) => doc.nodes.filter(n => n.metadata?.redrawOutput?.stage === stage);
const inputs = (doc, id) => doc.connections.filter(e => e.toNodeId === id).map(e => e.fromNodeId).sort();

test('keyframes are built once per segment from the script and matched assets; preparing again changes nothing', async () => {
  const { runtime, state } = segmentRuntime(segmentCanvas());
  const { nodeIds, executionId } = await prepareSegmentNodes(runtime, 'keyframes');
  assert.equal(executionId, 'run');
  assert.equal(nodeIds.length, 2);
  const [first, second] = nodeIds.map(id => state.doc.nodes.find(n => n.id === id));
  assert.deepEqual(owned(state.doc, 'keyframes').map(n => n.id), nodeIds);
  assert.equal(first.type, 'image');
  assert.equal(first.metadata.model, 'image-api::still');
  assert.equal(first.metadata.size, '16:9', 'the still takes the landscape source orientation');
  assert.match(first.metadata.prompt, /^写实剧照。\n\n短剧第1段「回家」/);
  assert.equal(first.metadata.composerContent, first.metadata.prompt);
  // Scene first, then the people the keyframe prompt put in frame.
  assert.deepEqual(first.metadata.referenceNodeIds, ['kitchen', 'girl']);
  assert.deepEqual(inputs(state.doc, first.id), ['girl', 'kitchen']);
  assert.match(first.metadata.prompt, /画面瞬间：小满双手扶着水槽边/);
  // The phone is used later in the segment, not in the opening frame.
  assert.deepEqual(second.metadata.referenceNodeIds, ['laundry', 'girl']);
  assert.deepEqual(state.doc.nodes.find(n => n.id === 'keyframes').metadata.redrawSegmentHandoff, { executionId: 'run', nodeIds });
  const commits = state.commits;
  assert.deepEqual(await prepareSegmentNodes(runtime, 'keyframes'), { nodeIds, executionId });
  assert.equal(state.commits, commits);
});

test('a trial round builds only the chosen segments; widening it reopens the stage and keeps the trial nodes', async () => {
  const doc = segmentCanvas();
  doc.nodes.find(n => n.id === 'control').metadata.pluginData = { redrawMode: { trialSegments: [2] } };
  const { runtime, state } = segmentRuntime(doc);
  const trial = await prepareSegmentNodes(runtime, 'keyframes');
  assert.equal(trial.nodeIds.length, 1);
  assert.deepEqual(owned(state.doc, 'keyframes').map(n => n.metadata.redrawSegment.index), [2]);
  finishKeyframes(state);
  assert.equal(stageState(state.doc, 'keyframes').status, 'succeeded');
  state.doc.nodes.find(n => n.id === 'control').metadata.pluginData.redrawMode.trialSegments = [];
  assert.equal(stageState(state.doc, 'keyframes').status, 'pending');
  const full = await prepareSegmentNodes(runtime, 'keyframes');
  assert.equal(full.nodeIds.length, 2);
  assert(full.nodeIds.includes(trial.nodeIds[0]));
  state.doc.nodes.find(n => n.id === 'control').metadata.pluginData.redrawMode.trialSegments = [5];
  await assert.rejects(prepareSegmentNodes(runtime, 'keyframes'), /试拍分段 5 超出了分段剧本的 2 段/);
});

test('a new round keeps the earlier keyframes with their tasks but moves them out of the slots the new ones take', async () => {
  const { runtime, state } = segmentRuntime(segmentCanvas());
  const first = await prepareSegmentNodes(runtime, 'keyframes');
  finishKeyframes(state);
  const control = state.doc.nodes.find(n => n.id === 'control');
  control.metadata.redrawWorkflow.executionId = 'run-2';
  for (const node of state.doc.nodes) if (node.metadata?.redrawAssetItem) node.metadata.redrawAssetItem.executionId = 'run-2';
  const second = await prepareSegmentNodes(runtime, 'keyframes');
  const at = id => state.doc.nodes.find(n => n.id === id);
  const fresh = second.nodeIds.map(at), earlier = first.nodeIds.map(at);
  assert.equal(earlier.every(n => n.metadata.taskId), true, 'the earlier results stay with their tasks');
  const lowest = Math.max(...fresh.map(n => n.position.y));
  assert.equal(earlier.every(n => n.position.x === fresh[0].position.x && n.position.y > lowest), true);
  assert.equal(new Set([...fresh, ...earlier].map(n => n.position.y)).size, 4, 'no two keyframes share a place');
  const commits = state.commits;
  await prepareSegmentNodes(runtime, 'keyframes');
  assert.equal(state.commits, commits, 'moved once');
});

test('a portrait source takes the closest portrait size the keyframe model offers', async () => {
  const { runtime, state } = segmentRuntime(segmentCanvas(), { source: { width: 1080, height: 1440 } });
  const { nodeIds } = await prepareSegmentNodes(runtime, 'keyframes');
  assert.equal(state.doc.nodes.find(n => n.id === nodeIds[0]).metadata.size, '3:4');
});

test('the video waits for keyframes, then carries the keyframe as picture 1, the assets and the speaker voice', async () => {
  const { runtime, state } = segmentRuntime(segmentCanvas());
  await prepareSegmentNodes(runtime, 'keyframes');
  await assert.rejects(prepareSegmentNodes(runtime, 'video'), { flowCode: 'step-input' });
  finishKeyframes(state);
  const keyframes = owned(state.doc, 'keyframes').map(n => n.id);
  const { nodeIds } = await prepareSegmentNodes(runtime, 'video');
  const [first, second] = nodeIds.map(id => state.doc.nodes.find(n => n.id === id));
  // The video gets the girl's sheet cut into face and costume, once for both segments; the keyframes kept the whole sheet.
  const crops = state.doc.nodes.filter(n => n.metadata?.redrawCrop?.sourceNodeId === 'girl');
  assert.deepEqual(crops.map(n => [n.title, n.metadata.redrawCrop.part]), [['小满 · 脸', 'face'], ['小满 · 服装', 'costume']]);
  assert.deepEqual(state.uploads, ['girl/face.png', 'girl/costume.png']);
  const [face, costume] = crops.map(n => n.id);
  assert.equal(first.type, 'video');
  assert.deepEqual(first.metadata.videoReferenceOrder, [keyframes[0], face, costume, 'kitchen']);
  assert.deepEqual(first.metadata.referenceNodeIds, [keyframes[0], face, costume, 'kitchen', 'voice-girl']);
  assert.deepEqual(inputs(state.doc, first.id), [keyframes[0], face, costume, 'kitchen', 'voice-girl'].sort());
  assert.deepEqual(second.metadata.videoReferenceOrder, [keyframes[1], face, costume, 'laundry', 'phone']);
  assert.match(first.metadata.prompt, new RegExp(`脸型、五官和发型完全参照 @\\[node:${face}\\]，服装完全参照 @\\[node:${costume}\\]；参考图的棚拍背景不得出现在画面里`));
  // A second pass reuses the crops instead of cutting and uploading again.
  await prepareSegmentNodes(runtime, 'video');
  assert.equal(state.uploads.length, 2);
  assert.equal(first.metadata.seconds, '7', 'the six planned seconds plus the one-second hold');
  assert.equal(first.metadata.videoSegmentPlan.outputSeconds, 7);
  assert.equal(first.metadata.size, '16:9');
  assert.equal(first.metadata.vquality, '720p');
  assert.equal(first.metadata.generationMode, 'video');
  assert.equal(first.metadata.videoEditOperation, 'reference_to_video');
  assert.deepEqual(first.metadata.providerOptions, { 'local-h3-ref2va': { seed: 123 } });
  assert.match(first.metadata.prompt, /^subject_definitions:\n[\s\S]*\ndetailed_description:\nActing direction[^\n]*\n当前画布完整规则\n/);
  assert.match(first.metadata.prompt, /小满 \(S1\) says in an off-screen voiceover: <d>\[Chinese\] 先别出声。<\/d> while the lips of 小满 remain completely closed\./);
  // The father is only heard on the phone and has no bound voice.
  assert.match(second.metadata.prompt, /电话里传来 爸爸 \(S2\) 的声音：<d>\[Chinese\] 你别开门。<\/d>/);
  for (const node of [first, second]) assert.doesNotThrow(() => assertVideoDraft(state.doc, node));
});

test('drafts follow the live template and script; submitted segments stay unless their own segment changed', async () => {
  const { runtime, state } = segmentRuntime(segmentCanvas());
  await prepareSegmentNodes(runtime, 'keyframes'); finishKeyframes(state);
  const [a, b] = (await prepareSegmentNodes(runtime, 'video')).nodeIds;
  const node = id => state.doc.nodes.find(n => n.id === id);
  Object.assign(node(a).metadata, { taskId: 'accepted-a' });
  // A new model or template wording reaches only the draft that has not been submitted.
  Object.assign(node('video').metadata, { model: 'another-user-selected-model', prompt: '新规则', composerContent: '新规则' });
  await prepareSegmentNodes(runtime, 'video');
  assert.equal(node(a).metadata.model, 'local-h3-ref2va::h3Ref2va');
  assert.equal(node(b).metadata.model, 'another-user-selected-model');
  assert.match(node(b).metadata.prompt, /\ndetailed_description:\nActing direction[^\n]*\n新规则\n/);
  // Editing the second segment rebuilds its draft and keeps the accepted first segment.
  const script2 = script.replace('你别开门。', '千万别开门。');
  node('script').metadata.content = script2;
  await prepareSegmentNodes(runtime, 'video');
  assert.match(node(b).metadata.prompt, /千万别开门/);
  assert.equal(node(a).metadata.taskId, 'accepted-a');
  assert.doesNotThrow(() => assertVideoDraft(state.doc, node(b)));
  // Editing the first segment after its video was accepted stops before anything is submitted.
  node('script').metadata.content = script2.replace('先别出声。', '别出声。');
  await assert.rejects(prepareSegmentNodes(runtime, 'video'), { flowCode: 'segment-changed' });
  assert.equal(node(a).metadata.taskId, 'accepted-a');
});

test('a hand-edited draft or a retryable failure is handled before any new submission', async () => {
  const { runtime, state } = segmentRuntime(segmentCanvas());
  const [a, b] = (await prepareSegmentNodes(runtime, 'keyframes')).nodeIds;
  const node = id => state.doc.nodes.find(n => n.id === id);
  node(a).metadata.composerContent = '手改的关键帧';
  await assert.rejects(prepareSegmentNodes(runtime, 'keyframes'), { flowCode: 'segment-edited' });
  node(a).metadata.composerContent = node(a).metadata.redrawTemplateApplied.prompt;
  Object.assign(node(b).metadata, { taskId: 'failed-b', taskOutcome: { phase: 'failed', regenerate: 'allowed' } });
  node('keyframes').metadata.composerContent = '换了风格。';
  await prepareSegmentNodes(runtime, 'keyframes');
  assert.equal(node(b).metadata.taskId, 'failed-b', 'the failed task stays the retry target');
  assert.match(node(b).metadata.prompt, /^换了风格。/);
});

test('a segment without a matching character picture stops before any node is written', async () => {
  const doc = segmentCanvas();
  doc.nodes = doc.nodes.filter(n => n.id !== 'girl');
  const { runtime, state } = segmentRuntime(doc);
  await assert.rejects(prepareSegmentNodes(runtime, 'keyframes'), error => error.flowCode === 'segment-assets' && /小满/.test(error.message));
  assert.equal(state.commits, 0);
});

test('a segment its plan does not cover, or covers against the rules, stops before any node is written', async () => {
  const doc = segmentCanvas(), content = id => segmentCanvas().nodes.find(n => n.id === id).metadata.content;
  doc.nodes.find(n => n.id === 'keyframePrompts').metadata.content = content('keyframePrompts').split('## 第02段')[0];
  const { runtime, state } = segmentRuntime(doc);
  await assert.rejects(prepareSegmentNodes(runtime, 'keyframes'), error => error.flowCode === 'segment-direction' && /第02段：没有写关键帧提示词/.test(error.message));
  state.doc.nodes.find(n => n.id === 'keyframePrompts').metadata.content = content('keyframePrompts').replace('入画：小满\n场景：白天的厨房', '入画：小满、爸爸\n场景：白天的厨房');
  await assert.rejects(prepareSegmentNodes(runtime, 'keyframes'), error => error.flowCode === 'segment-direction' && /第01段：入画的「爸爸」不在本段出场名单（小满）里/.test(error.message));
  // The keyframes do not wait for the director, which plans the video after them.
  state.doc.nodes.find(n => n.id === 'keyframePrompts').metadata.content = content('keyframePrompts');
  state.doc.nodes.find(n => n.id === 'director').metadata.content = '';
  assert.equal(state.commits, 0);
  await prepareSegmentNodes(runtime, 'keyframes'); finishKeyframes(state);
  const commits = state.commits;
  await assert.rejects(prepareSegmentNodes(runtime, 'video'), error => error.flowCode === 'segment-direction' && /导演没有通过检查：第01段：没有写导演方案/.test(error.message));
  assert.equal(state.commits, commits);
});

test('a segment longer than the selected video model stops before submission', async () => {
  const { runtime, state } = segmentRuntime(segmentCanvas());
  await prepareSegmentNodes(runtime, 'keyframes'); finishKeyframes(state);
  const call = runtime.client.call;
  runtime.client.call = async (tool, input) => tool === 'model.catalog'
    ? { models: [{ id: 'local-h3-ref2va::h3Ref2va', available: true, capabilityConfig: { video: { ratios: ['16:9'], resolutions: ['720p'], duration: { min: 3, max: 5, step: 1 } } } }] }
    : call(tool, input);
  await assert.rejects(prepareSegmentNodes(runtime, 'video'), error => error.flowCode === 'video-shot-over-limit' && /第01段有 6 秒/.test(error.message));
});

test('keyframes are submitted and collected once each', async () => {
  const { runtime, state } = segmentRuntime(segmentCanvas());
  const submitted = [];
  Object.assign(runtime, {
    submitGeneration: async (id, kind) => { assert.equal(kind, 'image'); submitted.push(id); return { nodeId: id, taskId: 'task-' + id }; },
    collectGeneration: async ({ nodeId }) => { state.doc.nodes.find(n => n.id === nodeId).metadata.storageKey = 'resource:' + nodeId; },
  });
  const { nodeIds } = await executeKeyframes(runtime, { retryItem: (_, operation) => operation() });
  assert.deepEqual(submitted, nodeIds);
});

test('stopping a video stage collects the accepted segment and does not submit the next one', async () => {
  const doc = { id: 'canvas', nodes: [{ id: 'controller', metadata: { redrawWorkflow: { steps: [{ stage: 'video', nodeId: 'video' }], executionId: 'run' } } },
    { id: 'video', type: 'video', metadata: { model: 'chosen-model' } },
    ...['a', 'b'].map(id => ({ id, metadata: { taskId: 'accepted-' + id, redrawOutput: { executionId: 'run', stage: 'video' } } }))], connections: [] };
  let stopped = false, accepted, complete;
  const entered = new Promise(resolve => { accepted = resolve; });
  const gate = new Promise(resolve => { complete = resolve; });
  const collected = [];
  const runtime = { read: async () => doc, exclusive: serialExecutor(), delay: async () => {},
    prepareSegments: async () => ({ nodeIds: ['a', 'b'], executionId: 'run' }),
    submitGeneration: async id => { stopped = true; accepted(); return { nodeId: id, taskId: 'accepted-' + id }; },
    collectGeneration: async receipt => { await gate; collected.push(receipt.nodeId); } };
  const running = executeVideos(runtime, () => stopped);
  await entered;
  assert.deepEqual(collected, []);
  complete();
  await assert.rejects(running, error => error.flowCode === 'flow-stopped');
  assert.deepEqual(collected, ['a']);
  assert.equal(doc.nodes.find(n => n.id === 'a').metadata.taskId, 'accepted-a');
});
