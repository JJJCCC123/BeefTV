import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, settings, adaptation } from './fixture.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { executeWorkflow } from '../../beeftv-plugin-redraw-flow/runner-core.mjs';
import { approvalStamp, stageBasis, validateStageInputs } from '../state.mjs';
import { automaticFields, readAdaptation, sourceRatio } from '../benchmark-config.mjs';
import { applyLaoliTemplate } from '../template.mjs';
import { laoliProfile } from '../profile.mjs';

const run = (f, stage) => executeWorkflow({ canvasId: f.get().id, action: 'run', operationId: crypto.randomUUID(), stage }, f.runtime);
const configure = f => f.configure('setup', { autoFields: automaticFields, interaction: 'full' });

test('empty optional requirements create no generation dependency; entering or clearing them updates only their default links', async t => {
  const f = await fixture(t, 'benchmark'); await configure(f);
  await f.configure('source', { content: '' });
  let binding = workflowBinding(f.get());
  assert(!f.get().connections.some(edge => edge.fromNodeId === binding.stages.source.id));
  await run(f, 'recognition');
  assert.doesNotThrow(() => validateStageInputs(f.get(), 'recon'));
  assert.equal((await run(f, 'recon')).status, 'succeeded');
  assert(!f.submissions.find(item => item.stage === 'recon').inputs.some(node => node.id === binding.stages.source.id));
  await f.configure('source', { content: '保留原片歌词' });
  binding = workflowBinding(f.get());
  assert(f.get().connections.some(edge => edge.fromNodeId === binding.stages.source.id && edge.toNodeId === binding.stages.recon.id));
  f.edit(doc => { doc.connections = doc.connections.filter(edge => !(edge.fromNodeId === binding.stages.source.id && edge.toNodeId === binding.stages.recon.id)); });
  const reloaded = applyLaoliTemplate(f.get(), 'benchmark');
  assert.throws(() => validateStageInputs(reloaded, 'recon'), /请连接/);
  await f.configure('source', { content: '  ' });
  assert(!f.get().connections.some(edge => edge.fromNodeId === binding.stages.source.id));
});

test('automatic setup recognizes first and fills the live settings from the current report and real dimensions', async t => {
  const f = await fixture(t, 'benchmark'); await configure(f);
  assert.equal(workflowBinding(f.get()).stages.recognition.metadata.model, 'existing::recognition');
  await run(f, 'recognition');
  const recognitionBasis = stageBasis(f.get(), workflowBinding(f.get()).stages.recognition, 'recognition');
  assert.equal((await run(f, 'recon')).status, 'succeeded');
  const doc = f.get(), { settings: actual, stages } = workflowBinding(doc);
  for (const key of ['style', 'transition', 'characterBoard', 'sceneLayout']) assert.equal(actual[key], adaptation.adaptation[key]);
  assert.equal(actual.ratio, '9:16'); assert.deepEqual(actual.autoFields, automaticFields);
  assert.equal(stages.recon.metadata.laoliStageReceipt.basis, stageBasis(doc, stages.recon, 'recon'));
  assert.equal(stageBasis(doc, stages.recognition, 'recognition'), recognitionBasis);
  assert.equal(stages.recon.metadata.laoliStageReceipt.adaptation.sourceResourceId, 'source-a');
  assert.deepEqual(JSON.parse(workflowBinding(doc).controller.metadata.content).ratio, '9:16');
  await run(f, 'recon'); await run(f, 'recognition');
  assert.equal(f.recognitions.length, 1); assert.equal(f.submissions.length, 1);
});

test('a full automatic run pauses at the existing report confirmation and resumes without repeating either model', async t => {
  const f = await fixture(t, 'benchmark'); await configure(f);
  assert.equal((await run(f)).waiting.stage, 'recon');
  await f.configure('approve', { stage: 'recon', stamp: approvalStamp(f.get(), 'recon') });
  assert.equal((await run(f)).waiting.stage, 'roundtable');
  assert.equal(f.recognitions.length, 1); assert.equal(f.submissions.filter(s => s.stage === 'recon').length, 1);
  const script = f.submissions.find(s => s.stage === 'script');
  assert(!script.inputs.some(n => ['recognition', 'recon', 'sourceVideo'].includes(n.metadata.laoliStage)));
  assert(script.inputs.some(n => n.metadata.laoliStage === 'ip'));
  assert(script.inputs.some(n => n.metadata.laoliStage === 'bible'));
  assert(script.inputs.some(n => n.metadata.laoliStage === 'episodes'));
  assert(script.prompt.includes('从新IP、故事圣经和分集规划写本批完整新剧本'));
});

test('fixed fields win, survive source replacement, and automatic fields are cleared before the next recognition', async t => {
  const f = await fixture(t, 'benchmark');
  await f.configure('setup', { autoFields: automaticFields.filter(key => key !== 'style'), style: '用户指定黏土', interaction: 'full' });
  await run(f);
  assert.equal(workflowBinding(f.get()).settings.style, '用户指定黏土');
  f.edit(doc => { workflowBinding(doc).stages.sourceVideo.metadata.storageKey = 'resource:source-b'; });
  await f.runtime.ensureSource(await f.runtime.read());
  let binding = workflowBinding(f.get());
  assert.equal(binding.settings.style, '用户指定黏土'); assert.equal(binding.settings.ratio, undefined);
  assert.equal(binding.stages.recon.metadata.laoliStageReceipt, undefined);
  await run(f, 'recognition'); await run(f, 'recon');
  binding = workflowBinding(f.get());
  assert.equal(binding.settings.style, '用户指定黏土'); assert.equal(binding.settings.ratio, '9:16');
  assert.equal(binding.stages.recon.metadata.laoliStageReceipt.adaptation.sourceResourceId, 'source-b');
});

test('changing a fixed preference re-adapts the report without rerunning MiMo', async t => {
  const f = await fixture(t, 'benchmark'); await configure(f); await run(f);
  await f.configure('setup', { autoFields: automaticFields.filter(key => key !== 'style'), style: '赛璐璐', interaction: 'full' });
  await run(f);
  assert.equal(workflowBinding(f.get()).settings.style, '赛璐璐');
  assert.equal(f.recognitions.length, 1); assert.equal(f.submissions.filter(s => s.stage === 'recon').length, 2);
});

test('manual setup retains every existing choice and cannot be overwritten by report recommendations', async t => {
  const f = await fixture(t, 'benchmark'); await f.configure('setup', settings); await run(f);
  const actual = workflowBinding(f.get()).settings;
  for (const key of Object.keys(settings)) assert.equal(actual[key], settings[key]);
  assert.deepEqual(actual.autoFields, []);
});

test('editing a completed report applies its current content without another paid task', async t => {
  const f = await fixture(t, 'benchmark'); await configure(f); await run(f);
  const updated = structuredClone(adaptation); updated.adaptation.style = '编辑后的原片画风';
  f.edit(doc => { workflowBinding(doc).stages.recon.metadata.content = JSON.stringify(updated); });
  assert.throws(() => validateStageInputs(f.get(), 'script'), /自动适配/);
  await run(f, 'recon');
  assert.equal(workflowBinding(f.get()).settings.style, '编辑后的原片画风');
  assert.equal(f.submissions.length, 1); assert.equal(f.recognitions.length, 1);
});

for (const dimensions of [{ width: 1440, height: 1080 }, { width: 1024, height: 1024 }]) test(`source dimensions ${dimensions.width}x${dimensions.height} determine the exact frame`, async t => {
  const f = await fixture(t, 'benchmark', { dimensions }); await configure(f); await run(f);
  assert.equal(workflowBinding(f.get()).settings.ratio, sourceRatio(dimensions));
});

test('changing the source while the report runs cannot write old automatic values to the new source', async t => {
  let f;
  f = await fixture(t, 'benchmark', { result: record => {
    if (record.stage === 'recon') f.edit(doc => { workflowBinding(doc).stages.sourceVideo.metadata.storageKey = 'resource:replacement'; });
  } });
  await configure(f); await assert.rejects(run(f), /输入或节点规则已变化/);
  const binding = workflowBinding(f.get());
  assert.equal(binding.settings.style, undefined); assert.equal(binding.stages.recon.metadata.laoliStageReceipt, undefined);
});

test('editing a manual preference during generation keeps the edit and blocks stale automatic writeback', async t => {
  let f;
  f = await fixture(t, 'benchmark', { result: record => {
    if (record.stage === 'recon') f.edit(doc => {
      const binding = workflowBinding(doc); binding.settings.style = '运行中修改';
      binding.settings.autoFields = automaticFields.filter(key => key !== 'style');
    });
  } });
  await configure(f); await assert.rejects(run(f), /输入或节点规则已变化/);
  assert.equal(workflowBinding(f.get()).settings.style, '运行中修改');
});

test('invalid or invented report evidence cannot populate configuration or unlock production', async t => {
  for (const content of ['不是JSON', JSON.stringify({ ...adaptation, evidence: [] }), JSON.stringify({ ...adaptation, evidence: [{ shotIndex: 9, observation: '不存在的镜号' }] })]) {
    const f = await fixture(t, 'benchmark', { result: record => record.stage === 'recon' ? { content } : undefined });
    await configure(f); await assert.rejects(run(f), /JSON|适配/);
    const binding = workflowBinding(f.get());
    assert.equal(binding.settings.style, undefined);
    assert.throws(() => validateStageInputs(f.get(), 'script'), /自动适配/);
  }
  assert.throws(() => readAdaptation('{"report":3}'), /适配/);
});

test('migration preserves authored rules, upgrades the route once, and leaves other modes unchanged', () => {
  const doc = applyLaoliTemplate({ nodes: [], connections: [] }, 'benchmark');
  const { controller, stages } = workflowBinding(doc);
  controller.metadata.redrawWorkflow.version = 3; delete stages.script.metadata.laoliBenchmarkContract;
  stages.script.metadata.composerContent = '我的规则。\n对标：先确认情报，再原创开发，禁止照抄。';
  const next = applyLaoliTemplate(doc, 'benchmark');
  const prompt = workflowBinding(next).stages.script.metadata.composerContent;
  assert(prompt.includes('我的规则。')); assert(prompt.includes('再原创开发'));
  assert.equal(prompt.split('【当前对标模式执行规则】').length, 2);
  assert.deepEqual(applyLaoliTemplate(next, 'benchmark'), next);
  for (const mode of ['original', 'adaptation', 'hotspot']) {
    const profile = laoliProfile(mode);
    assert(!profile.stages.find(s => s.key === 'script').inputs.includes('recognition'));
  }
});
