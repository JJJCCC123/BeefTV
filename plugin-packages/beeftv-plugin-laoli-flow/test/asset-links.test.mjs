import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncLaoliAssetLinks } from '../asset-links.mjs';

test('asset provenance uses the text plan and retains only its own real references', () => {
  const output = (id, refs = [], executionId = 'run') => ({ id, type: 'image', metadata: {
    taskId: 'task-' + id, storageKey: 'resource:' + id, referenceNodeIds: refs, laoliAsset: { id },
    redrawOutput: { controllerNodeId: 'controller', executionId, stage: 'assetImages' },
  } });
  const doc = { nodes: [{ id: 'controller', metadata: { redrawWorkflow: { executionId: 'run', steps: [
    { stage: 'assets', nodeId: 'plan' }, { stage: 'assetImages', nodeId: 'empty-template' },
  ] } } }, { id: 'plan', type: 'text', metadata: {} }, { id: 'empty-template', type: 'image', metadata: {} },
    output('character', ['face']), output('scene', ['master']), output('prop'), output('old', [], 'previous')],
  connections: [{ id: 'laoli-asset-ref-wrong-prop', fromNodeId: 'character', toNodeId: 'prop' },
    { id: 'manual-face', fromNodeId: 'face', toNodeId: 'character' },
    { id: 'authored-note', fromNodeId: 'note', toNodeId: 'scene' }] };
  const originals = structuredClone(doc.nodes);
  assert.deepEqual(syncLaoliAssetLinks(doc), { changed: true, linked: 3 });
  assert(!doc.nodes.some(n => n.id === 'empty-template'));
  assert.equal(doc.nodes.find(n => n.id === 'controller').metadata.redrawWorkflow.steps.find(s => s.stage === 'assetImages').nodeId, 'character');
  for (const original of originals.filter(n => n.metadata?.laoliAsset)) {
    const current = doc.nodes.find(n => n.id === original.id);
    assert.equal(current.metadata.storageKey, original.metadata.storageKey);
    assert.equal(current.metadata.taskId, original.metadata.taskId);
    assert.deepEqual(current.metadata.referenceNodeIds, original.metadata.referenceNodeIds);
  }
  const incoming = id => doc.connections.filter(edge => edge.toNodeId === id).map(edge => edge.fromNodeId).sort();
  assert.deepEqual(incoming('character'), ['face', 'plan']);
  assert.deepEqual(incoming('scene'), ['master', 'note', 'plan']);
  assert.deepEqual(incoming('prop'), ['plan']);
  assert.deepEqual(incoming('old'), []);
  assert.ok(doc.connections.every(edge => edge.fromNodeId !== 'empty-template'));
  const prior = structuredClone(doc);
  assert.deepEqual(syncLaoliAssetLinks(doc), { changed: false, linked: 3 });
  assert.deepEqual(doc, prior);
});
