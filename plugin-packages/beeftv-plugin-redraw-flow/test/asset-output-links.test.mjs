import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetBranches, workflowBinding } from '../model.mjs';
import { syncAssetOutputLinks } from '../asset-output-links.mjs';
import { assetExecutor } from '../runtime-assets.mjs';
import { serialExecutor } from '../shared.mjs';

function fixture() {
  const doc = { id: 'canvas', revision: 1, nodes: [{ id: 'controller', type: 'text', metadata: {
    redrawWorkflow: { executionId: 'round', steps: [] },
  } }], connections: [] };
  for (const branch of assetBranches) for (const stage of branch.stages) {
    doc.nodes[0].metadata.redrawWorkflow.steps.push({ stage, nodeId: stage });
    doc.nodes.push({ id: stage, type: stage.endsWith('Images') ? 'image' : 'text', position: { x: 0, y: 0 },
      metadata: { model: 'model-' + stage, content: stage, composerContent: stage.endsWith('Images') ? '' : stage + '规则' } });
  }
  return doc;
}

test('all categories automatically link every planned output to their own plan before generation', async () => {
  let doc = fixture();
  const runtime = { exclusive: serialExecutor(), read: async () => structuredClone(doc), commitUnlocked: async (previous, next) => {
    assert.equal(previous.revision, doc.revision);
    await new Promise(resolve => setImmediate(resolve));
    doc = { ...structuredClone(next), revision: doc.revision + 1 };
  },
    assetRules: { parseAssets: kind => Array.from({ length: { character: 2, scene: 1, prop: 4 }[kind] }, (_, index) => ({ name: kind + index })),
      planRules: node => node.metadata.composerContent, parseAuthoredPlan: () => null,
      composeAssets: (_, assets) => assets.map(item => ({ ...item, prompt: item.name + '专属全文' })) } };
  await Promise.all(assetBranches.map(branch => assetExecutor(runtime, branch.stages[1], doc, workflowBinding(doc))));
  assert.equal(doc.nodes.filter(node => node.metadata?.redrawAssetItem).length, 7);
  const outputs = doc.nodes.filter(node => node.metadata?.redrawAssetItem);
  for (const [i, node] of outputs.entries()) for (const other of outputs.slice(i + 1)) {
    const overlap = node.position.x < other.position.x + 720 && node.position.x + 720 > other.position.x
      && node.position.y < other.position.y + 640 && node.position.y + 640 > other.position.y;
    assert.equal(overlap, false, 'parallel categories must not overlap');
  }
  for (const node of doc.nodes.filter(node => node.metadata?.redrawAssetItem)) {
    const branch = assetBranches.find(item => item.stages[2] === node.metadata.redrawAssetItem.stage);
    const incoming = doc.connections.filter(edge => edge.toNodeId === node.id);
    assert.deepEqual(incoming.map(edge => edge.fromNodeId), [branch.stages[1]]);
    assert.equal(node.metadata.model, 'model-' + branch.stages[2]);
    assert.equal(node.metadata.composerContent, node.metadata.redrawAssetItem.name + '专属全文');
  }
  const previous = structuredClone(doc);
  assert.deepEqual(syncAssetOutputLinks(doc), { changed: false, linked: 7 });
  assert.deepEqual(doc, previous);
  for (const branch of assetBranches) await assetExecutor(runtime, branch.stages[1], doc, workflowBinding(doc));
  assert.deepEqual(doc, previous);
});

test('existing plans repair category links using identity, preserving task results and face references', () => {
  const doc = fixture(), plan = doc.nodes.find(node => node.id === 'propPlan');
  plan.metadata.redrawAssetHandoff = { executionId: 'round', nodeIds: ['prop', 'old', 'foreign', 'wrong-kind'] };
  for (const [id, changes] of [['prop', {}], ['old', { executionId: 'old-round' }],
    ['foreign', { controllerNodeId: 'other' }], ['wrong-kind', { stage: 'characterImages' }]]) {
    doc.nodes.push({ id, type: 'image', metadata: { taskId: 'task-' + id, storageKey: 'resource:' + id,
      redrawAssetItem: { controllerNodeId: 'controller', executionId: 'round', stage: 'propImages', ...changes } } });
  }
  const saved = structuredClone(doc.nodes);
  doc.connections.push({ id: 'face', fromNodeId: 'reference', toNodeId: 'prop' },
    { id: 'redraw-asset-output-prop', fromNodeId: 'characterPlan', toNodeId: 'prop' });
  assert.deepEqual(syncAssetOutputLinks(doc), { changed: true, linked: 1 });
  assert.deepEqual(doc.nodes, saved);
  assert.deepEqual(doc.connections.map(edge => [edge.fromNodeId, edge.toNodeId]), [['reference', 'prop'], ['propPlan', 'prop']]);
  doc.connections.push({ id: 'duplicate', fromNodeId: 'propPlan', toNodeId: 'prop' });
  assert.equal(syncAssetOutputLinks(doc).changed, true);
  assert.equal(doc.connections.filter(edge => edge.fromNodeId === 'propPlan').length, 1);
  assert.equal(syncAssetOutputLinks(doc).changed, false);
});

test('a new round unlinks the earlier round\'s images from the plans and keeps the images and other links', () => {
  const doc = fixture(), plan = doc.nodes.find(node => node.id === 'propPlan');
  plan.metadata.redrawAssetHandoff = { executionId: 'round', nodeIds: ['prop'] };
  for (const [id, executionId] of [['prop', 'round'], ['earlier', 'old-round']]) {
    doc.nodes.push({ id, type: 'image', metadata: { taskId: 'task-' + id, storageKey: 'resource:' + id,
      redrawAssetItem: { controllerNodeId: 'controller', executionId, stage: 'propImages' } } });
  }
  doc.connections.push({ id: 'redraw-asset-output-earlier', fromNodeId: 'propPlan', toNodeId: 'earlier' },
    { id: 'hand-drawn', fromNodeId: 'propPlan', toNodeId: 'earlier' });
  const nodes = structuredClone(doc.nodes);
  assert.deepEqual(syncAssetOutputLinks(doc), { changed: true, linked: 1 });
  assert.deepEqual(doc.nodes, nodes);
  assert.deepEqual(doc.connections.map(edge => edge.id).sort(), ['hand-drawn', 'redraw-asset-output-prop']);
  assert.equal(syncAssetOutputLinks(doc).changed, false);
});

test('a person the extraction describes but no script segment shows gets no character image', async () => {
  let doc = fixture();
  doc.nodes[0].metadata.redrawWorkflow.steps.push({ stage: 'script', nodeId: 'script' });
  doc.nodes.push({ id: 'script', type: 'text', metadata: { content: '## 第01段｜街头｜4秒\n**时间地点：** 白天，街头\n**出场：** 儿子圆圆、孙悟空形象\n**关键帧：** 街头。\n' } });
  const runtime = { exclusive: serialExecutor(), read: async () => structuredClone(doc),
    commitUnlocked: async (_, next) => { doc = { ...structuredClone(next), revision: doc.revision + 1 }; },
    assetRules: { parseAssets: () => [{ name: '圆圆', aliases: ['儿子圆圆'] }, { name: '孙悟空', aliases: [] }, { name: '圆圆的父亲', aliases: ['爸'] }, { name: '送桃的路人', aliases: [] }],
      planRules: node => node.metadata.composerContent, parseAuthoredPlan: () => null,
      composeAssets: (_, assets) => assets.map(item => ({ ...item, prompt: item.name })) } };
  const result = await assetExecutor(runtime, 'characterPlan', doc, workflowBinding(doc));
  assert.equal(result.count, 2);
  assert.deepEqual(doc.nodes.filter(node => node.metadata?.redrawAssetItem).map(node => node.metadata.redrawAssetItem.name), ['圆圆', '孙悟空']);
});
