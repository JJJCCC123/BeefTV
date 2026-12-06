import { workflowBinding, nodeConfiguration } from '../beeftv-plugin-redraw-flow/model.mjs';
import { hash } from '../beeftv-plugin-redraw-flow/shared.mjs';
import { readAssets, readShots, readFeed, readObject } from './contracts.mjs';
import { assetOutputs } from './images.mjs';
import { readVideoCapability } from '../beeftv-plugin-redraw-flow/video-parameters.mjs';
import { createAppH3 } from '../beeftv-plugin-redraw-flow/runtime-h3.mjs';
import { flowFault } from '../beeftv-plugin-redraw-flow/faults.mjs';
import { unitVideoPrompt } from './video-source.mjs';
import { stageBasis } from './state.mjs';

export async function prepareLaoliVideos(runtime) {
  return runtime.exclusive(async () => {
    runtime.checkStopped();
    const doc = await runtime.read(), binding = workflowBinding(doc), { stages, controller, settings } = binding;
    const assets = readAssets(stages.assets.metadata.content), shots = readShots(stages.storyboard.metadata.content);
    const units = readFeed(stages.feed.metadata.content, stages.storyboard.metadata.content, stages.assets.metadata.content);
    const qc = readObject(stages.qc.metadata.content, '出稿质检');
    if (qc.passed !== true || !Array.isArray(qc.issues) || qc.issues.length) throw Object.assign(new Error('出稿质检未通过：' + (qc.issues || []).join('；')), { retryable: false });
    if (stages.qc.metadata.taskId && stages.qc.metadata.laoliStageReceipt?.basis !== stageBasis(doc, stages.qc, 'qc')) {
      throw Object.assign(flowFault('video-review-stale', '出稿质检后分镜、投喂或视频配置已变化，请重新执行当前质检；原资产和任务保留。'), { retryable: false });
    }
    const executionId = controller.metadata.redrawWorkflow.executionId, images = assetOutputs(doc);
    const app = stages.video.metadata.model?.startsWith('app-h3::') ? await createAppH3(runtime, stages.video) : null;
    const capability = await readVideoCapability(runtime, stages.video, app?.catalog), limit = capability.references?.maxImages;
    if (!Number.isInteger(limit) || limit < 0) throw flowFault('video-model-unavailable', '当前视频模型未提供参考图片容量，请核对服务端模型能力');
    const assetMap = new Map(assets.map(asset => [asset.id, asset]));
    const resources = new Map();
    for (const asset of assets) {
      const candidates = images.filter(n => n.metadata.laoliAsset?.id === asset.id);
      if (candidates.length !== 1) throw new Error(`资产${asset.id}未生成或编号冲突`);
      const node = candidates[0];
      if (!node.metadata.storageKey?.startsWith('resource:') || node.metadata.taskId && node.metadata.taskOutcome?.phase !== 'ready') throw new Error(`资产“${asset.name}”尚未取回完整图片`);
      resources.set(asset.id, node);
    }
    const basis = hash([stages.feed.metadata.content, stages.storyboard.metadata.content, stages.assets.metadata.content,
      [...resources].map(([id, n]) => [id, n.id, n.metadata.storageKey])]);
    const existing = doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === controller.id
      && n.metadata.redrawOutput.executionId === executionId && n.metadata.redrawOutput.stage === 'video');
    if (existing.some(n => n.metadata.laoliDraftBasis !== basis && (n.metadata.taskId || n.metadata.storageKey || n.metadata.appH3Receipt))) throw Object.assign(new Error('已有视频提交后上游内容发生变化，原任务保留；请核对分镜后开始新一轮素材'), { retryable: false });
    const next = structuredClone(doc), ids = [];
    const config = nodeConfiguration(stages.video);
    for (const key of ['prompt', 'composerContent', 'referenceNodeIds', 'redrawPersistent', 'laoliStage']) delete config[key];
    for (const [index, unit] of units.entries()) {
      const id = 'laoli-video-' + hash([doc.id, executionId, unit.id]).slice(0, 24);
      ids.push(id);
      const previous = next.nodes.find(n => n.id === id);
      if (previous && previous.metadata.laoliDraftBasis === basis && (previous.metadata.taskId || previous.metadata.storageKey || previous.metadata.appH3Receipt)) continue;
      const sourceShots = unit.shotIds.map(id => ({ id, text: shots.find(s => s.id === id).text }));
      const selected = await runtime.fitVideoReferences(unit.assetIds, limit, assetMap);
      if (selected.length > limit) throw flowFault('video-shot-over-limit', `${unit.id}移除道具图片引用后仍有${selected.length}张，当前模型最多${limit}张；人物、场景和分镜正文保留，请更换适用模型或修改上游方案。尚未提交视频。`);
      const omittedPropAssetIds = unit.assetIds.filter(id => !selected.includes(id));
      const refs = selected.map(id => resources.get(id).id), draft = unitVideoPrompt(unit, selected, assets);
      const prompt = [stages.video.metadata.composerContent || stages.video.metadata.prompt, draft].filter(Boolean).join('\n\n');
      const node = { ...(previous || {}), id, type: 'video', title: unit.id, width: 360, height: 240,
        position: previous?.position || { x: stages.video.position.x + (index % 3) * 410, y: stages.video.position.y + 320 + Math.floor(index / 3) * 300 },
        metadata: { ...config, content: '', status: 'idle', prompt, composerContent: prompt,
          generationExecutor: { pluginId: 'local-redraw-flow', id: 'h3-video' },
          referenceNodeIds: refs, videoReferenceOrder: refs, seconds: String(unit.seconds), size: stages.video.metadata.size || settings.ratio,
          laoliVoiceRoles: unit.voiceRoles, laoliDraftBasis: basis, shotIndex: index,
          autoBatchDraft: { prompt: draft }, redrawTemplateApplied: { prompt },
          redrawOutput: { controllerNodeId: controller.id, executionId, stage: 'video' },
          videoSegmentPlan: { sourceV8NodeId: stages.storyboard.id, storyboardSourceHash: hash(stages.storyboard.metadata.content),
            laoliFeedSource: { nodeId: stages.feed.id, contentHash: hash(stages.feed.metadata.content), unitId: unit.id,
              assetsNodeId: stages.assets.id, assetsSourceHash: hash(stages.assets.metadata.content) },
            referenceAssetIds: selected, referenceAdjustments: omittedPropAssetIds.length ? [{ unitId: unit.id, omittedPropAssetIds }] : [],
            sourceShots, internalShotIds: unit.shotIds, videoMotionPrompt: unit.prompt, videoLabel: unit.id,
            durationSeconds: unit.seconds, outputSeconds: unit.seconds } } };
      if (previous) next.nodes[next.nodes.indexOf(previous)] = node; else next.nodes.push(node);
      next.connections = next.connections.filter(e => !(e.toNodeId === id && e.id?.startsWith('laoli-video-ref-')));
      refs.forEach(ref => next.connections.push({ id: `laoli-video-ref-${ref}-${id}`, fromNodeId: ref, toNodeId: id }));
    }
    const obsolete = new Set(existing.filter(n => !ids.includes(n.id)).map(n => n.id));
    if (existing.some(n => obsolete.has(n.id) && (n.metadata.taskId || n.metadata.storageKey || n.metadata.appH3Receipt))) throw new Error('旧投喂单元已有任务，保留原任务，请开始新一轮素材');
    next.nodes = next.nodes.filter(n => !obsolete.has(n.id));
    next.connections = next.connections.filter(e => !obsolete.has(e.fromNodeId) && !obsolete.has(e.toNodeId));
    const matching = next.nodes.find(n => n.id === stages.matching.id);
    matching.metadata.content = JSON.stringify({ units: units.map((unit, index) => {
      const plan = next.nodes.find(n => n.id === ids[index]).metadata.videoSegmentPlan;
      return { id: unit.id, nodeId: ids[index],
        assets: plan.referenceAssetIds.map(assetId => ({ assetId, nodeId: resources.get(assetId).id, storageKey: resources.get(assetId).metadata.storageKey })),
        omittedPropAssetIds: unit.assetIds.filter(id => !plan.referenceAssetIds.includes(id)) };
    }) }, null, 2);
    if (JSON.stringify(next) !== JSON.stringify(doc)) await runtime.commitUnlocked(doc, next);
    return { nodeIds: ids, executionId };
  });
}
