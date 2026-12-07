import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTextOutput } from '../text-validation.mjs';
import { workflowBinding } from '../model.mjs';
import { repairInstruction, storyPlan } from '../story-instruction.mjs';
import { configureStoryRewrite } from '../story-routing.mjs';

const recognition = '## 人物\n- 女孩\n\n## 原声文案\n1. 女孩（内心OS）：他是谁？\n2. 女孩（现场对白）：叔叔，你找谁？\n\n## 故事事实\n1. 女孩推门。\n';
const script = lines => '## 第01段｜开门｜99秒\n**时间地点：** 傍晚，客厅\n**出场：** 女孩\n**关键帧：** 女孩推门。\n\n'
  + '| 秒 | 画面 | 台词 | 表情 · 语气 · 内心 |\n|---|---|---|---|\n' + lines.join('\n') + '\n';

function fixture({ rewrite = recognition, scriptText = '', check = { sourceSeconds: 8, minSegmentSeconds: 10, maxSegmentSeconds: 15 } } = {}) {
  const doc = { id: 'canvas', connections: [{ fromNodeId: 'source', toNodeId: 'recognition' }, { fromNodeId: 'recognition', toNodeId: 'rewrite' }, { fromNodeId: 'rewrite', toNodeId: 'script' }], nodes: [
    { id: 'source', type: 'video', metadata: { storageKey: 'resource:s', durationMs: 8000 } },
    { id: 'recognition', type: 'text', metadata: { content: recognition, shotAnalysisInput: { durationSeconds: 8 },
      redrawWorkflow: { steps: [{ stage: 'rewrite', nodeId: 'rewrite' }, { stage: 'script', nodeId: 'script' }] } } },
    { id: 'rewrite', type: 'text', metadata: { content: rewrite, storyCheck: { sourceSeconds: 8 } } },
    { id: 'script', type: 'text', metadata: { content: scriptText, storyCheck: check } },
  ] };
  return doc;
}

test('the rewrite must fit the source length at the generator speaking rate', () => {
  validateTextOutput(fixture(), 'rewrite');
  const long = '## 原声文案\n' + Array.from({ length: 6 }, (_, i) => `${i + 1}. 女孩（内心OS）：这一句话写得很长很长很长很长很长`).join('\n');
  assert.throws(() => validateTextOutput(fixture({ rewrite: long }), 'rewrite'), error =>
    /故事改写没有通过检查/.test(error.message) && /按语速估算需要/.test(error.problems[0]));
});

test('the rewrite instruction carries the mode and the dialogue limits, and a repair hands back the problems with the draft', () => {
  const doc = fixture(), binding = workflowBinding(doc);
  binding.controller.metadata.pluginData = { redrawMode: { rewriteMode: 'light', segmentLength: { preset: 'perCall' } } };
  const rewrite = storyPlan(doc, workflowBinding(doc), 'rewrite');
  assert.match(rewrite.instruction, /本次改写方式：轻度改写/);
  assert.match(rewrite.instruction, /原片时长 8 秒，原声 2 句/);
  assert.deepEqual(rewrite.check, { sourceSeconds: 8, lines: 2 });
  // Every line goes back on its source shot, so the rewrite keeps the count and order and only rewords.
  assert.match(rewrite.instruction, /必须还是 2 句，和原片一句对一句/);
  const merged = fixture({ rewrite: '## 原声文案\n1. 女孩（内心OS）：他是谁，找谁？\n' });
  merged.nodes.find(node => node.id === 'rewrite').metadata.storyCheck = rewrite.check;
  assert.throws(() => validateTextOutput(merged, 'rewrite'), error => /改写稿有 1 句台词，原片是 2 句/.test(error.problems[0]));
  // The light rewrite carries the tested writing rules after the limits; the bold rewrite has none yet.
  assert.match(rewrite.instruction, /拍进和原片相近的时长。\n\n写法要求（/);
  assert.match(rewrite.instruction, /10\. 一条一个事件/);
  binding.controller.metadata.pluginData.redrawMode.rewriteMode = 'bold';
  const bold = storyPlan(doc, workflowBinding(doc), 'rewrite');
  assert.match(bold.instruction, /本次改写方式：激进改写/);
  assert.doesNotMatch(bold.instruction, /写法要求/);
  binding.controller.metadata.pluginData.redrawMode.rewriteMode = 'light';
  assert.equal(repairInstruction('原要求', undefined), '原要求');
  const repaired = repairInstruction('原要求', { problems: ['总时长超了'], content: '旧稿正文' });
  assert.match(repaired, /^原要求\n\n上一稿没有通过程序检查，问题如下：\n- 总时长超了\n/);
  assert.match(repaired, /【上一稿】\n旧稿正文$/);
  assert.match(repaired, /交付完整的新稿。台词仍然一字不改。/);
  // The rewrite writes its own lines, so its repair rewords only what was flagged.
  const reworded = repairInstruction('原要求', { problems: ['原声文案第1句用了破折号'], content: '旧稿正文' }, 'rewrite');
  assert.match(reworded, /交付完整的新稿。只改有问题的地方，其他内容不动。\n/);
  assert.doesNotMatch(reworded, /一字不改/);
});
