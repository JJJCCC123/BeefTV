import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { h3Port } from './fixtures/h3-port.mjs';
import { createRuntime } from '../runtime.mjs';
import { executeWorkflow } from '../runner-core.mjs';
import { h3Connection } from '../h3-client.mjs';

test('opening saved client options then choosing ComfyUI never launches the client', { timeout: 10000 }, async t => {
  const port = await h3Port(t), skill = join(port.root, 'skill'), analysis = join(port.root, 'analysis');
  port.connection({ clientRunning: false, portAlive: false });
  await mkdir(join(analysis, 'references'), { recursive: true });
  await writeFile(join(analysis, 'references/runtime.json'), JSON.stringify({ dataDir: port.root }));
  await writeFile(join(skill, 'scripts/canvas-step.mjs'), 'export const execute=()=>{throw Error("unexpected generation")};');
  let doc = { id: 'canvas', revision: 1, nodes: [
    { id: 'control', metadata: { redrawWorkflow: { executionId: 'current', steps: [{ stage: 'video', nodeId: 'video' }] } } },
    { id: 'video', type: 'video', metadata: { model: 'app-h3::test-workflow', composerContent: '完整分镜', referenceNodeIds: ['voice'] } },
    { id: 'accepted', type: 'video', metadata: { model: 'app-h3::test-workflow', appH3Receipt: { queueId: 'accepted-queue' } } },
  ], connections: [{ fromNodeId: 'voice', toNodeId: 'video' }] };
  const original = structuredClone(doc), video = { operations: ['reference_to_video'] };
  const runtime = await createRuntime({ dataDir: port.root, request: { canvasId: doc.id }, skills: {
    'manju-hit-redraw': skill, 'ability-shot-analysis': analysis, 'daju-video': skill,
  } }, { call: async (tool, args) => {
    if (tool === 'canvas.get') return { canvas: structuredClone(doc) };
    if (tool === 'model.catalog') return { channels: [{ id: 'configured-local', name: 'ComfyUI', models: [
      { modelKey: 'any-name', available: true, capability: 'video', protocol: 'local-h3-ref2va', capabilityConfig: { video } },
    ] }] };
    assert.equal(tool, 'canvas.document.commit');
    assert.equal(args.expectedRevision, doc.revision);
    doc = { ...structuredClone(args.document), revision: doc.revision + 1 };
  } });
  t.after(() => runtime.close());

  // The dialog reads saved client workflows before the user chooses another route.
  await assert.rejects(executeWorkflow({ action: 'h3-options' }, runtime), { flowCode: 'client-not-running' });
  assert.deepEqual(doc, original);
  const options = await executeWorkflow({ action: 'video-options' }, runtime);
  assert.equal(options.models[0].mode, 'local');
  await executeWorkflow({ action: 'configure', kind: 'video', value: { model: options.models[0].key } }, runtime);
  assert.equal(doc.nodes[1].metadata.model, 'configured-local::any-name');
  assert.equal(doc.nodes[1].metadata.composerContent, original.nodes[1].metadata.composerContent);
  assert.deepEqual(doc.nodes[2], original.nodes[2]);
  assert.deepEqual(doc.connections, original.connections);
  assert.deepEqual(port.events, ['status']);

  // Explicit client execution still starts a stopped client and uses its real queue.
  const client = await port.canvas('actual-client-execution');
  await client.adapter.submitGeneration('1', ['1']);
  assert.equal(port.events.filter(event => event === 'launch').length, 1);
  assert.equal(port.items.length, 1);
});

test('workflow options reuse a running client without launching or submitting', { timeout: 10000 }, async t => {
  const port = await h3Port(t);
  const connection = await h3Connection({ boot: { skills: { 'daju-video': join(port.root, 'skill') } },
    task: { directory: join(port.root, 'flows', 'options') }, delay: async () => {} }, { autoLaunch: false });
  const result = await connection.call('workflows');
  assert.equal(result.workflows[0].name, 'test-workflow');
  assert.deepEqual(port.events, ['status', 'workflows']);
  assert.equal(port.items.length, 0);
});
