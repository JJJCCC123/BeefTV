import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, settings } from './fixture.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { executeWorkflow } from '../../beeftv-plugin-redraw-flow/runner-core.mjs';
import { scheduleWorkflow } from '../../beeftv-plugin-redraw-flow/schedule.mjs';
import { approvalStamp } from '../state.mjs';
import { applyLaoliTemplate } from '../template.mjs';

const run = (f, stage) => executeWorkflow({ canvasId: f.get().id, action: 'run', operationId: crypto.randomUUID(), stage }, f.runtime);
test('benchmark recognition uses a compact media folder and preserves its contents and user display settings', () => {
  const initial = applyLaoliTemplate({ id: 'benchmark', nodes: [], connections: [] }, 'benchmark');
  const folder = initial.nodes.find(n => n.metadata?.laoliRecognitionFolder);
  assert.equal(folder.metadata.frame.collapsed, true);
  assert.equal(folder.metadata.folder.style, 'glass');
  assert.equal(folder.width, 400);
  initial.nodes.push({ id: 'clip', type: 'video', parentId: folder.id, metadata: { storageKey: 'resource:clip' } });
  Object.assign(folder, { title: '本轮识别', position: { x: 70, y: 80 }, width: 1400, height: 900 });
  folder.metadata.frame.collapsed = false;
  folder.metadata.folder.theme = 'custom';
  const loaded = applyLaoliTemplate(initial, 'benchmark');
  assert.deepEqual(loaded.nodes.find(n => n.id === folder.id), folder);
  assert.deepEqual(loaded.nodes.find(n => n.id === 'clip'), initial.nodes.at(-1));
  const previous = structuredClone(initial), previousFolder = previous.nodes.find(n => n.id === folder.id);
  delete previousFolder.metadata.folder; delete previousFolder.metadata.frame;
  const upgraded = applyLaoliTemplate(previous, 'benchmark');
  assert.equal(upgraded.nodes.find(n => n.id === folder.id).metadata.frame.collapsed, true);
  assert.equal(upgraded.nodes.find(n => n.id === folder.id).title, '本轮识别');
  assert.equal(upgraded.nodes.find(n => n.id === 'clip').metadata.storageKey, 'resource:clip');
});

test('benchmark optional requirements upgrade default titles while preserving authored content and titles', () => {
  const doc = applyLaoliTemplate({ id: 'benchmark', nodes: [], connections: [] }, 'benchmark');
  assert.equal(workflowBinding(doc).stages.source.title, '补充要求（选填）');
  for (const title of ['参考资料', '对标要求', '我自己的要求']) {
    const previous = structuredClone(doc), source = workflowBinding(previous).stages.source;
    source.title = title; source.metadata.content = '改成古装，保留反转结构';
    const upgraded = workflowBinding(applyLaoliTemplate(previous, 'benchmark')).stages.source;
    assert.equal(upgraded.title, title === '我自己的要求' ? title : '补充要求（选填）');
    assert.equal(upgraded.metadata.content, source.metadata.content);
  }
});

async function finish(f) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const result = await run(f);
    if (result.status !== 'waiting') return result;
    assert.equal(result.waiting.kind, 'approval');
    const stage = result.waiting.stage;
    await f.configure('approve', { stage, stamp: approvalStamp(f.get(), stage) });
  }
  assert.fail('confirmation did not advance');
}

test('a new empty benchmark canvas asks for first-use settings, then the directory, without submitting', async t => {
  const f = await fixture(t, 'benchmark', { emptySource: true });
  assert.equal((await run(f)).waiting.kind, 'setup');
  await f.configure('setup', settings);
  assert.equal((await run(f)).waiting.kind, 'directory');
  assert.equal(f.submissions.length, 0); assert.equal(f.recognitions.length, 0);
});

test('recognition uses the live video, rule, model and result folder; recon receives the full transcript', async t => {
  const f = await fixture(t, 'benchmark'); await f.configure('setup', settings);
  f.edit(doc => { const rule = workflowBinding(doc).stages.recognition; rule.metadata.model = 'custom::recognition'; rule.metadata.composerContent = '保留每句原声'; });
  const single = await run(f, 'recognition');
  assert.equal(single.status, 'succeeded'); assert.equal(f.submissions.length, 0);
  const { stages, controller } = workflowBinding(f.get()), analysis = f.recognitions[0];
  assert.equal(analysis.sourceNodeId, stages.sourceVideo.id); assert.equal(analysis.ruleNodeId, stages.recognition.id);
  assert.equal(analysis.outputFolderId, 'laoli-benchmark-recognition-results');
  assert.equal(stages.recognition.metadata.model, 'custom::recognition');
  assert.equal(stages.recognition.metadata.composerContent, '保留每句原声');
  assert.notEqual(controller.metadata.redrawWorkflow.executionId, 'analysis-1');
  assert(stages.recognition.metadata.content.includes('完整原声记录'));
  assert(stages.recognition.metadata.content.includes('source-a'));
  await run(f, 'recon');
  assert.equal(f.recognitions.length, 1);
  assert(f.submissions[0].inputs.some(n => n.id === stages.recognition.id && n.metadata.content.includes('小明：“我回来了。”')));
});

test('directory loop imports sequentially, exports before marking complete, and skips completed sources', async t => {
  const f = await fixture(t, 'benchmark', { emptySource: true }); await f.configure('setup', settings);
  const directory = join(f.root, 'videos'); await mkdir(directory);
  for (const name of ['02.mp4', '01.mp4']) await writeFile(join(directory, name), 'test-local-video');
  const config = await f.configure('directory', { path: directory, completedAction: 'keep' });
  assert.equal(config.count, 2);
  assert.equal((await finish(f)).status, 'succeeded');
  assert.deepEqual(f.uploads.map(x => x.name), ['01.mp4', '02.mp4']);
  assert.equal(f.recognitions.length, 2);
  const videos = f.submissions.filter(s => s.kind === 'video');
  assert.equal(videos.length, 2); assert.notEqual(videos[0].executionId, videos[1].executionId);
  const state = workflowBinding(f.get()).controller.metadata.pluginData;
  const outputs = f.get().nodes.filter(n => n.metadata?.redrawOutput?.stage === 'video');
  assert.equal(outputs.length, 1, 'only the current source video result remains on the canvas');
  assert.equal(outputs[0].metadata.redrawPersistent, undefined);
  assert.equal(outputs[0].metadata.laoliStage, undefined);
  assert.deepEqual(outputs[0].metadata.generationExecutor, { pluginId: 'local-redraw-flow', id: 'h3-video' });
  assert.equal(state.redrawRun.completed.length, 2); assert.equal(Object.keys(state.redrawRun.archives).length, 2);
  assert.equal(state.redrawDelivery.status, 'succeeded');
  const count = f.submissions.length; await run(f);
  assert.equal(f.submissions.length, count); assert.equal(f.uploads.length, 2);
  assert.deepEqual((await readdir(directory)).sort(), ['01.mp4', '02.mp4']);
});

test('changing source removes prior results and approvals, retaining rules, models and persistent references', async t => {
  const f = await fixture(t, 'benchmark'); await f.configure('setup', settings);
  await f.configure('source', { content: '一直保留原片唱词' });
  f.edit(doc => {
    doc.nodes.push({ id: 'face', type: 'image', title: '小明', metadata: { storageKey: 'resource:face' } });
    doc.nodes.push({ id: 'voice', type: 'audio', title: '小明', metadata: { storageKey: 'resource:voice' } });
    workflowBinding(doc).stages.script.metadata.composerContent = '用户的完整剧本规则';
    workflowBinding(doc).stages.script.metadata.model = 'user::model';
  });
  await f.configure('attach-references', { kind: 'characters', nodeIds: ['face'] });
  await f.configure('attach-references', { kind: 'voices', nodeIds: ['voice'] });
  await run(f); const previous = workflowBinding(f.get()).controller.metadata.redrawWorkflow.executionId;
  const stage = 'recon'; await f.configure('approve', { stage, stamp: approvalStamp(f.get(), stage) });
  f.edit(doc => { workflowBinding(doc).stages.sourceVideo.metadata.storageKey = 'resource:source-b'; });
  await run(f, 'recognition');
  const doc = f.get(), { stages, controller } = workflowBinding(doc);
  assert.notEqual(controller.metadata.redrawWorkflow.executionId, previous);
  assert.equal(stages.script.metadata.composerContent, '用户的完整剧本规则'); assert.equal(stages.script.metadata.model, 'user::model');
  assert.equal(stages.source.metadata.content, '一直保留原片唱词');
  assert.equal(controller.metadata.pluginData.laoliApprovals, undefined);
  assert(doc.nodes.some(n => n.id === 'face')); assert(doc.nodes.some(n => n.id === 'voice'));
  assert(!doc.nodes.some(n => n.id.startsWith('recognized-1-')));
  assert(stages.recognition.metadata.content.includes('source-b')); assert(!stages.recon.metadata.content);
});

test('recognition failure receives initial try plus three retries, and leaves original files uncompleted', async t => {
  const f = await fixture(t, 'benchmark', { emptySource: true, recognition: () => { throw new Error('provider failed'); } });
  await f.configure('setup', settings);
  const directory = join(f.root, 'videos'); await mkdir(directory); await writeFile(join(directory, '01.mp4'), 'source');
  await f.configure('directory', { path: directory, completedAction: 'move' });
  await assert.rejects(run(f), /provider failed/);
  assert.equal(f.recognitions.length, 4); assert.deepEqual(f.recognitions.map(x => x.retryFailed), [false, true, true, true]);
  assert.equal(f.uploads.length, 1); assert.equal(f.submissions.length, 0);
  assert.deepEqual((await readdir(directory)).sort(), ['01.mp4']);
  assert.deepEqual(workflowBinding(f.get()).controller.metadata.pluginData.redrawRun.completed, []);
});

test('manual output-folder disconnection survives reload and blocks recognition', async t => {
  const f = await fixture(t, 'benchmark'); await f.configure('setup', settings);
  f.edit(doc => { doc.connections = doc.connections.filter(e => e.toNodeId !== 'laoli-benchmark-recognition-results'); });
  f.edit(doc => Object.assign(doc, applyLaoliTemplate(doc, 'benchmark')));
  await assert.rejects(run(f, 'recognition'), /连接到结果文件夹/);
  assert.equal(f.recognitions.length, 0);
});

test('upgrading the old grid adds real video nodes while retaining authored rules and disconnections', async t => {
  const f = await fixture(t, 'benchmark');
  f.edit(doc => {
    const { controller, stages } = workflowBinding(doc), remove = new Set([stages.sourceVideo.id, stages.recognition.id, 'laoli-benchmark-recognition-results']);
    const previous = JSON.parse(controller.metadata.redrawWorkflow.topology).filter(([key]) => !['sourceVideo', 'recognition'].includes(key));
    previous.find(([key]) => key === 'recon')[1] = ['source', 'setup'];
    controller.metadata.redrawWorkflow.topology = JSON.stringify(previous);
    controller.metadata.redrawWorkflow.steps = controller.metadata.redrawWorkflow.steps.filter(s => !remove.has(s.nodeId));
    stages.script.metadata.composerContent = '原来的完整要求';
    doc.nodes = doc.nodes.filter(n => !remove.has(n.id));
    doc.connections = doc.connections.filter(e => !remove.has(e.fromNodeId) && !remove.has(e.toNodeId)
      && !(e.fromNodeId === stages.script.id && e.toNodeId === stages.roundtable.id));
  });
  const next = applyLaoliTemplate(f.get(), 'benchmark'), { stages } = workflowBinding(next);
  assert(stages.sourceVideo && stages.recognition);
  assert.equal(stages.script.metadata.composerContent, '原来的完整要求');
  assert(!next.connections.some(e => e.fromNodeId === stages.script.id && e.toNodeId === stages.roundtable.id));
  assert(next.connections.some(e => e.fromNodeId === stages.recognition.id && e.toNodeId === stages.recon.id));
});

test('a late recognition response cannot overwrite a different current source', async t => {
  let f;
  f = await fixture(t, 'benchmark', { recognition: () => f.edit(doc => { workflowBinding(doc).stages.sourceVideo.metadata.storageKey = 'resource:replacement'; }) });
  await f.configure('setup', settings);
  await assert.rejects(run(f, 'recognition'), /原片已变化/);
  assert(!workflowBinding(f.get()).stages.recognition.metadata.content);
  assert.equal(f.submissions.length, 0);
});

test('asset and storyboard lanes overlap and matching waits for both lanes', async t => {
  const f = await fixture(t, 'benchmark');
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const reached = new Promise(resolve => { entered = resolve; });
  const completed = new Set();
  const work = scheduleWorkflow(() => f.runtime.read(), {}, async stage => {
    if (stage === 'assetImages') { entered(); await gate; }
    if (stage === 'qc') { assert(!completed.has('assetImages')); release(); }
    if (stage === 'matching') { assert(completed.has('qc')); assert(completed.has('assetImages')); }
    completed.add(stage);
  }, () => false);
  await reached; await work;
  assert(completed.has('delivery'));
});
