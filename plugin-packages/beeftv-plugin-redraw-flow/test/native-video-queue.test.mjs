import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeVideos } from '../runtime-videos.mjs';
import { prepareSegmentNodes } from '../runtime-segments.mjs';
import { generationExecutor } from '../runtime-generation.mjs';
import { segmentCanvas, segmentRuntime, finishKeyframes } from './fixtures/segment-canvas.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

for (const rejected of [false, true]) test(`native segment videos run together and keep their receipts (rejected retry: ${rejected})`, { timeout: 3000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-native-queue-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const gates = {}, admitted = deferred(), secondBound = deferred(), submitted = [], snapshots = [], completed = [];
  let ids = [];
  const { runtime, state } = segmentRuntime(segmentCanvas(), { calls: async (tool, input, { doc }) => {
    const id = input.nodeIds?.[0];
    if (tool === 'canvas.generation.propose') return { proposalId: 'proposal-' + id, source: { canvasRevision: doc.revision, modelConfigRevision: 1 } };
    if (tool === 'canvas.generation.submit' || tool === 'canvas.generation.regenerate') {
      if (id === ids[0]) assert.equal(tool, rejected ? 'canvas.generation.regenerate' : 'canvas.generation.submit');
      assert.equal(input.expectedRevision, doc.revision);
      submitted.push(id); snapshots.push(structuredClone(doc.nodes.find(n => n.id === id)));
      doc.nodes.find(n => n.id === id).metadata.taskId = 'task-' + id; doc.revision++;
      if (submitted.length === 2) admitted.resolve();
      return { taskIds: ['task-' + id] };
    }
    assert.equal(tool, 'task.wait');
    await gates[input.nodeId].promise;
    const node = doc.nodes.find(n => n.id === input.nodeId);
    assert.equal(node.metadata.taskId, input.taskId);
    Object.assign(node.metadata, { storageKey: 'resource:' + input.taskId, taskOutcome: { phase: 'ready' } });
    completed.push(node.id); doc.revision++;
    if (node.id === ids[1]) secondBound.resolve();
    return { completed: true, bound: true };
  } });
  await prepareSegmentNodes(runtime, 'keyframes'); finishKeyframes(state);
  ids = (await prepareSegmentNodes(runtime, 'video')).nodeIds;
  for (const id of ids) gates[id] = deferred();
  if (rejected) Object.assign(state.doc.nodes.find(n => n.id === ids[0]).metadata, { taskId: 'explicitly-rejected', taskOutcome: { phase: 'failed', regenerate: 'allowed' } });
  const files = { readJSON: async file => {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
  }, atomicJSON: (file, value) => writeFile(file, JSON.stringify(value)) };
  Object.assign(runtime, generationExecutor(runtime, files, root));
  const running = executeVideos(runtime);
  await admitted.promise;
  assert.deepEqual(completed, [], 'both tasks are submitted before either model finishes');
  assert.deepEqual(submitted, ids);
  // Switching the template to the client route must not move accepted native tasks.
  state.doc.nodes.find(n => n.id === 'video').metadata.model = 'app-h3::next-client-route';
  for (const snapshot of snapshots) {
    assert.equal(snapshot.metadata.model, 'local-h3-ref2va::h3Ref2va');
    assert.match(snapshot.metadata.composerContent, /^subject_definitions:\n[\s\S]*\ndetailed_description:\nActing direction[^\n]*\n当前画布完整规则\n/);
    assert.deepEqual(snapshot.metadata.providerOptions, { 'local-h3-ref2va': { seed: 123 } });
    assert.equal(snapshot.metadata.size, '16:9', 'the current original decides the format');
    assert.equal(snapshot.metadata.seconds, '7', 'each segment keeps its planned duration plus the one-second hold');
  }
  gates[ids[1]].resolve();
  await secondBound.promise;
  gates[ids[0]].resolve();
  assert.deepEqual((await running).nodeIds, ids);
  assert.deepEqual(completed, [ids[1], ids[0]]);
  for (const id of ids) assert.equal(state.doc.nodes.find(n => n.id === id).metadata.storageKey, 'resource:task-' + id);
  state.doc.nodes.find(n => n.id === 'video').metadata.model = 'local-h3-ref2va::h3Ref2va';
  await executeVideos(runtime);
  assert.deepEqual(submitted, ids, 'finished segments are never submitted again');
});
