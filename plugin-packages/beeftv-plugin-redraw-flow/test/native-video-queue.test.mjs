import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeVideos } from '../runtime-videos.mjs';
import { generationExecutor } from '../runtime-generation.mjs';
import { serialExecutor, hash } from '../shared.mjs';
import { syncVoiceReferences } from '../references.mjs';
import { readVideoParameters } from '../video-parameters.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

for (const rejected of [false, true]) test(`native videos follow each live template and preserve receipts (rejected retry: ${rejected})`, { timeout: 3000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-native-queue-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const skill = join(root, 'skill'); await mkdir(join(skill, 'scripts'), { recursive: true });
  await writeFile(join(skill, 'scripts/canvas-state.mjs'), `
    import {readFile} from 'node:fs/promises';
    export const readJSON=async path=>JSON.parse(await readFile(path,'utf8'));
  `);
  const source = '【视频01】\n【镜头1】\n人物演唱：“保留原词。”', prompt = '自己的资产 @[node:face]\n' + source;
  let doc = { id: 'native-canvas', revision: 1, connections: [{ fromNodeId: 'original', toNodeId: 'control' }], nodes: [
    { id: 'original', type: 'video', metadata: { storageKey: 'resource:original' } },
    { id: 'control', metadata: { redrawWorkflow: { executionId: 'run', steps: ['matching','storyboard','video'].map(stage => ({ stage, nodeId: stage })) } } },
    { id: 'matching', metadata: { content: 'matching' } },
    { id: 'storyboard', metadata: { content: source } },
    { id: 'video', type: 'video', metadata: { model: 'local-h3-ref2va::h3Ref2va', composerContent: '当前画布完整规则', size: '9:16', vquality: '720p',
      providerOptions: { 'local-h3-ref2va': { secondPass: rejected, seed: 123 } } } },
    { id: 'face', type: 'image', metadata: { storageKey: 'resource:face' } },
    ...['done','b','c'].map(id => ({ id, title: id, type: 'video', metadata: { model: 'old-preset', prompt, composerContent: prompt,
      ...(id === 'done' ? { storageKey: 'resource:already-done' } : {}), seconds: '5', autoBatchDraft: { prompt },
      ...(id === 'b' && rejected ? { taskId: 'explicitly-rejected', taskOutcome: { phase: 'failed', regenerate: 'allowed' } } : {}),
      redrawOutput: { executionId: 'run', stage: 'video', controllerNodeId: 'control' }, referenceNodeIds: ['face'], videoReferenceOrder: ['face'],
      videoSegmentPlan: { durationSeconds: 4.6, outputSeconds: 5, sourceV8NodeId: 'storyboard', storyboardSourceHash: hash(source),
        sourceShots: [{ id: '1:1', text: source }], internalShotIds: ['1:1'], videoMotionPrompt: source },
    } })),
  ] };
  await writeFile(join(root, 'video-drafts-' + hash('run') + '.json'), JSON.stringify({
    nodeIds: ['done','b','c'], matching: 'matching', storyboard: source,
  }));
  const gates = { b: deferred(), c: deferred() }, admitted = deferred(), cBound = deferred(), submitted = [], snapshots = [], completed = [];
  const runtime = { boot: { skills: { 'manju-hit-redraw': skill } }, task: { directory: root },
    bind: async () => {}, read: async () => structuredClone(doc), exclusive: serialExecutor(), delay: async () => {},
    generate: async () => assert.fail('the obsolete sequential generate entry must not run'),
    commitUnlocked: async (before, next) => {
      assert.equal(before.revision, doc.revision); doc = { ...structuredClone(next), revision: doc.revision + 1 };
    },
    client: { call: async (tool, input) => {
      const id = input.nodeIds?.[0];
      if (tool === 'business_call') return { resource: { width: 1920, height: 1080 } };
      if (tool === 'model.catalog') return { models: ['local-h3-ref2va::h3Ref2va','another-user-selected-model'].map(id => ({ id, available: true,
        capabilityConfig: { video: { ratios: ['16:9','9:16'], resolutions: ['720p'], defaultRatio: '9:16', defaultResolution: '720p' } } })) };
      if (tool === 'canvas.generation.propose') return { proposalId: 'proposal-' + id, source: { canvasRevision: doc.revision, modelConfigRevision: 1 } };
      if (tool === 'canvas.generation.submit' || tool === 'canvas.generation.regenerate') {
        if (id === 'b') assert.equal(tool, rejected ? 'canvas.generation.regenerate' : 'canvas.generation.submit');
        assert.equal(input.expectedRevision, doc.revision);
        submitted.push(id); snapshots.push(structuredClone(doc.nodes.find(n => n.id === id)));
        doc.nodes.find(n => n.id === id).metadata.taskId = 'task-' + id;
        if (id === 'b') doc.nodes.find(n => n.id === 'video').metadata.model = 'another-user-selected-model';
        doc.revision++;
        if (submitted.length === 2) admitted.resolve();
        return { taskIds: ['task-' + id] };
      }
      assert.equal(tool, 'task.wait');
      await gates[input.nodeId].promise;
      const node = doc.nodes.find(n => n.id === input.nodeId);
      assert.equal(node.metadata.taskId, input.taskId);
      node.metadata.storageKey = 'resource:' + input.taskId;
      node.metadata.taskOutcome = { phase: 'ready' };
      completed.push(node.id); doc.revision++;
      if (node.id === 'c') cBound.resolve();
      return { completed: true, bound: true };
    } },
  };
  runtime.videoParameters = (doc, template, catalog) => readVideoParameters(runtime, doc, template, catalog);
  runtime.addVoiceReferences = id => runtime.exclusive(() => syncVoiceReferences({ ...runtime, commit: runtime.commitUnlocked }, id));
  const state = { readJSON: async file => {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
  }, atomicJSON: (file, value) => writeFile(file, JSON.stringify(value)) };
  Object.assign(runtime, generationExecutor(runtime, state, root));
  const running = executeVideos(runtime);
  await admitted.promise;
  assert.deepEqual(completed, [], 'both tasks are submitted before either model finishes');
  assert.deepEqual(submitted, ['b','c']);
  // Changing the next route must neither launch that service while resuming nor
  // move accepted native task IDs into the client adapter.
  doc.nodes.find(n => n.id === 'video').metadata.model = 'app-h3::next-client-route';
  assert.deepEqual(snapshots.map(n => n.metadata.model), ['local-h3-ref2va::h3Ref2va','another-user-selected-model']);
  for (const snapshot of snapshots) {
    assert.match(snapshot.metadata.composerContent, /^当前画布完整规则/);
    assert.match(snapshot.metadata.composerContent, /保留原词/);
    assert.deepEqual(snapshot.metadata.referenceNodeIds, ['face']);
    assert.deepEqual(snapshot.metadata.providerOptions, { 'local-h3-ref2va': { secondPass: rejected, seed: 123 } });
    assert.equal(snapshot.metadata.size, '16:9', 'the current original overrides a stale portrait template');
    assert.equal(snapshot.metadata.seconds, '5', 'per-segment planned duration overrides template defaults');
  }
  gates.c.resolve();
  // Wait until c has actually bound before releasing b.
  await cBound.promise;
  gates.b.resolve();
  assert.deepEqual((await running).nodeIds, ['done','b','c']);
  assert.deepEqual(completed, ['c','b']);
  assert.equal(doc.nodes.find(n => n.id === 'b').metadata.storageKey, 'resource:task-b');
  assert.equal(doc.nodes.find(n => n.id === 'c').metadata.storageKey, 'resource:task-c');
  await executeVideos(runtime);
  assert.deepEqual(submitted, ['b','c']);
  assert.equal(doc.nodes.find(n => n.id === 'done').metadata.storageKey, 'resource:already-done');
});
