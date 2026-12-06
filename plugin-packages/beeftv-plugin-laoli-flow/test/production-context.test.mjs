import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, assets, shots, feed } from './fixture.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { stageBasis } from '../state.mjs';
import { refreshProductionContext, productionContext } from '../production-context.mjs';
import { upgradeQcContract, upgradeTruncatedMethodPrompt } from '../prompt-upgrade.mjs';
import { qcOutputContract } from '../prompts.mjs';
import { methodPrompts } from '../method.mjs';
import { applyLaoliTemplate } from '../template.mjs';

test('the real text submission receives current model limits, completed assets and actual structure checks', async t => {
  const f = await fixture(t);
  f.edit(doc => {
    const { controller, stages } = workflowBinding(doc);
    controller.metadata.redrawWorkflow.executionId = 'current';
    stages.assets.metadata.content = JSON.stringify(assets);
    stages.storyboard.metadata.content = JSON.stringify(shots);
    stages.feed.metadata.content = JSON.stringify(feed);
    stages.qc.metadata.composerContent = '保留本画布自己的质检要求';
    doc.nodes.push({ id: 'completed-character', type: 'image', metadata: {
      storageKey: 'resource:character', taskId: 'original-image-task', taskOutcome: { phase: 'ready' },
      laoliAsset: { id: 'C01' }, redrawOutput: { controllerNodeId: controller.id, executionId: 'current', stage: 'assetImages' } } });
  });
  await f.runtime.execute('qc', { receiptId: 'review', attempt: 0 });
  const submitted = f.submissions[0], node = workflowBinding(f.get()).stages.qc;
  assert.equal(submitted.prompt, node.metadata.composerContent);
  assert(submitted.prompt.startsWith('保留本画布自己的质检要求'));
  const context = await productionContext(f.runtime, f.get(), 'qc');
  assert.equal(context.capability.duration.max, 30);
  assert.deepEqual(context.assets.map(a => [a.id, a.ready]), [['C01', true], ['E01', false]]);
  assert.deepEqual(context.structureChecks.map(c => [c.check, c.passed]), [['readShots', true], ['readFeed', true]]);
  assert.equal(context.units[0].seconds, 5);
  assert.equal(context.units[0].requestedImageCount, 2);
  assert.equal(context.units[0].referenceImageCount, 2);
  assert.equal(context.structureChecks[0].dialogueEntries, 1);
  assert.equal(context.model, 'test::video');
  const before = f.get();
  await refreshProductionContext(f.runtime, 'qc');
  assert.deepEqual(f.get(), before, 'refreshing unchanged facts does not write or duplicate the rule');
  assert.equal(f.submissions.length, 1);
});

test('changing video settings invalidates production work without invalidating creative or source approvals', async t => {
  const f = await fixture(t);
  const before = f.get(), initial = workflowBinding(before).stages;
  f.edit(doc => { workflowBinding(doc).stages.video.metadata.model = 'another::video'; });
  const after = f.get(), changed = workflowBinding(after).stages;
  for (const stage of ['decision', 'storyboard', 'feed', 'qc']) {
    assert.notEqual(stageBasis(before, initial[stage], stage), stageBasis(after, changed[stage], stage));
  }
  for (const stage of ['source', 'script', 'roundtable', 'assets', 'assetImages']) {
    assert.equal(stageBasis(before, initial[stage], stage), stageBasis(after, changed[stage], stage));
  }
});

test('malformed delivery cannot gain a fabricated structure pass or reach another paid review', async t => {
  const f = await fixture(t);
  f.edit(doc => {
    const { stages } = workflowBinding(doc);
    stages.assets.metadata.content = JSON.stringify(assets);
    stages.storyboard.metadata.content = JSON.stringify(shots);
    stages.feed.metadata.content = JSON.stringify({ units: [{ ...feed.units[0], prompt: '遗漏台词' }] });
  });
  await assert.rejects(f.runtime.execute('qc', { receiptId: 'bad', attempt: 0 }), /没有逐字包含/);
  assert.equal(f.submissions.length, 0);
});

test('QC contract upgrades keep authored requirements and remain idempotent', () => {
  const prompt = '【BeefTV节点适配，以下合同优先】\n我的要求\n【出稿质检交接规则】旧合同【出稿质检交接规则结束】\n末尾要求';
  const updated = upgradeQcContract(prompt, qcOutputContract);
  assert(updated.includes('我的要求') && updated.includes('末尾要求'));
  assert(updated.includes(qcOutputContract));
  assert.equal(upgradeQcContract(updated, qcOutputContract), updated);
  assert.equal(upgradeQcContract('完整自写要求', qcOutputContract), '完整自写要求');
});

test('a truncated generated QC rule recovers the complete method and JSON contract without changing authored rules or output', async t => {
  const f = await fixture(t), prompts = await methodPrompts('original');
  const truncated = prompts.qc.slice(0, 40000);
  const facts = '\n\n【软件当前制作事实】原有事实【软件当前制作事实结束】';
  f.edit(doc => {
    const qc = workflowBinding(doc).stages.qc;
    qc.metadata.composerContent = truncated + facts;
    qc.metadata.prompt = '用户独立编写的规则';
    qc.metadata.content = '原报告保留';
    qc.metadata.taskId = 'original-review';
  });
  const upgraded = applyLaoliTemplate(f.get(), 'original', { prompts });
  const qc = workflowBinding(upgraded).stages.qc;
  assert(qc.metadata.composerContent.includes(qcOutputContract));
  assert(qc.metadata.composerContent.includes('【本节点原方法细则结束】'));
  assert(qc.metadata.composerContent.includes(facts));
  assert.equal(qc.metadata.prompt, '用户独立编写的规则');
  assert.equal(qc.metadata.content, '原报告保留');
  assert.equal(qc.metadata.taskId, 'original-review');
  assert.equal(upgradeTruncatedMethodPrompt(truncated + '\n自写要求', prompts.qc), truncated + '\n自写要求');
  assert.equal(upgradeTruncatedMethodPrompt(qc.metadata.composerContent, prompts.qc), qc.metadata.composerContent);
});
