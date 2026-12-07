import { hash } from './shared.mjs';
import { workflowBinding } from './model.mjs';
import { flowFault } from './faults.mjs';

// The segmented script owns content. A segment video may only carry the prompt the program built
// from the current script; a stale or hand-edited draft is never submitted automatically.
export function assertVideoDraft(doc, node) {
  const plan = node.metadata?.redrawSegment, script = workflowBinding(doc)?.stages.script?.metadata?.content;
  if (!plan?.scriptHash || !script || plan.scriptHash !== hash(script)) {
    throw flowFault('video-storyboard-changed', '该分镜视频不是按当前分段剧本建立的，停止提交；重新执行「分镜视频」会更新未提交的分段。原任务和已生成视频保留。');
  }
  const expected = node.metadata.redrawTemplateApplied?.prompt;
  if (!expected || node.metadata.composerContent !== expected || node.metadata.prompt !== expected) {
    throw flowFault('video-storyboard-changed', '分镜视频提示词被单独改写，停止自动提交；请在分段剧本中修改后重新执行。');
  }
}
