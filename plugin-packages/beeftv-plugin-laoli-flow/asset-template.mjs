import { workflowBinding, nodeConfiguration } from '../beeftv-plugin-redraw-flow/model.mjs';

export function imageDefaults(template) {
  const saved = template.metadata.laoliImageDefaults;
  if (!saved) return nodeConfiguration(template);
  const current = nodeConfiguration(template);
  for (const key of ['laoliAsset', 'laoliImageDefaults', 'laoliStage', 'redrawPersistent',
    'referenceNodeIds', 'prompt', 'composerContent', 'generationExecutor', 'size']) delete current[key];
  return { ...saved.configuration, ...current,
    ...(template.metadata.size !== saved.appliedSize ? { size: template.metadata.size } : {}) };
}

// Once real images exist, use one as the step's settings entry. The empty
// configuration node is no longer an extra media step or a downstream input.
export function compactAssetTemplate(doc) {
  const { controller, stages } = workflowBinding(doc), template = stages.assetImages;
  if (!template || template.metadata.laoliAsset || template.metadata.taskId || template.metadata.storageKey || template.metadata.content?.trim()) return false;
  const executionId = controller.metadata.redrawWorkflow.executionId;
  const first = doc.nodes.find(n => n.type === 'image' && n.metadata?.laoliAsset
    && n.metadata.redrawOutput?.controllerNodeId === controller.id && n.metadata.redrawOutput.executionId === executionId
    && n.metadata.redrawOutput.stage === 'assetImages');
  if (!first) return false;
  first.metadata.laoliImageDefaults = { configuration: imageDefaults(template), position: { ...template.position }, appliedSize: first.metadata.size };
  first.metadata.laoliStage = 'assetImages';
  controller.metadata.redrawWorkflow.steps.find(s => s.stage === 'assetImages').nodeId = first.id;
  doc.nodes = doc.nodes.filter(n => n.id !== template.id);
  // Keep authored annotations connected to the replacement; drop the template's
  // workflow wires. Real assets provide the downstream handoff below.
  doc.connections = doc.connections.flatMap(e => {
    if (e.fromNodeId !== template.id && e.toNodeId !== template.id) return [e];
    if (e.id?.startsWith('laoli-link-')) return [];
    return [{ ...e, fromNodeId: e.fromNodeId === template.id ? first.id : e.fromNodeId,
      toNodeId: e.toNodeId === template.id ? first.id : e.toNodeId }];
  });
  return true;
}

export function restoreImageTemplate(node) {
  const saved = node.metadata.laoliImageDefaults;
  if (!saved) return;
  const config = imageDefaults(node);
  node.metadata = { ...config, content: '', status: 'idle', laoliStage: 'assetImages', redrawPersistent: true };
  node.position = saved.position;
  node.title = '资产出图';
}
