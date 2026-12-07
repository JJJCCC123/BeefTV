import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetBranches, labels, workflowBinding } from '../model.mjs';
import { scheduleWorkflow } from '../schedule.mjs';
import { assetExecutor, syncImageTemplate } from '../runtime-assets.mjs';
import { serialExecutor, startPacer } from '../shared.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function fixture() {
  const stages = Object.keys(labels).filter(stage => stage !== 'delivery');
  const nodes = stages.map(stage => ({ id: stage, title: stage,
    type: stage.endsWith('Images') ? 'image' : stage === 'video' ? 'video' : 'text', position: { x: 0, y: 0 },
    metadata: { model: stage + '-model', content: stage, composerContent: stage + '-rules' },
  }));
  nodes[0].metadata.redrawWorkflow = { executionId: 'round', steps: stages.slice(1).map(stage => ({ stage, nodeId: stage })) };
  const pairs = [['recognition', 'rewrite'], ['rewrite', 'script'],
    ...assetBranches.flatMap(branch => [['script', branch.stages[0]], [branch.stages[0], branch.stages[1]],
      [branch.stages[1], branch.stages[2]], [branch.stages[2], 'keyframes']]), ['script', 'keyframePrompts'], ['keyframePrompts', 'keyframes'],
    ['script', 'keyframes'], ['keyframes', 'video'], ['keyframePrompts', 'director'], ['director', 'video']];
  return { id: 'canvas', revision: 1, nodes, connections: pairs.map(([fromNodeId, toNodeId], index) => ({ id: 'e' + index, fromNodeId, toNodeId })) };
}

test('three asset branches start after the script and each category advances independently', { timeout: 3000 }, async () => {
  const doc = fixture(), started = [], completed = new Set();
  const entered = Object.fromEntries(['characters', 'scenes', 'props'].map(stage => [stage, deferred()]));
  const releaseCharacter = deferred(), otherImages = deferred();
  const running = scheduleWorkflow(async () => structuredClone(doc), {}, async stage => {
    started.push(stage);
    const branch = assetBranches.find(item => item.stages.includes(stage));
    if (branch) for (const dependency of ['script', ...branch.stages.slice(0, branch.stages.indexOf(stage))]) assert(completed.has(dependency));
    entered[stage]?.resolve();
    if (stage === 'characters') await releaseCharacter.promise;
    completed.add(stage);
    if (completed.has('sceneImages') && completed.has('propImages')) otherImages.resolve();
  }, () => false);
  try {
    await Promise.all(Object.values(entered).map(item => item.promise));
    await otherImages.promise;
    assert(!started.includes('characterPlan'));
    assert(completed.has('sceneImages') && completed.has('propImages'));
  } finally { releaseCharacter.resolve(); }
  await running;
  // Keyframes start only after every image line; the director follows the keyframes and the video the director.
  assert.deepEqual(started.slice(-3), ['keyframes', 'director', 'video']);
  assert(started.indexOf('keyframePrompts') < started.indexOf('characterImages'), 'the keyframe prompts are written with the asset prompts');
  assert(!started.includes('delivery'));
  for (const branch of assetBranches) assert.deepEqual(started.filter(stage => branch.stages.includes(stage)), branch.stages);
});

test('explicit cross-category connections still order dependent stages', async () => {
  const doc = fixture(), completed = new Set();
  doc.connections.push({ id: 'custom-dependency', fromNodeId: 'propImages', toNodeId: 'characterPlan' });
  await scheduleWorkflow(async () => doc, { kind: 'assets' }, async stage => {
    if (stage === 'characterPlan') assert(completed.has('propImages'));
    completed.add(stage);
  }, () => false);
  assert.equal(completed.size, 9);
});

test('failure drains all accepted categories and blocks their next steps', { timeout: 3000 }, async () => {
  const doc = fixture(), started = [], completed = [];
  const entered = Object.fromEntries(['characters', 'scenes', 'props'].map(stage => [stage, deferred()]));
  const release = deferred(), failed = deferred();
  const running = scheduleWorkflow(async () => doc, { kind: 'assets' }, async stage => {
    started.push(stage); entered[stage]?.resolve();
    if (stage === 'characters') {
      await Promise.all(Object.values(entered).map(item => item.promise));
      failed.resolve(); throw new Error('人物需要修正');
    }
    await release.promise; completed.push(stage);
  }, () => false);
  const rejected = assert.rejects(running, /人物需要修正/);
  await failed.promise;
  release.resolve();
  await rejected;
  assert.deepEqual(new Set(started), new Set(['characters', 'scenes', 'props']));
  assert.deepEqual(new Set(completed), new Set(['scenes', 'props']));
});

test('stop drains accepted branches without starting downstream work', { timeout: 3000 }, async () => {
  const doc = fixture(), started = [], release = deferred(), entered = deferred();
  let stopped = false;
  const running = scheduleWorkflow(async () => doc, { kind: 'assets' }, async stage => {
    started.push(stage);
    if (started.length === 3) entered.resolve();
    await release.promise;
  }, () => stopped);
  await entered.promise; stopped = true; release.resolve();
  await running;
  assert.deepEqual(new Set(started), new Set(['characters', 'scenes', 'props']));
});

function assetRuntime() {
  let doc = fixture();
  const runtime = { exclusive: serialExecutor(), read: async () => structuredClone(doc),
    commitUnlocked: async (previous, next) => {
      assert.equal(previous.revision, doc.revision, 'must read and commit in the same short transaction');
      await new Promise(resolve => setImmediate(resolve));
      doc = { ...structuredClone(next), revision: doc.revision + 1 };
    },
    assetRules: { parseAssets: kind => [{ name: kind }], planRules: node => node.metadata.composerContent,
      parseAuthoredPlan: () => null, composeAssets: (_, assets) => assets.map(item => ({ ...item, prompt: item.name + '-prompt' })) },
  };
  return { runtime, current: () => doc };
}

test('new images go out as a spaced stream without a cap, and a node with a task is collected without waiting', { timeout: 3000 }, async () => {
  const { runtime, current } = assetRuntime();
  runtime.paceImage = startPacer(20, ms => new Promise(resolve => setTimeout(resolve, ms)));
  runtime.assetRules.parseAssets = kind => [1, 2, 3].map(index => ({ name: kind + index }));
  let inFlight = 0, most = 0;
  const sent = [], finished = [];
  runtime.submitGeneration = id => runtime.exclusive(async () => {
    const doc = await runtime.read(), node = doc.nodes.find(item => item.id === id);
    if (node.metadata.taskId) return { nodeId: id };
    node.metadata.taskId = 'task-' + id;
    await runtime.commitUnlocked(doc, doc);
    sent.push(Date.now()); inFlight++; most = Math.max(most, inFlight);
    return { nodeId: id, fresh: true };
  });
  runtime.collectGeneration = async receipt => {
    if (receipt.fresh) { await new Promise(resolve => setTimeout(resolve, 120)); inFlight--; }
    finished.push(receipt.nodeId);
  };
  const run = () => { const doc = current(); return Promise.all(assetBranches.map(branch => assetExecutor(runtime, branch.stages[2], doc, workflowBinding(doc)))); };
  await run();
  assert.equal(sent.length, 9);
  assert.equal(new Set(finished).size, 9);
  for (let i = 1; i < sent.length; i++) assert(sent[i] - sent[i - 1] >= 15, 'each new image waits its turn');
  assert(most > 3, 'earlier images keep running while new ones go out');
  const before = Date.now();
  await run();
  assert.equal(sent.length, 9, 'nothing is sent again');
  assert(Date.now() - before < 100, 'existing tasks are collected without waiting');
});

// The main channel loses every image; the fallback channel returns it unless told to fail too.
function lossyChannel(runtime, { fallbackFails = false } = {}) {
  const sent = [];
  runtime.submitGeneration = (id, kind, { confirmedTaskId } = {}) => runtime.exclusive(async () => {
    const doc = await runtime.read(), node = doc.nodes.find(item => item.id === id);
    if (node.metadata.taskId && !confirmedTaskId) return { nodeId: id, taskId: node.metadata.taskId };
    node.metadata.taskId = 'task-' + sent.length;
    sent.push({ model: node.metadata.model, replaces: confirmedTaskId });
    await runtime.commitUnlocked(doc, doc);
    return { nodeId: id, taskId: node.metadata.taskId, model: node.metadata.model };
  });
  runtime.collectGeneration = async receipt => {
    if (receipt.model === 'fallback::image' && !fallbackFails) return receipt;
    throw Object.assign(new Error('lost'), { flowCode: 'generation-failed', retryable: false });
  };
  return sent;
}

async function withFallbackSetting(runtime, model) {
  const doc = await runtime.read();
  doc.nodes[0].metadata.pluginData = { redrawMode: { imageFallbackModel: model } };
  await runtime.commitUnlocked(doc, doc);
}

test('an image the main channel loses is made once more on the fallback model, on the same node', async () => {
  const { runtime, current } = assetRuntime();
  await withFallbackSetting(runtime, 'fallback::image');
  const sent = lossyChannel(runtime);
  await assetExecutor(runtime, 'propImages', current(), workflowBinding(current()));
  assert.deepEqual(sent, [{ model: 'propImages-model', replaces: undefined }, { model: 'fallback::image', replaces: 'task-0' }]);
  const image = current().nodes.find(node => node.metadata?.redrawAssetItem);
  assert.equal(image.metadata.model, 'fallback::image');
  assert.deepEqual(image.metadata.imageFallback, { taskId: 'task-0', model: 'propImages-model' });
});

test('the fallback is tried only once, and without a fallback model the failure stands', async () => {
  const twice = assetRuntime();
  await withFallbackSetting(twice.runtime, 'fallback::image');
  const sentTwice = lossyChannel(twice.runtime, { fallbackFails: true });
  await assert.rejects(assetExecutor(twice.runtime, 'propImages', twice.current(), workflowBinding(twice.current())), /lost/);
  assert.equal(sentTwice.length, 2);
  await assert.rejects(assetExecutor(twice.runtime, 'propImages', twice.current(), workflowBinding(twice.current())), /lost/);
  assert.equal(sentTwice.length, 2, 'a rerun does not switch again');
  const none = assetRuntime();
  const sentNone = lossyChannel(none.runtime);
  await assert.rejects(assetExecutor(none.runtime, 'propImages', none.current(), workflowBinding(none.current())), /lost/);
  assert.equal(sentNone.length, 1);
});

test('creature type survives planning and image sync without requiring an unrelated human face', async () => {
  const { runtime, current } = assetRuntime();
  runtime.assetRules.parseAssets = () => [{ name: '红龙', subjectType: 'creature' }];
  const doc = await runtime.read();
  doc.nodes.push({ id: 'face', title: '其他人物', type: 'image', metadata: { storageKey: 'resource:face' } });
  doc.connections.push({ id: 'human-ref', fromNodeId: 'face', toNodeId: 'characterPlan' });
  await runtime.commitUnlocked(doc, doc);
  const submissions = [];
  runtime.submitGeneration = async id => { submissions.push(id); return { nodeId: id }; };
  runtime.collectGeneration = async receipt => receipt;
  runtime.delay = async () => assert.fail('creature must not retry a human face lookup');
  const result = await assetExecutor(runtime, 'characterImages', current(), workflowBinding(current()));
  assert.equal(result.count, 1);
  assert.equal(submissions.length, 1);
  const image = current().nodes.find(node => node.id === submissions[0]);
  assert.equal(image.metadata.redrawAssetItem.subjectType, 'creature');
  assert.deepEqual(image.metadata.referenceNodeIds, []);
  assert(!current().connections.some(edge => edge.fromNodeId === 'face' && edge.toNodeId === image.id));

  const human = assetRuntime();
  human.runtime.assetRules.parseAssets = () => [{ name: '未知人物' }];
  const humanDoc = await human.runtime.read();
  humanDoc.nodes.push({ id: 'face', title: '其他人物', type: 'image', metadata: { storageKey: 'resource:face' } });
  humanDoc.connections.push({ id: 'human-ref', fromNodeId: 'face', toNodeId: 'characterPlan' });
  await human.runtime.commitUnlocked(humanDoc, humanDoc);
  await assert.rejects(assetExecutor(human.runtime, 'characterPlan', human.current(), workflowBinding(human.current())), /尚未对应固定人物/);
});

test('a new round plans fresh images and keeps the earlier round\'s results on the canvas below them', async () => {
  const { runtime, current } = assetRuntime();
  const plan = () => assetExecutor(runtime, 'characterPlan', current(), workflowBinding(current()));
  await plan();
  const [first] = current().nodes.find(n => n.id === 'characterPlan').metadata.redrawAssetHandoff.nodeIds;
  const generated = async (change) => {
    const doc = await runtime.read();
    change(doc);
    await runtime.commitUnlocked(doc, doc);
  };
  await generated(doc => Object.assign(doc.nodes.find(n => n.id === first).metadata, { taskId: 'task-1', storageKey: 'resource:old-face' }));
  // Within one round, changed rules never throw away what was already generated.
  await generated(doc => { doc.nodes.find(n => n.id === 'characterPlan').metadata.composerContent = 'new-rules'; });
  await assert.rejects(plan(), /资产规则已变化，已有生成结果保留/);
  // A new recognition starts a new round: its images are planned afresh, the old result stays below them.
  await generated(doc => { doc.nodes.find(n => n.id === 'recognition').metadata.redrawWorkflow.executionId = 'round-2'; });
  await plan();
  const handoff = current().nodes.find(n => n.id === 'characterPlan').metadata.redrawAssetHandoff;
  assert.equal(handoff.executionId, 'round-2');
  assert(!handoff.nodeIds.includes(first));
  const fresh = current().nodes.find(n => n.id === handoff.nodeIds[0]), old = current().nodes.find(n => n.id === first);
  assert.equal(old.metadata.storageKey, 'resource:old-face');
  assert.equal(old.position.x, fresh.position.x);
  assert(old.position.y > fresh.position.y, 'the earlier result sits below the new slot instead of on top of it');
});

test('concurrent image branches preserve every category, live template settings and accepted task snapshots', { timeout: 3000 }, async () => {
  const { runtime, current } = assetRuntime(), submitted = [], collected = [];
  const allSubmitted = deferred(), release = deferred();
  runtime.delay = async () => assert.fail('submission pacing belongs to the shared backend queue');
  runtime.submitGeneration = id => runtime.exclusive(async () => {
    const doc = await runtime.read(), node = doc.nodes.find(item => item.id === id);
    const planStage = assetBranches.find(branch => branch.stages[2] === node.metadata.redrawAssetItem.stage).stages[1];
    assert(doc.connections.some(edge => edge.fromNodeId === planStage && edge.toNodeId === id));
    node.metadata.taskId = 'task-' + id;
    await runtime.commitUnlocked(doc, doc);
    submitted.push(id);
    if (submitted.length === 3) allSubmitted.resolve();
    return { nodeId: id, taskId: node.metadata.taskId };
  });
  runtime.collectGeneration = async receipt => {
    await release.promise; collected.push(receipt.nodeId);
  };
  const stale = await runtime.read();
  const running = Promise.all(assetBranches.map(branch => assetExecutor(runtime, branch.stages[2], stale, workflowBinding(stale))));
  try {
    await allSubmitted.promise;
    assert.equal(collected.length, 0, 'other categories submit while image generation is still pending');
    const images = current().nodes.filter(node => node.metadata?.redrawAssetItem);
    assert.equal(images.length, 3);
    for (const node of images) {
      assert.equal(node.metadata.model, node.metadata.redrawAssetItem.stage + '-model');
      assert.equal(node.metadata.composerContent, node.metadata.redrawAssetItem.stage + '-rules\n\n' + node.metadata.redrawAssetItem.name + '-prompt');
    }
    const configs = images.map(node => structuredClone(node.metadata));
    await runtime.exclusive(async () => {
      const doc = await runtime.read();
      for (const branch of assetBranches) doc.nodes.find(node => node.id === branch.stages[2]).metadata.model = 'new-model';
      await runtime.commitUnlocked(doc, doc);
    });
    await Promise.all(images.map(node => syncImageTemplate(runtime, node.id, node.metadata.redrawAssetItem.stage)));
    assert.deepEqual(current().nodes.filter(node => node.metadata?.redrawAssetItem).map(node => node.metadata), configs);
  } finally { release.resolve(); }
  await running;
  assert.equal(collected.length, 3);
});

test('asset planning re-reads edits queued before its lock and cannot write into a changed source', async () => {
  const { runtime, current } = assetRuntime(), stale = await runtime.read();
  const edit = runtime.exclusive(async () => {
    const doc = await runtime.read();
    doc.nodes.find(node => node.id === 'characterPlan').metadata.composerContent = 'new plan rules';
    await runtime.commitUnlocked(doc, doc);
  });
  const plan = assetExecutor(runtime, 'characterPlan', stale, workflowBinding(stale));
  await edit; await plan;
  assert.equal(current().nodes.find(node => node.id === 'characterPlan').metadata.composerContent, 'new plan rules');
  const saved = await runtime.read();
  await runtime.exclusive(async () => {
    const next = await runtime.read(); next.nodes[0].metadata.redrawWorkflow.executionId = 'next-round';
    await runtime.commitUnlocked(next, next);
  });
  const revision = current().revision;
  await assert.rejects(assetExecutor(runtime, 'scenePlan', saved, workflowBinding(saved)), /原片已变化/);
  assert.equal(current().revision, revision);
});
