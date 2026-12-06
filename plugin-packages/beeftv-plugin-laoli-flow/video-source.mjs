import { hash } from '../beeftv-plugin-redraw-flow/shared.mjs';
import { flowFault } from '../beeftv-plugin-redraw-flow/faults.mjs';
import { readFeed, readAssets } from './contracts.mjs';

export function unitVideoPrompt(unit, assetIds, assets) {
  const selected = new Set(assetIds), omitted = unit.assetIds.filter(id => !selected.has(id));
  return [unit.prompt, '【实际参考图片顺序】\n' + assetIds.map((id, i) => `参考${i + 1}：${assets.find(a => a.id === id).name}（${id}）`
    + (unit.referenceUsage?.[id] ? `；用途：${unit.referenceUsage[id]}` : '')).join('\n'),
    omitted.length ? '【道具参考精简】\n仅省略道具图片引用：' + omitted.join('、') + '。这些物件、动作、台词及声音仍严格按本段正文生成；人物与场景参考保留。' : ''].filter(Boolean).join('\n\n');
}

// Cleaned feed is a frozen upstream deliverable, not another rewrite at submit.
// Keep its exact source identity and validate it against the current storyboard.
export function assertLaoliVideoSource(doc, node) {
  const plan = node.metadata.videoSegmentPlan, origin = plan.laoliFeedSource;
  const storyboard = doc.nodes.find(n => n.id === plan.sourceV8NodeId);
  const feed = doc.nodes.find(n => n.id === origin?.nodeId), assets = doc.nodes.find(n => n.id === origin?.assetsNodeId);
  try {
    if (feed?.metadata?.laoliStage !== 'feed' || assets?.metadata?.laoliStage !== 'assets'
      || origin.contentHash !== hash(feed.metadata.content) || origin.assetsSourceHash !== hash(assets.metadata.content)) throw new Error('source changed');
    const unit = readFeed(feed.metadata.content, storyboard.metadata.content, assets.metadata.content).find(u => u.id === origin.unitId);
    const selected = plan.referenceAssetIds, catalogue = readAssets(assets.metadata.content);
    if (!unit || JSON.stringify(unit.shotIds) !== JSON.stringify(plan.internalShotIds)
      || unit.prompt !== plan.videoMotionPrompt || unit.seconds !== plan.durationSeconds || unit.seconds !== Number(node.metadata.seconds)
      || JSON.stringify(unit.voiceRoles) !== JSON.stringify(node.metadata.laoliVoiceRoles)
      || !Array.isArray(selected) || selected.some(id => !unit.assetIds.includes(id))
      || unit.assetIds.some(id => !selected.includes(id) && catalogue.find(a => a.id === id)?.kind !== 'prop')
      || node.metadata.autoBatchDraft?.prompt !== unitVideoPrompt(unit, selected, catalogue)) throw new Error('unit changed');
  } catch {
    throw flowFault('video-storyboard-changed', '投喂稿、分镜或资产来源已变化，或视频草稿没有完整沿用当前投喂单元；请在上游修正后重新建立未提交草稿。原任务保留。');
  }
}
