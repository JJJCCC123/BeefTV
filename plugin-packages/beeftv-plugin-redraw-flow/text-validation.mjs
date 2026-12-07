import { labels, workflowBinding } from './model.mjs';
import { flowFault } from './faults.mjs';
import { storyProblems, storyStages } from './story-instruction.mjs';

export function validateTextOutput(doc, stage) {
  const binding = workflowBinding(doc), node = binding.stages[stage], text = node?.metadata?.content?.trim();
  if (!text) throw flowFault('text-incomplete', '当前步骤没有交付完整文本');
  if (!storyStages.includes(stage)) return;
  const problems = storyProblems(doc, binding, stage);
  if (problems.length) throw Object.assign(flowFault('text-incomplete', `${labels[stage]}没有通过检查：${problems.join('；')}`), { problems });
}
