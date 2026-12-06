import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetBranches, labels, workflowBinding } from '../model.mjs';
import { scheduleWorkflow } from '../schedule.mjs';
import { assetExecutor, syncImageTemplate } from '../runtime-assets.mjs';
import { serialExecutor } from '../shared.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function fixture() {
  const stages = Object.keys(labels).filter(stage => !['action', 'delivery'].includes(stage));
  const nodes = stages.map(stage => ({ id: stage, title: stage,
    type: stage.endsWith('Images') ? 'image' : stage === 'video' ? 'video' : 'text', position: { x: 0, y: 0 },
    metadata: { model: stage + '-model', content: stage, composerContent: stage + '-rules' },
  }));
  nodes[0].metadata.redrawWorkflow = { executionId: 'round', steps: stages.slice(1).map(stage => ({ stage, nodeId: stage })) };
  const pairs = [['recognition', 'restoration'], ['restoration', 'script'], ['script', 'storyboard'],
    ['storyboard', 'matching'], ['matching', 'video'],
    ...assetBranches.flatMap(branch => [['restoration', branch.stages[0]], [branch.stages[0], branch.stages[1]],
      [branch.stages[1], branch.stages[2]], [branch.stages[2], 'matching']])];
  return { id: 'canvas', revision: 1, nodes, connections: pairs.map(([fromNodeId, toNodeId], index) => ({ id: 'e' + index, fromNodeId, toNodeId })) };
}

test('three asset branches and script overlap, each category advances independently, and matching joins all results', { timeout: 3000 }, async () => {
  const doc = fixture(), started = [], completed = new Set();
  const entered = Object.fromEntries(['characters', 'scenes', 'props', 'script'].map(stage => [stage, deferred()]));
  const releaseCharacter = deferred(), otherImages = deferred();
  const running = scheduleWorkflow(async () => structuredClone(doc), {}, async stage => {
    started.push(stage);
    const branch = assetBranches.find(item => item.stages.includes(stage));
    if (branch) for (const dependency of branch.stages.slice(0, branch.stages.indexOf(stage))) assert(completed.has(dependency));
    entered[stage]?.resolve();
    if (stage === 'characters') await releaseCharacter.promise;
    if (stage === 'matching') for (const prerequisite of ['storyboard', ...assetBranches.map(item => item.stages[2])]) assert(completed.has(prerequisite));
    completed.add(stage);
    if (completed.has('sceneImages') && completed.has('propImages')) otherImages.resolve();
  }, () => false);
  try {
    await Promise.all(Object.values(entered).map(item => item.promise));
    await otherImages.promise;
    assert(!started.includes('characterPlan'));
    assert(!started.includes('matching'));
    assert(completed.has('sceneImages') && completed.has('propImages'));
  } finally { releaseCharacter.resolve(); }
  await running;
  assert.equal(started.at(-1), 'delivery');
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

test('failure drains all accepted categories and blocks their next steps and matching', { timeout: 3000 }, async () => {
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
