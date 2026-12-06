import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, settings, assets } from './fixture.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { stageBasis } from '../state.mjs';
import { updateStage } from '../stage-write.mjs';
import { executeImages, assetOutputs } from '../images.mjs';

test('parallel image bindings rebase progress without replaying stale revisions or submitting a model', async t => {
  let conflicts = 0, armed = false;
  const f = await fixture(t, 'original', { beforeCommit(doc) {
    if (!armed || conflicts >= 3) return;
    conflicts++;
    doc.nodes.push({ id: 'returned-image-' + conflicts, type: 'image', metadata: { storageKey: 'resource:' + conflicts } });
    doc.revision++;
  } });
  const delays = []; f.runtime.delay = async ms => { delays.push(ms); };
  armed = true;
  await f.runtime.updateRun(f.get().id, { status: 'running', steps: { feed: { status: 'running' } } });
  assert.equal(conflicts, 3);
  assert.deepEqual(delays, [100, 200, 300]);
  assert.equal(f.get().nodes.filter(n => n.id.startsWith('returned-image-')).length, 3);
  assert.equal(workflowBinding(f.get()).controller.metadata.pluginData.redrawRun.steps.feed.status, 'running');
  assert.equal(f.submissions.length, 0);
  const writes = f.calls.filter(c => c.tool === 'canvas.document.commit').slice(-4);
  assert.equal(new Set(writes.map(c => c.input.expectedRevision)).size, 4, 'each conflict must read the new revision');
  assert.equal(new Set(writes.map(c => c.input.operationId)).size, 4, 'new document payloads are new operations');
});

test('rebasing stage metadata preserves sibling results and stops if the user changes its rules', async t => {
  let armed = false, changed = false;
  const f = await fixture(t, 'original', { beforeCommit(doc) {
    if (!armed || changed) return;
    changed = true;
    workflowBinding(doc).stages.feed.metadata.composerContent = '用户刚编辑的规则';
    doc.revision++;
  } });
  const doc = f.get(), node = workflowBinding(doc).stages.feed;
  armed = true;
  await assert.rejects(updateStage(f.runtime, 'feed', stageBasis(doc, node, 'feed'), { content: '旧结果' }), /输入或节点规则已变化/);
  assert.equal(workflowBinding(f.get()).stages.feed.metadata.composerContent, '用户刚编辑的规则');
  assert.notEqual(workflowBinding(f.get()).stages.feed.metadata.content, '旧结果');
  assert.equal(f.submissions.length, 0);
});

for (const [board, override, expected] of [['四格', undefined, '16:9'], ['八格', undefined, '3:2'], ['八格', '4:3', '4:3']]) {
  test(`image generation submits ${board} with ${override || 'board defaults'} and preserves existing receipts`, async t => {
    const f = await fixture(t, 'original');
    await f.configure('setup', { ...settings, characterBoard: board });
    await f.configure('source', { content: '本次测试的故事' });
    await f.runtime.ensureSource(await f.runtime.read());
    f.edit(doc => {
      const binding = workflowBinding(doc);
      binding.stages.assets.metadata.content = JSON.stringify(assets);
      if (override) binding.stages.assetImages.metadata.size = override;
    });
    const intent = { stopped: () => false, retryItem: (_, operation) => operation() };
    await executeImages(f.runtime, intent);
    const images = assetOutputs(f.get());
    assert.equal(images.find(n => n.metadata.laoliAsset.kind === 'character').metadata.size, expected);
    assert.equal(images.find(n => n.metadata.laoliAsset.kind === 'scene').metadata.size, override || '16:9');
    assert.equal(f.submissions.length, 2);
    await executeImages(f.runtime, intent);
    assert.equal(f.submissions.length, 2, 'successful assets must not be resubmitted when resuming');
    assert.deepEqual(assetOutputs(f.get()).map(n => n.metadata.taskId), images.map(n => n.metadata.taskId));
  });
}

test('confirmed image retry uses the original failed task and keeps successful sibling receipts', async t => {
  const f = await fixture(t, 'original');
  await f.configure('setup', settings);
  await f.configure('source', { content: '本次测试的故事' });
  await f.runtime.ensureSource(await f.runtime.read());
  f.edit(doc => { workflowBinding(doc).stages.assets.metadata.content = JSON.stringify(assets); });
  const call = f.runtime.client.call.bind(f.runtime.client);
  let failedTask;
  f.runtime.client.call = async (tool, input) => {
    if (tool === 'task.wait' && (!failedTask || input.taskId === failedTask)) {
      failedTask ||= input.taskId;
      const outcome = { phase: 'failed', reason: 'result_unrecoverable', regenerate: 'confirm' };
      f.edit(doc => { Object.assign(doc.nodes.find(n => n.metadata?.taskId === failedTask).metadata,
        { taskOutcome: outcome, status: 'error', taskStatus: 'failed' }); });
      return { failed: true, tasks: [{ taskId: failedTask, outcome, error: 'submission uncertain' }] };
    }
    return call(tool, input);
  };
  const intent = { stopped: () => false, retryItem: (_, operation) => operation() };
  await assert.rejects(executeImages(f.runtime, intent), /submission uncertain/);
  const images = assetOutputs(f.get()), failed = images.find(n => n.metadata.taskId === failedTask);
  const ready = images.find(n => n.metadata.taskId !== failedTask);
  assert.equal(f.submissions.length, 2);
  await assert.rejects(executeImages(f.runtime, intent), /submission uncertain/);
  assert.equal(f.submissions.length, 2, 'a confirmation hold must not submit another paid task');
  const retryTasks = [{ nodeId: failed.id, taskId: failedTask }];
  await assert.rejects(executeImages(f.runtime, { ...intent, request: { stage: 'assetImages',
    value: { retryTasks: [{ nodeId: failed.id, taskId: 'stale-task' }] } } }), /原图片任务已变化/);
  assert.equal(f.submissions.length, 2);
  await executeImages(f.runtime, { ...intent, request: { stage: 'assetImages', value: { retryTasks } } });
  assert.equal(f.submissions.length, 3);
  assert.equal(f.calls.filter(c => c.tool === 'canvas.generation.regenerate').length, 1);
  assert.equal(assetOutputs(f.get()).find(n => n.id === ready.id).metadata.taskId, ready.metadata.taskId);
  assert.notEqual(assetOutputs(f.get()).find(n => n.id === failed.id).metadata.taskId, failedTask);
});
