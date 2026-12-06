import { workflowBinding } from '../beeftv-plugin-redraw-flow/model.mjs';
import { readVideoCapability } from '../beeftv-plugin-redraw-flow/video-parameters.mjs';
import { createAppH3 } from '../beeftv-plugin-redraw-flow/runtime-h3.mjs';
import { readAssets, readShots, readFeed } from './contracts.mjs';
import { assetOutputs } from './images.mjs';
import { productionContextStages } from './production-settings.mjs';

const block = /【软件当前制作事实】[\s\S]*?【软件当前制作事实结束】/g;

export function withProductionContext(prompt, context) {
  return String(prompt || '').replace(block, '').trimEnd() + '\n\n【软件当前制作事实】\n'
    + JSON.stringify(context, null, 2) + '\n以上为当前画布及服务端能力的快照，优先于上游旧稿中的“待生成”或手册示例参数。'
    + 'ready仅表示资源已取回，不代表看图、试听、桌读或成片验收通过；不得伪造这些检查。\n【软件当前制作事实结束】';
}

export async function productionContext(runtime, doc, stage) {
  const { stages, settings } = workflowBinding(doc), video = stages.video;
  const app = video.metadata.model?.startsWith('app-h3::') ? await createAppH3(runtime, video) : null;
  const capability = await readVideoCapability(runtime, video, app?.catalog);
  const context = { model: video.metadata.model, ratio: video.metadata.size || settings.ratio || capability.defaultRatio,
    resolution: video.metadata.vquality || capability.defaultResolution, transition: settings.transition,
    capability, assets: [], structureChecks: [] };
  if (stages.assets.metadata.content?.trim()) {
    const assets = readAssets(stages.assets.metadata.content), outputs = assetOutputs(doc);
    context.assets = assets.map(asset => ({ id: asset.id, kind: asset.kind,
      ready: outputs.some(n => n.metadata.laoliAsset?.id === asset.id && n.metadata.storageKey?.startsWith('resource:')
        && (!n.metadata.taskId || n.metadata.taskOutcome?.phase === 'ready')) }));
  }
  if (['feed', 'qc'].includes(stage)) {
    const shots = readShots(stages.storyboard.metadata.content);
    context.structureChecks.push({ check: 'readShots', passed: true, shots: shots.length,
      seconds: shots.reduce((sum, shot) => sum + shot.seconds, 0),
      dialogueEntries: shots.reduce((sum, shot) => sum + shot.dialogue.length, 0) });
  }
  if (stage === 'qc') {
    const units = readFeed(stages.feed.metadata.content, stages.storyboard.metadata.content, stages.assets.metadata.content);
    const assets = new Map(readAssets(stages.assets.metadata.content).map(a => [a.id, a]));
    context.structureChecks.push({ check: 'readFeed', passed: true,
      scope: 'JSON、镜号及顺序、台词与声音逐字覆盖、资产编号、分镜与单元时长求和；不等于自然语速或画面验收' });
    context.units = [];
    for (const unit of units) {
      const selected = await runtime.fitVideoReferences(unit.assetIds, capability.references.maxImages, assets);
      context.units.push({ id: unit.id, seconds: unit.seconds, requestedImageCount: unit.assetIds.length,
        referenceImageCount: selected.length, referenceAssetIds: selected,
        omittedPropAssetIds: unit.assetIds.filter(id => !selected.includes(id)) });
    }
    context.externalMachineCheck = '本软件未执行原方法手册中的gate_check.py或validate_prompt.py；不能宣称其检查码通过。实际执行范围见structureChecks。';
  }
  return context;
}

export async function refreshProductionContext(runtime, stage) {
  if (!productionContextStages.includes(stage)) return;
  const doc = await runtime.read(), node = workflowBinding(doc).stages[stage];
  const context = await productionContext(runtime, doc, stage);
  const fields = ['prompt', 'composerContent'];
  if (fields.every(field => withProductionContext(node.metadata[field], context) === node.metadata[field])) return;
  await runtime.updateDocument(current => {
    const live = workflowBinding(current).stages[stage];
    if (live.id !== node.id || current.revision !== doc.revision) throw Object.assign(new Error('制作事实读取期间画布已变化，请重读后继续'), { retryable: true });
    const next = structuredClone(current), target = next.nodes.find(n => n.id === live.id);
    for (const field of fields) target.metadata[field] = withProductionContext(live.metadata[field], context);
    return next;
  });
}
