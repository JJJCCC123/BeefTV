import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowBinding, executionOrder, stageState, labels, inputsOf } from '../model.mjs';
import { configureStoryRewrite, rewriteMode } from '../story-routing.mjs';
import { scheduleWorkflow } from '../schedule.mjs';
import { executeWorkflow } from '../runner-core.mjs';

function fixture() {
  const stages = Object.keys(labels).filter(stage => stage !== 'delivery');
  const nodes = stages.map(stage => ({ id: stage, type: 'text', position: { x: 0, y: 0 }, metadata: {
    model: 'chosen-model', prompt: '完整原规则', composerContent: '完整原规则', content: '原结果-' + stage,
    taskId: 'old-' + stage, taskOutcome: { phase: 'ready' },
  } }));
  nodes[0].metadata.redrawWorkflow = { steps: stages.slice(1).map(stage => ({ stage, nodeId: stage })) };
  nodes.push({ id: 'source', type: 'video', metadata: {} });
  const pairs = [['source', 'recognition'], ['recognition', 'rewrite'], ['rewrite', 'script'],
    ...['character', 'scene', 'prop'].flatMap(kind => [['script', kind + 's'], [kind + 's', kind + 'Plan'], [kind + 'Plan', kind + 'Images'], [kind + 'Images', 'keyframes']]),
    ['script', 'keyframes'], ['keyframes', 'video']];
  const doc = { id: 'canvas', nodes, connections: pairs.map(([fromNodeId, toNodeId], i) => ({ id: 'e' + i, fromNodeId, toNodeId })) };
  return configureStoryRewrite(doc, workflowBinding(doc), true);
}

test('switching rewrite off moves only the script input and keeps rules, extra references, tasks and results', async () => {
  const doc = fixture(), binding = workflowBinding(doc);
  doc.nodes.push({ id: 'reference', type: 'text', metadata: { content: '额外输入' } });
  binding.stages.script.metadata.referenceNodeIds.push('reference');
  binding.stages.script.metadata.composerContent += '\n@[node:rewrite]';
  const off = configureStoryRewrite(doc, binding, false), offBinding = workflowBinding(off);
  assert(!executionOrder(off).includes('rewrite'));
  assert.throws(() => executionOrder(off, { only: 'rewrite' }), /启用/);
  assert.equal(stageState(off, 'rewrite', { steps: { rewrite: { status: 'failed' } } }).status, 'skipped');
  const script = offBinding.stages.script;
  assert(inputsOf(off, script).some(n => n.id === 'recognition'));
  assert(!inputsOf(off, script).some(n => n.id === 'rewrite'));
  for (const field of ['model', 'content', 'taskId', 'prompt']) assert.equal(script.metadata[field], binding.stages.script.metadata[field]);
  assert(script.metadata.referenceNodeIds.includes('reference'));
  assert.equal(script.metadata.composerContent, '完整原规则\n@[node:recognition]');
  for (const stage of ['characters', 'scenes', 'props']) assert.deepEqual(inputsOf(off, offBinding.stages[stage]).map(n => n.id), ['script']);
  const completed = new Set();
  await scheduleWorkflow(async () => off, {}, async stage => {
    if (stage === 'script') assert(completed.has('recognition'));
    assert.notEqual(stage, 'rewrite'); completed.add(stage);
  }, () => false);
  assert(completed.has('propImages') && completed.has('video') && !completed.has('delivery'));
});

test('rewrite mode is saved with the switch and only accepts light or bold', () => {
  const doc = fixture();
  assert.equal(rewriteMode(workflowBinding(doc).controller), 'bold');
  const light = configureStoryRewrite(doc, workflowBinding(doc), true, 'light');
  assert.equal(rewriteMode(workflowBinding(light).controller), 'light');
  const off = configureStoryRewrite(light, workflowBinding(light), false);
  assert.equal(rewriteMode(workflowBinding(off).controller), 'light');
  assert.throws(() => configureStoryRewrite(doc, workflowBinding(doc), true, 'wild'), /轻度改写或激进改写/);
});

test('the script waits for the rewrite, resuming skips finished steps, and switching off reruns only the script', async () => {
  let doc = fixture(), release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const rewriting = new Promise(resolve => { entered = resolve; });
  const started = [], completed = new Set();
  const running = scheduleWorkflow(async () => doc, {}, async stage => {
    started.push(stage);
    if (stage === 'rewrite') { entered(); await held; }
    if (stage === 'script') assert(completed.has('rewrite'));
    completed.add(stage);
  }, () => false);
  await rewriting;
  assert(!started.includes('script'));
  release(); await running;
  const executions = [];
  const runtime = {
    read: async () => doc, sources: async () => [null], delay: async () => {},
    basis: async (current, node, stage) => stage + ':' + inputsOf(current, node).map(n => n.id).join(','),
    delivered: async () => true,
    updateRun: async (id, run) => { workflowBinding(doc).controller.metadata.pluginData.redrawRun = structuredClone(run); },
    execute: async stage => { executions.push(stage); return {}; },
  };
  const request = { action: 'run', canvasId: doc.id };
  const control = workflowBinding(doc).controller.metadata;
  control.pluginData = { ...control.pluginData, redrawMode: { ...control.pluginData?.redrawMode, reviewStops: true } };
  // With review stops on, each review stops the run; starting it again approves that review and goes on.
  const runThrough = async operationId => {
    const reviews = [];
    for (let i = 0; ; i++) {
      const run = await executeWorkflow({ ...request, operationId: operationId + i }, runtime);
      if (run.status !== 'waiting') return reviews;
      reviews.push(run.waiting.review);
    }
  };
  assert.deepEqual(await runThrough('first'), [0, 1, 2, 3, 4]);
  const count = executions.length;
  assert.deepEqual(await runThrough('continue'), [], 'approved reviews stay approved while their steps are unchanged');
  assert.equal(executions.length, count);
  doc = configureStoryRewrite(doc, workflowBinding(doc), false);
  assert.deepEqual(await runThrough('off'), [0], 'a rewritten script is reviewed again; the rest was not rerun');
  assert.equal(executions.filter(stage => stage === 'recognition').length, 1);
  assert.equal(executions.filter(stage => stage === 'rewrite').length, 1);
  assert.equal(executions.filter(stage => stage === 'script').length, 2);
});
