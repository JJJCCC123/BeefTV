import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTemplate } from '../template.mjs';
import { workflowBinding, executionOrder, stageState, labels, inputsOf } from '../model.mjs';
import { configureStoryRewrite, storyConsumers } from '../story-routing.mjs';
import { scheduleWorkflow } from '../schedule.mjs';
import { executeWorkflow } from '../runner-core.mjs';

function fixture() {
  const stages = Object.keys(labels).filter(stage => !['action', 'delivery'].includes(stage));
  const nodes = stages.map(stage => ({ id: stage, type: 'text', position: { x: 0, y: 0 }, metadata: {
    model: 'chosen-model', prompt: '完整原规则', composerContent: '完整原规则', content: '原结果-' + stage,
    taskId: 'old-' + stage, taskOutcome: { phase: 'ready' },
  } }));
  nodes[0].metadata.redrawWorkflow = { steps: stages.slice(1).map(stage => ({ stage, nodeId: stage })) };
  nodes.push({ id: 'source', type: 'video', metadata: {} });
  const pairs = [['source','recognition'], ['recognition','restoration'], ['restoration','rewrite'],
    ...storyConsumers.map(stage => ['rewrite', stage]), ['script','storyboard'], ['storyboard','matching'], ['matching','video'],
    ...['character','scene','prop'].flatMap((kind, i) => [[storyConsumers[i + 1],kind + 'Plan'], [kind + 'Plan',kind + 'Images'], [kind + 'Images','matching']])];
  const doc = { id: 'canvas', nodes, connections: pairs.map(([fromNodeId,toNodeId], i) => ({id:'e'+i,fromNodeId,toNodeId})) };
  return configureStoryRewrite(doc, workflowBinding(doc), true);
}

test('switch routes every story consumer, preserves rules, extra references, tasks and rewrite result', async () => {
  const doc = fixture(), binding = workflowBinding(doc);
  doc.nodes.push({id:'reference',type:'text',metadata:{content:'额外输入'}});
  binding.stages.script.metadata.referenceNodeIds.push('reference');
  binding.stages.script.metadata.composerContent += '\n@[node:rewrite]';
  const off = configureStoryRewrite(doc, binding, false), offBinding = workflowBinding(off);
  assert(!executionOrder(off).includes('rewrite'));
  assert.throws(() => executionOrder(off, {only:'rewrite'}), /启用/);
  assert.equal(stageState(off, 'rewrite', {steps:{rewrite:{status:'failed'}}}).status, 'skipped');
  assert.deepEqual(offBinding.stages.rewrite, binding.stages.rewrite);
  for (const stage of storyConsumers) {
    const node = offBinding.stages[stage];
    assert(inputsOf(off, node).some(n => n.id === 'restoration'));
    assert(!inputsOf(off, node).some(n => n.id === 'rewrite'));
    assert.equal(node.metadata.model, binding.stages[stage].metadata.model);
    assert.equal(node.metadata.content, binding.stages[stage].metadata.content);
    assert.equal(node.metadata.taskId, binding.stages[stage].metadata.taskId);
    assert.equal(node.metadata.prompt, binding.stages[stage].metadata.prompt);
  }
  assert(offBinding.stages.script.metadata.referenceNodeIds.includes('reference'));
  assert.equal(offBinding.stages.script.metadata.composerContent, '完整原规则\n@[node:restoration]');
  const on = configureStoryRewrite(off, offBinding, true);
  assert(executionOrder(on).includes('rewrite'));
  assert.equal(on.nodes.length, doc.nodes.length);
  const completed = new Set();
  await scheduleWorkflow(async () => off, {}, async stage => {
    if (storyConsumers.includes(stage)) assert(completed.has('restoration'));
    assert.notEqual(stage, 'rewrite'); completed.add(stage);
  }, () => false);
  assert(completed.has('delivery'));
});

test('rewrite must finish before either branch starts and resuming skips successful stages', async () => {
  let doc = fixture(), release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const rewriting = new Promise(resolve => { entered = resolve; });
  const started = [], completed = new Set();
  const running = scheduleWorkflow(async () => doc, {}, async stage => {
    started.push(stage);
    if (stage === 'rewrite') { entered(); await held; }
    if (storyConsumers.includes(stage)) assert(completed.has('rewrite'));
    completed.add(stage);
  }, () => false);
  await rewriting;
  assert(!storyConsumers.some(stage => started.includes(stage)));
  release(); await running;
  const executions = [];
  const runtime = {
    read: async () => doc, sources: async () => [null], delay: async () => {},
    basis: async (doc, node, stage) => stage + ':' + inputsOf(doc, node).map(n => n.id).join(','),
    delivered: async () => true,
    updateRun: async (id, run) => { workflowBinding(doc).controller.metadata.pluginData.redrawRun = structuredClone(run); },
    execute: async stage => { executions.push(stage); return {}; },
  };
  const request = {action:'run',canvasId:doc.id};
  await executeWorkflow({...request,operationId:'first'},runtime);
  const count = executions.length;
  await executeWorkflow({...request,operationId:'continue'},runtime);
  assert.equal(executions.length,count);
  doc = configureStoryRewrite(doc, workflowBinding(doc), false);
  await executeWorkflow({...request,operationId:'off'},runtime);
  assert.equal(executions.filter(stage => stage === 'recognition').length,1);
  assert.equal(executions.filter(stage => stage === 'restoration').length,1);
  assert.equal(executions.filter(stage => stage === 'rewrite').length,1);
  for(const stage of storyConsumers) assert.equal(executions.filter(item => item === stage).length,2);
});

test('template upgrades only standard inputs and keeps the off setting on repeat load or missing nodes', () => {
  const blue = fixture(), old = fixture();
  const restoration = workflowBinding(old).stages.restoration;
  let legacy = configureStoryRewrite(old, workflowBinding(old), false);
  legacy.nodes = legacy.nodes.filter(node => node.id !== 'rewrite');
  legacy.connections = legacy.connections.filter(edge => edge.fromNodeId !== 'rewrite' && edge.toNodeId !== 'rewrite');
  const controller = workflowBinding(legacy).controller;
  controller.metadata.redrawWorkflow.steps = controller.metadata.redrawWorkflow.steps.filter(step => step.stage !== 'rewrite');
  legacy.nodes.find(node => node.id === 'props').metadata.referenceNodeIds = [];
  legacy.connections = legacy.connections.filter(edge => edge.toNodeId !== 'props');
  const upgraded = applyTemplate(legacy, blue), binding = workflowBinding(upgraded);
  assert.equal(binding.settings.rewriteEnabled,false);
  assert.deepEqual(binding.stages.restoration,restoration);
  assert(!inputsOf(upgraded,binding.stages.props).some(node => ['rewrite','restoration'].includes(node.id)));
  assert.deepEqual(applyTemplate(upgraded,blue),upgraded);
  const missing = structuredClone(upgraded);
  missing.nodes = missing.nodes.filter(node => node.id !== 'scenes');
  const restored = applyTemplate(missing,blue);
  assert(inputsOf(restored,workflowBinding(restored).stages.scenes).some(node => node.id === 'restoration'));
  assert(!inputsOf(restored,workflowBinding(restored).stages.scenes).some(node => node.id === 'rewrite'));
});
