import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, settings, assets, shots, feed } from './fixture.mjs';
import { applyLaoliTemplate } from '../template.mjs';
import { benchmarkContractVersion } from '../benchmark-prompts.mjs';
import { approvalStamp } from '../state.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { executeWorkflow } from '../../beeftv-plugin-redraw-flow/runner-core.mjs';

const run = f => executeWorkflow({ canvasId: f.get().id, action: 'run', operationId: crypto.randomUUID() }, f.runtime);

test('legacy app contracts migrate without erasing authored instructions, models, outputs or manual edges', () => {
  const doc = applyLaoliTemplate({ nodes: [], connections: [] }, 'benchmark');
  const { stages, controller } = workflowBinding(doc);
  stages.script.metadata.laoliBenchmarkContract = 1;
  stages.script.metadata.composerContent = `用户规则：古装。
对标：默认跟随当前原片，只修改用户指定项。
【当前对标模式执行规则】
本模式默认跟随当前原片：画风、原声台词/歌词均以原片为依据。
开工配置里手动固定的值优先，自动项使用本次原片适配的实际结果。

从直接连接的完整识别记录还原剧本，完整保留逐句台词。
用户追加：结尾有反转。`;
  stages.script.metadata.prompt = stages.script.metadata.composerContent;
  stages.script.metadata.model = 'mine::text'; stages.script.metadata.content = '历史输出';
  const oldTopology = JSON.parse(controller.metadata.redrawWorkflow.topology);
  oldTopology.find(([key]) => key === 'script')[1].push('recognition');
  controller.metadata.redrawWorkflow.topology = JSON.stringify(oldTopology);
  const legacy = { fromNodeId: stages.recognition.id, toNodeId: stages.script.id };
  doc.connections.push({ ...legacy, id: 'laoli-link-obsolete-recognition-script' });
  doc.nodes.push({ id: 'my-reference', type: 'text', metadata: { content: '我的约束' } });
  doc.connections.push({ id: 'my-edge', fromNodeId: 'my-reference', toNodeId: stages.script.id });
  const next = applyLaoliTemplate(doc, 'benchmark'), updated = workflowBinding(next).stages.script;
  assert.equal(updated.metadata.laoliBenchmarkContract, benchmarkContractVersion);
  assert.equal(updated.metadata.model, 'mine::text'); assert.equal(updated.metadata.content, '历史输出');
  assert(updated.metadata.composerContent.includes('用户规则：古装。'));
  assert(updated.metadata.composerContent.includes('用户追加：结尾有反转。'));
  assert(updated.metadata.composerContent.includes('先确认情报，再原创开发'));
  assert(!updated.metadata.composerContent.includes('完整保留逐句台词。'));
  assert(!updated.metadata.composerContent.includes('本模式默认跟随当前原片：'));
  assert(!next.connections.some(e => e.id === 'laoli-link-obsolete-recognition-script'));
  assert(next.connections.some(e => e.id === 'my-edge'));
  assert.deepEqual(applyLaoliTemplate(next, 'benchmark'), next);
});

test('benchmark writes a new script and uses new assets without carrying source video or audio into video tasks', async t => {
  const newLine = '这封信，我们一起打开。';
  const newAssets = structuredClone(assets);
  newAssets.assets[0] = { ...newAssets.assets[0], name: '林岚', role: '林岚', prompt: '林岚，固定人物参考，水墨人物图' };
  const newShots = structuredClone(shots);
  newShots.shots[0] = { ...newShots.shots[0], text: '林岚把信递给同伴，说：“' + newLine + '”', dialogue: [newLine] };
  newShots.shots[1].text = '林岚与同伴一起拆开信封。';
  const newFeed = structuredClone(feed);
  newFeed.units[0].prompt = newShots.shots.map(s => s.text).join('\n');
  newFeed.units[0].voiceRoles = ['林岚'];
  const values = { script: '第1集 林岚递信：“' + newLine + '”', assets: newAssets, storyboard: newShots, feed: newFeed };
  const f = await fixture(t, 'benchmark', { result: record => record.stage in values ? { content: values[record.stage] } : undefined });
  await f.configure('setup', settings);
  f.edit(doc => doc.nodes.push({ id: 'voice-reference', type: 'audio', title: '林岚', metadata: { storageKey: 'resource:explicit-voice' } }));
  await f.configure('attach-references', { kind: 'voices', nodeIds: ['voice-reference'] });
  for (const expected of ['recon', 'roundtable', 'assets', 'assetImages']) {
    const result = await run(f);
    assert.equal(result.waiting.stage, expected);
    await f.configure('approve', { stage: expected, stamp: approvalStamp(f.get(), expected) });
  }
  assert.equal((await run(f)).status, 'succeeded');
  const { stages } = workflowBinding(f.get());
  const recon = f.submissions.find(s => s.stage === 'recon');
  assert(recon.inputs.some(n => n.id === stages.recognition.id));
  const registration = f.submissions.find(s => s.stage === 'registration');
  assert(registration.inputs.some(n => n.id === stages.recon.id));
  assert(registration.prompt.includes('默认当前视频对应本批一支新短片'));
  assert(registration.prompt.includes('只有通过本节点所需确认后才调用本节点'));
  const review = f.submissions.find(s => s.stage === 'roundtable');
  for (const stage of ['script', 'ip', 'bible', 'episodes', 'recon']) assert(review.inputs.some(n => n.id === stages[stage].id));
  assert(review.prompt.includes('EDITOR-01 故事主编（权重 25%）'));
  assert(review.prompt.includes('VIEWER-03 连刷挑剔观众（权重 16%）'));
  assert(review.prompt.includes('本次对应交付物'));
  for (const stage of ['script', 'roundtable', 'assets', 'decision', 'storyboard', 'feed', 'qc']) {
    const task = f.submissions.find(s => s.stage === stage);
    assert(!task.inputs.some(n => [stages.recognition.id, stages.sourceVideo.id].includes(n.id)), stage);
  }
  const videos = f.submissions.filter(s => s.kind === 'video');
  assert.equal(videos.length, 1);
  assert(videos[0].prompt.includes(newLine)); assert(!videos[0].prompt.includes('我回来了'));
  assert(videos[0].references.includes('voice-reference'));
  assert(!videos[0].references.includes(stages.sourceVideo.id));
  assert(!videos[0].inputs.some(n => n.metadata.storageKey === 'resource:source-a'));
  const images = f.submissions.filter(s => s.kind === 'image');
  assert(images.some(s => s.prompt.includes('林岚')));
  assert(videos[0].references.some(id => images.some(s => s.nodeId === id)));
  assert.equal(f.recognitions.length, 1);
});
