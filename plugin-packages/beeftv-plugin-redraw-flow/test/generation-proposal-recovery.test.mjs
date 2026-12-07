import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generationExecutor } from '../runtime-generation.mjs';

function fixture(kind, scope, failure) {
  const node = { id: 'output', type: kind, metadata: { redrawOutput: { executionId: 'current' } } };
  const doc = { id: 'canvas', revision: 1, nodes: [node,
    { id: 'control', metadata: { redrawWorkflow: { executionId: 'current', steps: [] } } }], connections: [] };
  const files = new Map(), proposals = [], submissions = [];
  const state = { readJSON: async key => structuredClone(files.get(key)),
    atomicJSON: async (key, value) => { files.set(key, structuredClone(value)); } };
  const runtime = { read: async () => structuredClone(doc), client: { call: async (tool, input) => {
    if (tool === 'canvas.generation.propose') {
      const proposal = { proposalId: 'proposal-' + (proposals.length + 1), source: { canvasRevision: doc.revision, modelConfigRevision: 1 } };
      proposals.push(proposal); return proposal;
    }
    assert.equal(tool, 'canvas.generation.submit');
    submissions.push(input);
    if (submissions.length === 1) { doc.revision++; throw failure; }
    node.metadata.taskId = 'accepted-task';
    return { taskIds: ['accepted-task'] };
  } } };
  const executor = generationExecutor(runtime, state, 'receipts');
  return { node, files, proposals, submissions, submit: () => executor.submitGeneration(node.id, kind, { scope }) };
}

for (const [kind, scope] of [['image', undefined], ['text', 'input-basis']]) {
  for (const format of ['typed', 'legacy-mcp']) test(`${kind} refreshes only an explicitly rejected proposal (${format})`, async () => {
    const failure = format === 'typed' ? Object.assign(new Error('changed'), { reason: 'revision_conflict' })
      : new Error(JSON.stringify({ reason: 'revision_conflict', message: 'changed' }));
    const f = fixture(kind, scope, failure);
    await assert.rejects(f.submit(), error => error.flowCode === 'generation-proposal-stale');
    assert.equal([...f.files.values()][0].rejected.reason, 'revision_conflict');
    const receipt = await f.submit();
    assert.equal(receipt.taskId, 'accepted-task');
    assert.equal(f.proposals.length, 2);
    assert.notEqual(f.submissions[0].operationId, f.submissions[1].operationId);
    assert.equal(f.submissions[1].expectedRevision, 2);
    await f.submit();
    assert.equal(f.submissions.length, 2, 'an accepted receipt survives subsequent resume');
  });
  test(`${kind} submits a rebuilt node afresh when its id still has the deleted node's receipt`, async () => {
    const f = fixture(kind, scope, Object.assign(new Error('changed'), { reason: 'revision_conflict' }));
    await assert.rejects(f.submit());
    await f.submit();
    assert.equal(f.submissions.length, 2);
    // The node is deleted and rebuilt under the same id: it carries no task, only the old receipt remains.
    f.node.metadata = { redrawOutput: { executionId: 'current' } };
    const receipt = await f.submit();
    assert.equal(f.submissions.length, 3, 'the rebuilt node is submitted, not handed the deleted node\'s task');
    assert.equal(receipt.taskId, 'accepted-task');
    await f.submit();
    assert.equal(f.submissions.length, 3, 'its own accepted receipt then survives resume');
  });
  test(`${kind} replays an uncertain submission with its original operation and proposal`, async () => {
    const f = fixture(kind, scope, new Error('connection lost after sending'));
    await assert.rejects(f.submit(), /connection lost/);
    assert.equal([...f.files.values()][0].rejected, undefined);
    await f.submit();
    assert.equal(f.proposals.length, 1);
    assert.deepEqual(f.submissions[1], f.submissions[0]);
  });
}
