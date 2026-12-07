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

test('the script keeps every upstream line verbatim, follows the length setting, and reads recognition when rewrite is off', () => {
  const good = script(['| 0—4 | 女孩推门 | **女孩（内心OS）：** 他是谁？ | 眉头一紧 |', '| 4—8 | 女孩停住 | **女孩：** 叔叔，你找谁？ | 声音发细 |']);
  validateTextOutput(fixture({ scriptText: good }), 'script');
  const changed = good.replace('叔叔，你找谁？', '叔叔你是谁？');
  assert.throws(() => validateTextOutput(fixture({ scriptText: changed }), 'script'), error => error.problems.some(p => /台词与上游原声文案不一致/.test(p)));
  const tooLong = fixture({ scriptText: good, check: { sourceSeconds: 8, minSegmentSeconds: 2, maxSegmentSeconds: 5 } });
  assert.throws(() => validateTextOutput(tooLong, 'script'), error => error.problems.some(p => /超过单段上限 5 秒/.test(p)));
  const off = configureStoryRewrite(fixture({ rewrite: '## 原声文案\n1. 别人（现场对白）：完全不同\n', scriptText: good }), workflowBinding(fixture()), false);
  validateTextOutput(off, 'script');
  assert.throws(() => validateTextOutput(fixture({ scriptText: '我需要更多信息才能写剧本' }), 'script'), error => error.problems.some(p => /没有找到/.test(p)));
});

test('instructions carry the rewrite mode, dialogue limits, segment range and the capped model maximum', () => {
  const doc = fixture(), binding = workflowBinding(doc);
  binding.controller.metadata.pluginData = { redrawMode: { rewriteMode: 'light', segmentLength: { preset: 'perCall' } } };
  const rewrite = storyPlan(doc, workflowBinding(doc), 'rewrite');
  assert.match(rewrite.instruction, /本次改写方式：轻度改写/);
  assert.match(rewrite.instruction, /原片时长 8 秒，原声 2 句/);
  assert.deepEqual(rewrite.check, { sourceSeconds: 8 });
  // The light rewrite carries the tested writing rules after the limits; the bold rewrite has none yet.
  assert.match(rewrite.instruction, /拍进和原片相近的时长。\n\n写法要求（/);
  assert.match(rewrite.instruction, /10\. 一条一个事件/);
  binding.controller.metadata.pluginData.redrawMode.rewriteMode = 'bold';
  const bold = storyPlan(doc, workflowBinding(doc), 'rewrite');
  assert.match(bold.instruction, /本次改写方式：激进改写/);
  assert.doesNotMatch(bold.instruction, /写法要求/);
  binding.controller.metadata.pluginData.redrawMode.rewriteMode = 'light';
  const plan = storyPlan(doc, workflowBinding(doc), 'script', { videoMaxSeconds: 15 });
  assert.match(plan.instruction, /每段 12—12 秒（所选视频模型最长 15 秒，扣除 3 秒收尾后每段最长 12 秒）/);
  assert.match(plan.instruction, /上游原声文案共 2 句/);
  // The script follows the source's own shots, and on-camera speakers open the segment in frame.
  assert.match(plan.instruction, /画面照原片：上游的「## 原片镜头」和每句台词标的原片秒数是原片怎么拍的/);
  assert.match(plan.instruction, /本段当面说话的人（内心OS、电话、旁白、画外除外）开场就要在关键帧里/);
  assert.deepEqual(plan.check, { sourceSeconds: 8, minSegmentSeconds: 12, maxSegmentSeconds: 12 });
  assert.match(plan.instruction, /总时长以 8 秒为目标/);
  // Without a rewrite the original lines are kept verbatim and the film length follows them.
  const verbatimDoc = configureStoryRewrite(doc, workflowBinding(doc), false);
  const verbatim = storyPlan(verbatimDoc, workflowBinding(verbatimDoc), 'script', { videoMaxSeconds: 15 });
  assert.match(verbatim.instruction, /本次不改写，原片台词逐字照用，总时长按台词需要来/);
  assert.match(verbatim.instruction, /关键帧是本段第一秒的画面，只写镜头里看得见的人和物/);
  assert.equal(verbatim.check.verbatimSource, true);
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
