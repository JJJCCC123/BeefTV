// Scene derivatives are planned upstream. Never silently discard them while
// translating that plan into upload slots, or guess their per-unit placement.
export function assertSceneReferenceCoverage(units, assets, handoff) {
  const used = new Set(units.flatMap(unit => unit.assetIds));
  const scenes = assets.filter(asset => asset.kind === 'scene');
  const relevant = new Set(scenes.filter(asset => used.has(asset.id)).map(asset => asset.id));
  let previousSize;
  do {
    previousSize = relevant.size;
    for (const asset of scenes) if (asset.dependsOn.some(id => relevant.has(id))) relevant.add(asset.id);
  } while (previousSize !== relevant.size);

  const exemptions = handoff?.sceneReferenceExemptions ?? [];
  if (!Array.isArray(exemptions) || exemptions.some(item => !item || !relevant.has(item.assetId)
    || typeof item.reason !== 'string' || !item.reason.trim())
    || new Set(exemptions.map(item => item.assetId)).size !== exemptions.length) {
    throw new Error('场景参考豁免须逐项列出当前场景资产编号和不挂载的具体原因');
  }
  const exempt = new Set(exemptions.map(item => item.assetId));
  const missing = scenes.filter(asset => relevant.has(asset.id) && !used.has(asset.id) && !exempt.has(asset.id));
  if (missing.length) throw new Error('投喂稿遗漏已规划的场景派生参考：'
    + missing.map(asset => `${asset.id}（${asset.name}）`).join('、')
    + '。请在适用单元的assetIds中挂载并说明用途；确实仅用于上游制作的，在handoff.sceneReferenceExemptions中记录具体原因。');
}
