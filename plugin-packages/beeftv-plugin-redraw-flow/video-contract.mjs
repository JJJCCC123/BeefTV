import { hash } from './shared.mjs';
import { flowFault } from './faults.mjs';
import { readShots } from '../beeftv-plugin-laoli-flow/contracts.mjs';
import { assertLaoliVideoSource } from '../beeftv-plugin-laoli-flow/video-source.mjs';

// The storyboard owns content. Matching and generation may only map assets and
// carry complete original shots; they cannot author a different performance.
export function assertVideoDraft(doc, node) {
  const plan = node.metadata?.videoSegmentPlan;
  const source = doc.nodes.find(n => n.id === plan?.sourceV8NodeId);
  if (!plan?.sourceShots?.length || !source?.metadata?.content || plan.storyboardSourceHash !== hash(source.metadata.content)) {
    throw flowFault('video-storyboard-changed', '该草稿缺少当前分镜原文校验，或分镜已变化；请从当前分镜重新建立未提交草稿。原任务和已生成视频保留。');
  }
  const laoli = source.metadata.laoliStage === 'storyboard';
  if (plan.sourceShots.map(s => s.id).join('|') !== plan.internalShotIds?.join('|')
    || plan.sourceShots.some(shot => typeof shot.text !== 'string' || !shot.text.trim() || !(source.metadata.laoliStage === 'storyboard'
      ? readShots(source.metadata.content).some(item => item.id === shot.id && item.text === shot.text) : source.metadata.content.includes(shot.text))
      || !laoli && plan.videoMotionPrompt?.split(shot.text).length !== 2)) {
    throw flowFault('video-storyboard-changed', '视频草稿没有完整沿用对应分镜正文，停止提交；不能在匹配或拆段时重写镜头。');
  }
  if (laoli) assertLaoliVideoSource(doc, node);
  const expected = node.metadata.redrawTemplateApplied?.prompt || node.metadata.autoBatchDraft?.prompt;
  if (!expected || node.metadata.composerContent !== expected || node.metadata.prompt !== expected) {
    throw flowFault('video-storyboard-changed', '视频草稿被单独改写，停止自动提交；请在上游分镜节点确认内容后重新建立草稿。');
  }
}
