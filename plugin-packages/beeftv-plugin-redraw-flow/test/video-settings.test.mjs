import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '../runtime.mjs';
import { executeWorkflow } from '../runner-core.mjs';

test('each canvas owns its route; public options and edits preserve accepted tasks, prompts, and references', async t => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-routes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const skill = join(root, 'skill'), analysis = join(root, 'analysis');
  await mkdir(join(skill, 'scripts'), { recursive: true }); await mkdir(join(analysis, 'references'), { recursive: true });
  await writeFile(join(skill, 'scripts/canvas-state.mjs'), 'export const connection=()=>{throw Error("unexpected connection")};');
  await writeFile(join(skill, 'scripts/canvas-step.mjs'), 'export const execute=()=>{throw Error("unexpected generation")};');
  await writeFile(join(analysis, 'references/runtime.json'), JSON.stringify({ dataDir: root }));
  const video = { operations: ['reference_to_video'], ratios: ['16:9', '9:16'], defaultRatio: '16:9', resolutions: ['720p'], defaultResolution: '720p' };
  const catalog = { channels: [
    { id: 'connection-a', name: 'API A', apiKey: 'must-not-leak', models: [{ modelKey: 'any-model', displayName: '任意模型', protocol: 'hi-run-h3', capability: 'video', available: true, capabilityConfig: { video } }] },
    { id: 'connection-b', name: '本地 B', models: [{ modelKey: 'arbitrary-local-name', protocol: 'local-h3-ref2va', capability: 'video', available: true, capabilityConfig: { video } }] },
    { id: 'hidden', models: [{ modelKey: 'disabled', capability: 'video', available: false, capabilityConfig: { video } }] },
  ] };
  const docs = Object.fromEntries(['a', 'b', 'c'].map(id => [id, { id, revision: 1, nodes: [
    { id: 'controller', metadata: { redrawWorkflow: { executionId: 'current', steps: [{ stage: 'video', nodeId: 'template' }] } } },
    { id: 'template', type: 'video', metadata: { model: 'connection-a::any-model', size: '9:16', vquality: '720p', composerContent: '原完整规则', referenceNodeIds: ['voice'] } },
    { id: 'accepted-api', type: 'video', metadata: { model: 'connection-a::any-model', taskId: 'original-api', taskOutcome: { phase: 'processing' }, composerContent: '本段原文' } },
    { id: 'accepted-client', type: 'video', metadata: { model: 'app-h3::official', appH3Receipt: { queueId: 'original-queue' } } },
  ], connections: [{ fromNodeId: 'voice', toNodeId: 'template' }] }]));
  const runtimes = {};
  let cliReads = 0, writes = 0;
  for (const id of Object.keys(docs)) {
    const runtime = await createRuntime({ dataDir: root, request: { canvasId: id }, skills: { 'manju-hit-redraw': skill, 'ability-shot-analysis': analysis } }, {
      call: async (tool, input) => {
        if (tool === 'model.catalog') { assert.deepEqual(input, { capability: 'video' }); return structuredClone(catalog); }
        if (tool === 'canvas.get') return { canvas: structuredClone(docs[input.canvasId]) };
        assert.equal(tool, 'canvas.document.commit'); assert.equal(input.canvasId, id);
        assert.equal(input.expectedRevision, docs[id].revision);
        docs[id] = { ...structuredClone(input.document), revision: docs[id].revision + 1 }; writes++;
      },
    });
    runtime.h3Options = async () => { cliReads++; return { workflows: [{ name: 'official', configurableItems: {
      prompt: { required: true }, duration: { min: 3, max: 15 }, resolution: { choices: ['720P'] }, aspect_ratio: { choices: ['16:9', '9:16'] },
    } }] }; };
    runtimes[id] = runtime;
  }
  const options = await executeWorkflow({ action: 'video-options' }, runtimes.a);
  assert.deepEqual(options.models.map(m => [m.key, m.mode]), [['connection-a::any-model', 'api'], ['connection-b::arbitrary-local-name', 'local']]);
  assert(!JSON.stringify(options).includes('must-not-leak')); assert.equal(writes, 0); assert.equal(cliReads, 0);
  const original = structuredClone(docs);
  await runtimes.b.configure(await runtimes.b.read(), 'video', { model: 'connection-b::arbitrary-local-name' });
  await runtimes.c.configure(await runtimes.c.read(), 'video', { workflow: 'official' });
  assert.equal(docs.a.nodes[1].metadata.model, 'connection-a::any-model');
  assert.equal(docs.b.nodes[1].metadata.model, 'connection-b::arbitrary-local-name');
  assert.equal(docs.c.nodes[1].metadata.model, 'app-h3::official');
  assert.deepEqual(docs.a, original.a);
  for (const id of ['b', 'c']) {
    assert.deepEqual(docs[id].nodes.slice(2), original[id].nodes.slice(2));
    assert.deepEqual(docs[id].connections, original[id].connections);
    assert.equal(docs[id].nodes[1].metadata.composerContent, '原完整规则');
    assert.deepEqual(docs[id].nodes[1].metadata.referenceNodeIds, ['voice']);
  }
  const before = structuredClone(docs.b);
  await assert.rejects(runtimes.b.configure(await runtimes.b.read(), 'video', { model: 'hidden::disabled' }), /不可用/);
  assert.deepEqual(docs.b, before); assert.equal(cliReads, 1);
  const output = { controllerNodeId: 'controller', executionId: 'current', stage: 'video' };
  docs.a.nodes.push(
    { id: 'fresh', type: 'video', metadata: { model: 'connection-a::any-model', redrawOutput: output, composerContent: '本段固定正文' } },
    { id: 'rejected', type: 'video', metadata: { model: 'connection-a::any-model', redrawOutput: output, taskId: 'rejected-original', taskOutcome: { phase: 'failed', regenerate: 'allowed' } } },
    { id: 'pending', type: 'video', metadata: { model: 'connection-a::any-model', redrawOutput: output, taskId: 'accepted-original', taskOutcome: { phase: 'retrievable', regenerate: 'blocked' } } },
    { id: 'unknown-receipt', type: 'video', metadata: { model: 'connection-a::any-model', redrawOutput: output, taskOutcome: { phase: 'retrievable', regenerate: 'blocked' } } },
    { id: 'previous-source', type: 'video', metadata: { model: 'connection-a::any-model', redrawOutput: { ...output, executionId: 'previous' } } },
  );
  await runtimes.a.configure(await runtimes.a.read(), 'video', { model: 'connection-b::arbitrary-local-name' });
  const byId = id => docs.a.nodes.find(n => n.id === id).metadata;
  assert.equal(byId('fresh').model, 'connection-b::arbitrary-local-name');
  assert.equal(byId('fresh').composerContent, '本段固定正文');
  assert.equal(byId('rejected').model, 'connection-b::arbitrary-local-name');
  assert.equal(byId('rejected').taskId, 'rejected-original');
  assert.equal(byId('pending').model, 'connection-a::any-model');
  assert.equal(byId('unknown-receipt').model, 'connection-a::any-model');
  assert.equal(byId('previous-source').model, 'connection-a::any-model');
  const acceptedBefore = structuredClone(docs.a.nodes.filter(node => !['template', 'fresh', 'rejected'].includes(node.id)));
  docs.a.nodes[1].metadata.providerOptions = { 'local-h3-ref2va': { seed: 123, recipe: 'realism06' }, other: { keep: true } };
  byId('fresh').providerOptions = { 'local-h3-ref2va': { seed: 456 }, other: { nodeOnly: true } };
  for (const secondPass of [true, false]) {
    await runtimes.a.configure(await runtimes.a.read(), 'video', { model: 'connection-b::arbitrary-local-name', secondPass });
    assert.deepEqual(docs.a.nodes[1].metadata.providerOptions, { 'local-h3-ref2va': { seed: 123, recipe: 'realism06', secondPass }, other: { keep: true } });
    assert.deepEqual(byId('fresh').providerOptions, { 'local-h3-ref2va': { seed: 456, secondPass }, other: { nodeOnly: true } });
    assert.equal(byId('rejected').providerOptions['local-h3-ref2va'].secondPass, secondPass);
    assert.deepEqual(docs.a.nodes.filter(node => !['template', 'fresh', 'rejected'].includes(node.id)), acceptedBefore);
    assert.equal(docs.b.nodes[1].metadata.providerOptions, undefined, 'other canvases retain their own settings');
  }
  const unchanged = structuredClone(docs.a);
  for (const value of [{ model: 'connection-b::arbitrary-local-name', secondPass: 'true' }, { model: 'connection-a::any-model', secondPass: true }]) {
    await assert.rejects(runtimes.a.configure(await runtimes.a.read(), 'video', value), /二采精修/);
    assert.deepEqual(docs.a, unchanged);
  }
  // The H3 cloud's official prompt polish and a chosen output resolution; empty goes back to automatic.
  await runtimes.c.configure(await runtimes.c.read(), 'video', { model: 'connection-a::any-model', polish: true, resolution: '720p' });
  assert.deepEqual(docs.c.nodes[1].metadata.providerOptions, { 'hi-run-h3': { optimizePrompt: true } });
  assert.equal(docs.c.nodes[0].metadata.pluginData.redrawMode.videoResolution, '720p');
  await runtimes.c.configure(await runtimes.c.read(), 'video', { model: 'connection-a::any-model', resolution: '' });
  assert.equal(docs.c.nodes[0].metadata.pluginData.redrawMode.videoResolution, '');
  assert.equal(docs.c.nodes[1].metadata.providerOptions['hi-run-h3'].optimizePrompt, true, 'an omitted switch keeps its value');
  // A canvas that never chose a polish setting starts with it on for the H3 cloud; a later choice stays.
  await runtimes.b.configure(await runtimes.b.read(), 'video', { model: 'connection-a::any-model' });
  assert.equal(docs.b.nodes[1].metadata.providerOptions['hi-run-h3'].optimizePrompt, true);
  await runtimes.b.configure(await runtimes.b.read(), 'video', { model: 'connection-a::any-model', polish: false });
  await runtimes.b.configure(await runtimes.b.read(), 'video', { model: 'connection-a::any-model' });
  assert.equal(docs.b.nodes[1].metadata.providerOptions['hi-run-h3'].optimizePrompt, false, 'an explicit off is kept');
  const settled = structuredClone(docs.c);
  for (const [value, message] of [[{ model: 'connection-b::arbitrary-local-name', polish: true }, /润色仅支持 H3 云端/], [{ model: 'connection-a::any-model', resolution: '480p' }, /不支持 480p/]]) {
    await assert.rejects(runtimes.c.configure(await runtimes.c.read(), 'video', value), message);
    assert.deepEqual(docs.c, settled);
  }
  await Promise.all(Object.values(runtimes).map(runtime => runtime.close()));
});
