import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, settings } from './fixture.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { executeWorkflow } from '../../beeftv-plugin-redraw-flow/runner-core.mjs';
import { applyLaoliTemplate } from '../template.mjs';
import { approvalStamp, validateStageInputs } from '../state.mjs';
import { scriptRevisionContract } from '../prompts.mjs';
import { upgradeMethodDetail, upgradeFeedContract } from '../prompt-upgrade.mjs';
import { feedOutputContract } from '../prompts.mjs';
import { methodPrompts } from '../method.mjs';

const run = f => executeWorkflow({ canvasId: f.get().id, action: 'run', operationId: crypto.randomUUID() }, f.runtime);

async function finish(f) {
  for (const stage of ['roundtable', 'assets', 'assetImages']) {
    const result = await run(f);
    assert.equal(result.waiting?.stage, stage);
    await f.configure('approve', { stage, stamp: approvalStamp(f.get(), stage) });
  }
  assert.equal((await run(f)).status, 'succeeded');
}

test('production submissions receive complete canon, episode relationships and audit materials', async t => {
  const f = await fixture(t);
  await f.configure('setup', settings);
  await f.configure('source', { content: '小明回家，原有关系和世界规则须逐阶段传递。' });
  await finish(f);
  const stages = workflowBinding(f.get()).stages;
  for (const [stage, expected] of Object.entries({
    assets: ['ip', 'bible', 'episodes'],
    decision: ['bible', 'episodes'],
    storyboard: ['bible', 'episodes', 'assets', 'decision'],
    qc: ['bible', 'episodes', 'assets', 'decision'],
  })) {
    const submitted = f.submissions.find(item => item.stage === stage);
    assert(submitted, `${stage} must execute`);
    for (const key of expected) {
      const input = submitted.inputs.find(node => node.id === stages[key].id);
      assert(input, `${stage} must receive ${key}`);
      assert.equal(input.metadata.content, stages[key].metadata.content);
    }
  }
  const doc = f.get();
  doc.connections = doc.connections.filter(edge => !(edge.fromNodeId === stages.bible.id && edge.toNodeId === stages.assets.id));
  assert.throws(() => validateStageInputs(doc, 'assets'), /请连接「故事圣经」/);
});

test('existing templates gain missing handoffs while preserving edited rules and deliberate disconnections', () => {
  const original = applyLaoliTemplate({ id: 'handoff-upgrade', nodes: [], connections: [] }, 'original');
  const binding = workflowBinding(original);
  const topology = JSON.parse(binding.controller.metadata.redrawWorkflow.topology);
  const added = new Map([
    ['assets', ['bible', 'episodes']], ['decision', ['bible', 'episodes']],
    ['storyboard', ['bible', 'episodes']], ['qc', ['assets', 'decision', 'bible', 'episodes']],
  ]);
  for (const [stage, inputs] of topology) {
    const removed = added.get(stage) || [];
    const retained = inputs.filter(key => !removed.includes(key));
    topology.find(item => item[0] === stage)[1] = retained;
    original.connections = original.connections.filter(edge => !(edge.toNodeId === binding.stages[stage].id
      && removed.some(key => edge.fromNodeId === binding.stages[key].id)));
  }
  binding.controller.metadata.redrawWorkflow.topology = JSON.stringify(topology);
  binding.stages.assets.metadata.composerContent = '本画布自写资产规则';
  original.connections = original.connections.filter(edge => !(edge.fromNodeId === binding.stages.script.id && edge.toNodeId === binding.stages.assets.id));
  const upgraded = applyLaoliTemplate(original, 'original');
  const hasInput = key => upgraded.connections.some(edge => edge.fromNodeId === binding.stages[key].id && edge.toNodeId === binding.stages.assets.id);
  assert(hasInput('bible'));
  assert(hasInput('episodes'));
  assert.equal(hasInput('script'), false);
  assert.equal(workflowBinding(upgraded).stages.assets.metadata.composerContent, '本画布自写资产规则');
});

test('finished-script adaptation executes without nonexistent IP, canon or episode dependencies', async t => {
  const f = await fixture(t, 'adaptation');
  await f.configure('setup', { ...settings, sourceType: 'script' });
  await f.configure('source', { content: '第1集。小明回家。小明：“我回来了。”' });
  await finish(f);
  assert.equal(f.submissions.some(item => ['ip', 'bible', 'episodes'].includes(item.stage)), false);
  assert(f.submissions.some(item => item.stage === 'qc'));
});

test('script revision rules upgrade only their app-owned section and keep full custom replacements', () => {
  const doc = applyLaoliTemplate({ id: 'revision-rules', nodes: [], connections: [] }, 'benchmark');
  const script = workflowBinding(doc).stages.script;
  script.metadata.prompt = '【BeefTV节点适配，以下合同优先】\n用户保留的要求\n【剧本返修交接规则】旧返修合同【剧本返修交接规则结束】\n用户末尾要求';
  script.metadata.composerContent = '本画布完全自写的规则';
  const upgraded = applyLaoliTemplate(doc, 'benchmark');
  const current = workflowBinding(upgraded).stages.script;
  assert(current.metadata.prompt.includes(scriptRevisionContract));
  assert(current.metadata.prompt.includes('用户保留的要求'));
  assert(current.metadata.prompt.includes('用户末尾要求'));
  assert(!current.metadata.prompt.includes('旧返修合同'));
  assert.equal(current.metadata.composerContent, '本画布完全自写的规则');
  assert.deepEqual(applyLaoliTemplate(upgraded, 'benchmark'), upgraded);
});

test('method references refresh their owned block even after a previous version was loaded', async () => {
  const prompts = await methodPrompts('benchmark');
  const doc = applyLaoliTemplate({ id: 'method-refresh', nodes: [], connections: [] }, 'benchmark', { prompts });
  const stages = workflowBinding(doc).stages;
  for (const stage of ['assets', 'decision', 'storyboard', 'feed', 'qc']) {
    assert(prompts[stage].includes('【原文来源：'));
    assert(stages[stage].metadata.composerContent.includes('【本节点原方法细则】'));
  }
  const detail = '【本节点原方法细则】新版完整模板【本节点原方法细则结束】';
  const before = '用户前置要求\n【本节点原方法细则】旧模板【本节点原方法细则结束】\n用户后置要求';
  const updated = upgradeMethodDetail(before, detail);
  assert.equal(updated, '用户前置要求\n' + detail + '\n用户后置要求');
  assert.equal(upgradeMethodDetail(updated, detail), updated);
  assert.equal(upgradeMethodDetail('完整自写规则', detail), '完整自写规则');
  assert.deepEqual(applyLaoliTemplate(doc, 'benchmark', { prompts }), doc);
});

test('feed contract upgrades owned rules without changing independent user replacements', () => {
  const before = '【BeefTV节点适配，以下合同优先】\n用户补充\n将导演分镜组装为实际视频投喂单元。旧合同要求完整shot.text。\n不丢掉独立的台词、声音续行。\n尾部要求';
  const updated = upgradeFeedContract(before, feedOutputContract);
  assert(updated.includes('用户补充'));
  assert(updated.includes('尾部要求'));
  assert(!updated.includes('旧合同要求'));
  assert(updated.includes(feedOutputContract));
  assert.equal(upgradeFeedContract(updated, feedOutputContract), updated);
  assert.equal(upgradeFeedContract('本画布自写投喂规则', feedOutputContract), '本画布自写投喂规则');
});
