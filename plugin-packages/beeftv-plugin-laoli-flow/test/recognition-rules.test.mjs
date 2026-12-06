import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture.mjs';
import { applyLaoliTemplate } from '../template.mjs';
import { stagePrompt } from '../prompts.mjs';
import { benchmarkRecognitionRule } from '../benchmark-prompts.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';

test('loading expands the legacy recognition summary into the complete rule without regenerating results', async t => {
  const f = await fixture(t, 'benchmark');
  f.edit(doc => {
    const node = workflowBinding(doc).stages.recognition;
    const legacy = stagePrompt('recognition', 'benchmark') + '\n\n' + benchmarkRecognitionRule;
    Object.assign(node.metadata, { prompt: legacy, composerContent: legacy + '\n用户补充：保留停顿。',
      content: '已经识别的完整内容', taskId: 'existing-task', taskOutcome: { phase: 'ready' } });
    node.position = { x: 13, y: 29 };
  });
  await f.runtime.load(await f.runtime.read());
  const doc = f.get(), node = workflowBinding(doc).stages.recognition;
  assert.equal(node.metadata.prompt, '完整原声、台词及时间码，忠于当前视频\n\n' + benchmarkRecognitionRule);
  assert.equal(node.metadata.composerContent, node.metadata.prompt + '\n用户补充：保留停顿。');
  assert.equal(node.metadata.content, '已经识别的完整内容');
  assert.equal(node.metadata.taskId, 'existing-task');
  assert.deepEqual(node.position, { x: 13, y: 29 });
  assert.equal(f.recognitions.length, 0);
  assert.equal(f.submissions.length, 0);
  await f.runtime.load(await f.runtime.read());
  assert.deepEqual(workflowBinding(f.get()).stages.recognition, node);
});

test('recognition defaults do not overwrite either independently authored prompt field', () => {
  const doc = applyLaoliTemplate({ id: 'custom-rules', nodes: [], connections: [] }, 'benchmark');
  const node = workflowBinding(doc).stages.recognition;
  node.metadata.prompt = '自写提交规则';
  node.metadata.composerContent = '自写编辑规则';
  const updated = workflowBinding(applyLaoliTemplate(doc, 'benchmark', { prompts: { recognition: '完整默认规则' } })).stages.recognition;
  assert.equal(updated.metadata.prompt, node.metadata.prompt);
  assert.equal(updated.metadata.composerContent, node.metadata.composerContent);
});
