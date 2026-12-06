import { videoMode, canChangeVideoRoute } from './video-mode.mjs';
import { workflowBinding } from './model.mjs';

export function videoModels(catalog) {
  return (catalog.channels || []).flatMap(channel => (channel.models || [])
    .filter(model => model.available && model.capability === 'video'
      && model.capabilityConfig?.video?.operations?.includes('reference_to_video'))
    .map(model => ({
      key: `${channel.id}::${model.modelKey || model.id}`,
      modelKey: model.modelKey || model.id,
      label: model.displayName || model.modelKey || model.id,
      channelId: channel.id, channel: channel.displayName || channel.name,
      mode: videoMode('', model.protocol), protocol: model.protocol, capability: model.capabilityConfig.video,
    })));
}

export function videoModelDefaults(models, preferences) {
  return Object.fromEntries(Object.entries(preferences).flatMap(([mode, preference]) => {
    const choices = models.filter(model => model.mode === mode);
    const selected = preference ? choices.find(model => model.protocol === preference.protocol && model.modelKey === preference.modelKey) : choices[0];
    return selected ? [[mode, selected.key]] : [];
  }));
}

function withSecondPass(metadata, enabled) {
  if (enabled === undefined) return metadata;
  return { ...metadata, providerOptions: { ...metadata.providerOptions,
    'local-h3-ref2va': { ...metadata.providerOptions?.['local-h3-ref2va'], secondPass: enabled } } };
}

export async function configureVideo(runtime, doc, target, value) {
  if (!target || target.type !== 'video') throw new Error('画布尚未绑定视频模板节点');
  if (!value || typeof value !== 'object') throw new Error('请选择视频通道及模型');
  // Only the persistent template is edited. Accepted segment receipts and their
  // original models are never rewritten when a user changes the next route.
  let metadata = { ...target.metadata }, secondPass;
  if (value.model && !value.model.startsWith('app-h3::')) {
    const catalog = await runtime.videoOptions();
    const model = catalog.models.find(item => item.key === value.model);
    if (!model) throw new Error('当前视频模型不可用，请重新选择已配置的通道和模型');
    if (value.secondPass !== undefined) {
      if (model.protocol !== 'local-h3-ref2va' || typeof value.secondPass !== 'boolean') throw new Error('720p 二采精修仅支持本地 H3，开关必须为布尔值');
      secondPass = value.secondPass;
      metadata = withSecondPass(metadata, secondPass);
    }
    metadata.model = model.key;
  } else {
    const options = await runtime.h3Options();
    const definition = options.workflows.find(w => w.name === value.workflow);
    if (!definition) throw new Error('请选择 CLI 当前提供的工作流');
    metadata = { ...metadata, model: 'app-h3::' + definition.name,
      appH3: { ...(target.metadata.model === 'app-h3::' + definition.name ? target.metadata.appH3 : {}),
        audioMode: target.metadata.appH3?.audioMode || 'reference' } };
  }
  const { controller } = workflowBinding(doc);
  const nodes = doc.nodes.filter(n => n.type === 'video' && n.id !== target.id
    && n.metadata?.redrawOutput?.controllerNodeId === controller.id
    && n.metadata.redrawOutput.executionId === controller.metadata.redrawWorkflow.executionId
    && n.metadata?.redrawOutput?.stage === 'video' && canChangeVideoRoute(n));
  await runtime.patch(doc, [{ ...target, metadata }, ...nodes.map(node => ({ ...node,
    metadata: withSecondPass({ ...node.metadata, model: metadata.model, ...(metadata.model.startsWith('app-h3::') ? { appH3: metadata.appH3 } : {}) }, secondPass),
  }))]);
  return { nodeId: target.id, model: metadata.model };
}
