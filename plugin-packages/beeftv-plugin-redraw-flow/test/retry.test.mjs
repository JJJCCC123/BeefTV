import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeWorkflow } from '../runner-core.mjs';
import { assetExecutor } from '../runtime-assets.mjs';
import { generationExecutor } from '../runtime-generation.mjs';
import { labels, workflowBinding, stageState } from '../model.mjs';
import { serialExecutor, retryingClient } from '../shared.mjs';
import { retryOperation } from '../retry.mjs';
import { recognizeSource } from '../runtime-recognition.mjs';
import { failedImageTargets } from '../image-retry.mjs';

function fixture() {
  const stages = Object.keys(labels).filter(key => !['recognition', 'delivery'].includes(key));
  const doc = { id: 'canvas', revision: 1, nodes: [
    { id: 'source', type: 'video', metadata: { storageKey: 'resource:source' } },
    { id: 'recognition', type: 'text', title: '识别', metadata: { redrawWorkflow: {
      executionId: 'round', steps: stages.map(stage => ({ stage, nodeId: stage })) } } },
    ...stages.map(stage => ({ id: stage, type: stage.endsWith('Images') ? 'image' : 'text', title: labels[stage],
      position: { x: 0, y: 0 }, metadata: { composerContent: '', model: 'chosen' } })),
  ], connections: [{ fromNodeId: 'source', toNodeId: 'recognition' }] };
  const runtime = { read: async () => structuredClone(doc), delay: async () => {}, basis: async (_, node, stage) => stage,
    delivered: async () => true, sources: async () => [null],
    updateRun: async (_, run) => { doc.nodes[1].metadata.pluginData = { redrawRun: structuredClone(run) }; },
    execute: async () => ({}) };
  return { doc, runtime, run: stage => executeWorkflow({ action: 'run', canvasId: doc.id, stage, operationId: crypto.randomUUID() }, runtime) };
}

test('every visible step retries three failures, succeeds on attempt four and reuses that result', async t => {
  for (const stage of Object.keys(labels)) await t.test(stage, async () => {
    const { runtime, run } = fixture();
    const intents = [];
    runtime.execute = async (_, intent) => {
      intents.push(intent);
      if (intents.length < 4) throw new Error('未分类的步骤失败');
      return { complete: true };
    };
    const result = await run(stage);
    assert.equal(result.steps[stage].attempt, 4);
    assert.equal(result.steps[stage].retryCount, 3);
    assert.equal(result.steps[stage].status, 'succeeded');
    assert.equal(new Set(intents.map(intent => intent.receiptId)).size, 1);
    await run(stage);
    assert.equal(intents.length, 4, 'success must never be repeated');
  });
});

test('validation is retried on the selected step and retry exhaustion stops downstream work', async () => {
  const { doc, runtime, run } = fixture();
  let checks = 0, executions = 0;
  runtime.validateStep = async () => { if (++checks < 4) throw new Error('上游仍在保存'); };
  runtime.execute = async () => { executions++; return {}; };
  assert.equal((await run('matching')).steps.matching.attempt, 4);
  assert.equal(executions, 1);
  runtime.validateStep = async () => { checks++; throw new Error('上游仍缺少内容'); };
  await assert.rejects(run('video'), /上游仍缺少内容/);
  assert.equal(checks, 8);
  assert.equal(executions, 1);
  const result = doc.nodes[1].metadata.pluginData.redrawRun;
  assert.equal(result.steps.video.attempt, 4);
  assert.equal(result.steps.matching.status, 'succeeded');
  assert.equal(result.status, 'failed');
});

test('stop during retry backoff cancels all remaining attempts and keeps the stage resumable', async () => {
  let stopped = false, calls = 0;
  await assert.rejects(retryOperation(async () => { calls++; throw new Error('暂时失败'); }, {
    stopped: () => stopped, delay: async () => { stopped = true; },
  }), error => error.flowCode === 'flow-stopped');
  assert.equal(calls, 1);
});

test('recovering the same run retains retry exhaustion; a new explicit run starts a fresh bounded budget', async () => {
  const { doc, runtime } = fixture(); let calls = 0;
  runtime.execute = async () => { calls++; throw new Error('一直失败'); };
  const request = { action: 'run', stage: 'script', canvasId: doc.id, operationId: 'same-run' };
  await assert.rejects(executeWorkflow(request, runtime), /一直失败/);
  assert.equal(calls, 4);
  await assert.rejects(executeWorkflow(request, runtime), /一直失败/);
  assert.equal(calls, 4, 'a reconnected conversation cannot reset an exhausted automatic budget');
  await assert.rejects(executeWorkflow({ ...request, operationId: 'explicit-new-run' }, runtime), /一直失败/);
  assert.equal(calls, 8);
});

function imageRuntime(failure) {
  const setup = fixture(), { runtime, doc } = setup, submissions = new Map(), waits = new Map(), files = new Map();
  Object.assign(runtime, {
    exclusive: serialExecutor(), refreshAssets: async () => {},
    commitUnlocked: async (_, next) => { Object.assign(doc, structuredClone(next)); },
    assetRules: { parseAssets: () => [{ name: 'A' }, { name: 'B' }], planRules: () => '', parseAuthoredPlan: () => null,
      composeAssets: () => [{ name: 'A', prompt: 'A内容' }, { name: 'B', prompt: 'B内容' }] },
    client: { call: async (tool, input) => {
      if (tool === 'canvas.generation.propose') return { proposalId: crypto.randomUUID(), source: { canvasRevision: doc.revision, modelConfigRevision: 1 } };
      const node = doc.nodes.find(node => node.id === (input.nodeIds?.[0] || input.nodeId));
      const name = node.metadata.redrawAssetItem.name;
      if (tool === 'canvas.generation.submit' || tool === 'canvas.generation.regenerate') {
        const count = (submissions.get(name) || 0) + 1;
        submissions.set(name, count);
        node.metadata.taskId = name + '-task-' + count;
        delete node.metadata.taskOutcome;
        return { taskIds: [node.metadata.taskId] };
      }
      assert.equal(tool, 'task.wait');
      const count = (waits.get(name) || 0) + 1; waits.set(name, count);
      if (name === 'A' && failure(count)) {
        node.metadata.taskOutcome = { phase: 'failed', regenerate: 'allowed' };
        return { failed: true };
      }
      node.metadata.taskOutcome = { phase: 'ready', regenerate: 'allowed' };
      node.metadata.storageKey = 'resource:' + name;
      return { completed: true, bound: true };
    } },
  });
  Object.assign(runtime, generationExecutor(runtime, { readJSON: async path => files.get(path), atomicJSON: async (path, value) => files.set(path, value) }, 'receipts'));
  runtime.execute = async (stage, intent) => assetExecutor(runtime, stage, await runtime.read(), workflowBinding(doc), intent);
  return { ...setup, submissions, waits };
}

test('each failed image retries independently, successful images stay intact and no category-level multiplication occurs', async () => {
  for (const exhausted of [false, true]) {
    const { doc, submissions, run } = imageRuntime(count => exhausted || count < 4);
    if (exhausted) await assert.rejects(run('characterImages'), /原任务未完整交付/);
    else assert.equal((await run('characterImages')).status, 'succeeded');
    assert.equal(submissions.get('A'), 4);
    assert.equal(submissions.get('B'), 1);
    const step = doc.nodes[1].metadata.pluginData.redrawRun.steps.characterImages;
    assert.equal(step.attempt, 1, 'item exhaustion stops the enclosing stage');
    assert.deepEqual(Object.values(step.items).map(item => item.attempt).sort(), [1, 4]);
  }
});

test('collection failures retry the existing task without another proposal or paid submission', async () => {
  const { runtime, run, submissions } = imageRuntime(() => false);
  const call = runtime.client.call; let failures = 0;
  runtime.client = retryingClient({ call: async (tool, input) => {
    if (tool === 'task.wait' && input.taskId.startsWith('A-') && failures++ < 3) throw new Error('下载暂时断线');
    return call(tool, input);
  } }, runtime.delay);
  await run('characterImages');
  assert.equal(submissions.get('A'), 1);
  assert.equal(submissions.get('B'), 1);
  const step = (await runtime.read()).nodes[1].metadata.pluginData.redrawRun.steps.characterImages;
  assert(Object.values(step.items).every(item => item.retryCount === 0), 'query reconnections are not generation retries');
});

test('backend wait outcome permits a real retry before failed metadata reaches the canvas', async () => {
  const { runtime, run, doc, submissions } = imageRuntime(() => false);
  const call = runtime.client.call;
  let failed = false;
  runtime.client.call = async (tool, input) => {
    if (tool === 'task.wait' && input.taskId === 'A-task-1' && !failed) {
      failed = true;
      const node = doc.nodes.find(n => n.metadata.taskId === input.taskId);
      delete node.metadata.taskOutcome;
      return { failed: true, tasks: [{ taskId: input.taskId, error: '模型暂时失败', outcome: { phase: 'failed', regenerate: 'allowed' } }] };
    }
    return call(tool, input);
  };
  await run('characterImages');
  assert.equal(submissions.get('A'), 2);
  assert.equal(submissions.get('B'), 1);
});

test('an uncertain failed task stops immediately without fake retries or duplicate submission', async () => {
  const { runtime, doc, run, submissions } = imageRuntime(() => false);
  const call = runtime.client.call;
  runtime.client.call = async (tool, input) => {
    if (tool === 'task.wait' && input.taskId.startsWith('A-')) {
      const node = doc.nodes.find(n => n.metadata.taskId === input.taskId);
      node.metadata.taskOutcome = { phase: 'failed', regenerate: 'confirm', reason: 'result_unrecoverable' };
      node.metadata.error = '无法确认原请求结果，请先核对原任务';
      return { failed: true };
    }
    return call(tool, input);
  };
  await assert.rejects(run('characterImages'), /无法确认原请求结果/);
  assert.equal(submissions.get('A'), 1);
  const step = doc.nodes[1].metadata.pluginData.redrawRun.steps.characterImages;
  const failed = Object.values(step.items).find(item => item.status === 'failed');
  assert.equal(failed.attempt, 1);
  assert.equal(failed.retryCount, 0);
  assert.equal(step.retryCount, 0);
});

test('explicitly confirming an uncertain failed image submits a new task and preserves successful siblings', async () => {
  const { runtime, doc, run, submissions } = imageRuntime(() => false);
  const call = runtime.client.call, operations = [];
  let uncertain = true;
  runtime.client.call = async (tool, input) => {
    if (tool === 'task.wait' && input.taskId.startsWith('A-') && uncertain) {
      const node = doc.nodes.find(n => n.metadata.taskId === input.taskId);
      node.metadata.taskOutcome = { phase: 'failed', regenerate: 'confirm' };
      node.metadata.error = '原提交结果未确认';
      return { failed: true };
    }
    if (tool === 'canvas.generation.regenerate') operations.push(input);
    return call(tool, input);
  };
  await assert.rejects(run('characterImages'), /原提交结果未确认/);
  const failed = failedImageTargets(doc, 'characterImages');
  assert.deepEqual(failed.map(item => [item.taskId, item.regenerate]), [['A-task-1', 'confirm']]);
  await assert.rejects(run('characterImages'), /原提交结果未确认/);
  assert.equal(submissions.get('A'), 1, 'ordinary resume never confirms an uncertain task');
  uncertain = false;
  const result = await executeWorkflow({ action: 'run', canvasId: doc.id, stage: 'characterImages', operationId: 'manual-confirmed',
    value: { retryTasks: failed.map(({ nodeId, taskId }) => ({ nodeId, taskId })) } }, runtime);
  assert.equal(result.status, 'succeeded');
  assert.equal(submissions.get('A'), 2);
  assert.equal(submissions.get('B'), 1);
  assert.equal(operations.length, 1);
  assert.equal(doc.nodes.find(n => n.id === failed[0].nodeId).metadata.taskId, 'A-task-2');
  assert.deepEqual(failedImageTargets(doc, 'characterImages'), []);
});

test('manual confirmation cannot authorize a different task or another step', async () => {
  const { runtime, doc, run, submissions } = imageRuntime(() => false);
  await run('characterImages');
  const node = doc.nodes.find(n => n.metadata.redrawAssetItem?.name === 'A');
  node.metadata.taskOutcome = { phase: 'failed', regenerate: 'confirm' };
  const before = submissions.get('A');
  await assert.rejects(runtime.submitGeneration(node.id, 'image', { confirmedTaskId: 'different-task' }), /原图片任务已变化/);
  assert.equal(submissions.get('A'), before);
  const receipt = await runtime.submitGeneration(node.id, 'image');
  assert.equal(receipt.taskId, 'A-task-1');
  assert.equal(submissions.get('A'), before);
  assert.deepEqual(failedImageTargets(doc, 'sceneImages'), []);
  node.metadata.redrawAssetItem.executionId = 'old-source';
  assert.deepEqual(failedImageTargets(doc, 'characterImages'), []);
});

test('slow and out-of-order image results keep original identities and never trigger regeneration', async () => {
  const { runtime, doc, run, submissions } = imageRuntime(() => false);
  const call = runtime.client.call, observations = new Map(), deliveryOrder = [];
  runtime.client.call = async (tool, input) => {
    if (tool === 'task.wait') {
      const count = (observations.get(input.taskId) || 0) + 1;
      observations.set(input.taskId, count);
      if (count < (input.taskId.startsWith('A-') ? 20 : 2)) return { pending: true, timedOut: true };
      deliveryOrder.push(input.taskId);
    }
    return call(tool, input);
  };
  await run('characterImages');
  assert.equal(deliveryOrder[0], 'B-task-1');
  assert.equal(submissions.get('A'), 1);
  assert.equal(submissions.get('B'), 1);
  for (const node of doc.nodes.filter(n => n.metadata.redrawAssetItem)) {
    assert.equal(node.metadata.taskId, node.metadata.redrawAssetItem.name + '-task-1');
    assert.equal(node.metadata.storageKey, 'resource:' + node.metadata.redrawAssetItem.name);
  }
});


test('retry progress remains visibly running during backoff, including per-image retries', () => {
  const { doc } = fixture();
  assert.equal(stageState(doc, 'script', { steps: { script: { status: 'retrying', retryCount: 2 } } }).status, 'running');
  assert.equal(stageState(doc, 'characterImages', { steps: { characterImages: { status: 'running', items: {
    a: { status: 'retrying', retryCount: 3 }, b: { status: 'succeeded', retryCount: 1 },
  } } } }).retryCount, 3);
});


test('MiMo retry passes its failed-batch resume flag while retaining the same current video', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-recognition-retry-'));
  try {
    await mkdir(join(directory, 'scripts')); await mkdir(join(directory, 'references'));
    await writeFile(join(directory, 'scripts/capability.mjs'), "export const executeCapability = (task, config, client) => client.call('recognition', task);");
    await writeFile(join(directory, 'references/recognition-rules.md'), '识别规则');
    const { doc, runtime } = fixture(), tasks = [];
    Object.assign(runtime, { boot: { skills: { 'ability-shot-analysis': directory } }, task: { directory },
      client: { call: async (_, task) => { tasks.push(task); return { stage: 'incomplete', failed: 1 }; } } });
    for (const attempt of [1, 2, 3, 4]) await assert.rejects(recognizeSource(runtime, doc, workflowBinding(doc), { attempt }), /未完整交付/);
    assert.deepEqual(tasks.map(task => task.retryFailed), [false, true, true, true]);
    assert.equal(new Set(tasks.map(task => task.sourceNodeId)).size, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('MiMo unknown receipt pauses at its first attempt without spending three fake retries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-recognition-hold-'));
  try {
    await mkdir(join(directory, 'scripts')); await mkdir(join(directory, 'references'));
    await writeFile(join(directory, 'scripts/capability.mjs'), "export const executeCapability = (task, config, client) => client.call('recognition', task);");
    await writeFile(join(directory, 'references/recognition-rules.md'), '识别规则');
    const { doc, runtime } = fixture(); let calls = 0;
    Object.assign(runtime, { boot: { skills: { 'ability-shot-analysis': directory } }, task: { directory },
      client: { call: async () => { calls++; return { stage: 'incomplete', uncertain: 1 }; } } });
    const state = {};
    await assert.rejects(retryOperation(attempt => recognizeSource(runtime, doc, workflowBinding(doc), { attempt }), { state }),
      error => error.retryable === false && error.flowCode === 'recognition-uncertain');
    assert.equal(calls, 1);
    assert.equal(state.attempt, 1); assert.equal(state.retryCount, 0);
    assert.equal(state.exhausted, undefined);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
