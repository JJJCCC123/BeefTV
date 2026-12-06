import { workflowBinding } from '../beeftv-plugin-redraw-flow/model.mjs';
import { hash } from '../beeftv-plugin-redraw-flow/shared.mjs';
import { referenceNodes, referencesForRole } from '../beeftv-plugin-redraw-flow/references.mjs';
import { readAssets } from './contracts.mjs';
import { syncLaoliAssetLinks } from './asset-links.mjs';
import { imageDefaults } from './asset-template.mjs';

export function assetOutputs(doc) {
  const binding = workflowBinding(doc), workflow = binding.controller.metadata.redrawWorkflow;
  return doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === binding.controller.id
    && n.metadata.redrawOutput.executionId === workflow.executionId && n.metadata.redrawOutput.stage === 'assetImages');
}

export async function executeImages(runtime, intent) {
  const doc = await runtime.read(), binding = workflowBinding(doc);
  const assets = readAssets(binding.stages.assets.metadata.content), executionId = binding.controller.metadata.redrawWorkflow.executionId;
  const idFor = id => 'laoli-image-' + hash([doc.id, executionId, id]).slice(0, 24);
  await runtime.updateDocument(current => {
    const live = workflowBinding(current), template = live.stages.assetImages;
    if (live.controller.metadata.redrawWorkflow.executionId !== executionId || live.stages.assets.metadata.content !== binding.stages.assets.metadata.content) throw new Error('资产原文已变化，请重读后继续');
    const next = structuredClone(current), config = imageDefaults(template);
    for (const key of ['referenceNodeIds', 'prompt', 'composerContent', 'laoliStage', 'redrawPersistent', 'generationExecutor']) delete config[key];
    for (const asset of assets) {
      const id = idFor(asset.id), previous = next.nodes.find(n => n.id === id);
      const defaults = imageDefaults(template);
      const original = [defaults.composerContent || defaults.prompt, asset.prompt].filter(Boolean).join('\n\n');
      if (previous) {
        if (previous.metadata.laoliAsset.prompt !== asset.prompt) throw new Error('资产提示词已变化，原生成结果保留，请开始新一轮素材后再出图');
        if (previous.metadata.taskId || previous.metadata.storageKey) continue;
      }
      const faces = asset.kind === 'character' ? referencesForRole(current, 'characters', asset.role || asset.name, live) : [];
      if (asset.kind === 'character' && referenceNodes(current, 'characters', live).length && !faces.length) throw Object.assign(new Error(`人物“${asset.name}”未匹配固定人脸，请将参考节点命名为角色名或设置别名`), { retryable: false });
      const refs = [...asset.dependsOn.map(idFor), ...faces.map(r => r.nodeId)];
      const categoryIndex = assets.filter(item => item.kind === asset.kind).indexOf(asset);
      const categoryRows = Math.max(...['character', 'scene', 'prop'].map(kind => Math.ceil(assets.filter(item => item.kind === kind).length / (kind === 'prop' ? 2 : 1))));
      const column = { character: 0, scene: 1, prop: 2 }[asset.kind] + (asset.kind === 'prop' ? categoryIndex % 2 : 0);
      const row = asset.kind === 'prop' ? Math.floor(categoryIndex / 2) : categoryIndex;
      const node = previous || { id, type: 'image', title: asset.name, width: 320, height: 220,
        position: { x: template.position.x + column * 880,
          y: template.position.y - categoryRows * 740 - 100 + row * 740 } };
      const size = config.size || (asset.kind === 'character' ? live.settings.characterBoard === '八格' ? '3:2' : '16:9'
        : asset.kind === 'scene' ? '16:9' : live.settings.ratio);
      node.metadata = { ...node.metadata, ...config, size, prompt: original, composerContent: original, content: '', status: 'idle',
        laoliAsset: asset, referenceNodeIds: refs, redrawOutput: { controllerNodeId: live.controller.id, executionId, stage: 'assetImages' } };
      if (!previous) next.nodes.push(node);
      next.connections = next.connections.filter(e => !(e.toNodeId === id && e.id?.startsWith('laoli-asset-ref-')));
      refs.forEach(ref => next.connections.push({ id: `laoli-asset-ref-${ref}-${id}`, fromNodeId: ref, toNodeId: id }));
    }
    syncLaoliAssetLinks(next);
    return next;
  });
  const done = new Set(), running = new Map(); let failure;
  while (done.size < assets.length) {
    if (!failure && !intent.stopped()) for (const asset of assets) {
      if (done.has(asset.id) || running.has(asset.id) || asset.dependsOn.some(id => !done.has(id))) continue;
      let confirmedTaskId = intent.request?.stage === 'assetImages'
        ? intent.request.value?.retryTasks?.find(item => item.nodeId === idFor(asset.id))?.taskId : undefined;
      running.set(asset.id, intent.retryItem(idFor(asset.id), async () => {
        runtime.checkStopped();
        const receipt = await runtime.submitGeneration(idFor(asset.id), 'image', { confirmedTaskId });
        confirmedTaskId = undefined;
        return runtime.collectGeneration(receipt);
      }).then(() => ({ id: asset.id }), error => ({ id: asset.id, error })));
    }
    if (!running.size) { runtime.checkStopped(); throw failure || new Error('资产依赖无法继续'); }
    const result = await Promise.race(running.values()); running.delete(result.id);
    if (result.error) failure ||= result.error; else done.add(result.id);
    if (failure && !running.size) throw failure;
  }
  return { nodeIds: assets.map(a => idFor(a.id)) };
}
