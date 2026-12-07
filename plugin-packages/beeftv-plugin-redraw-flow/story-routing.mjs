// Shared by the canvas workflow and the installed text runner.
export const storyConsumers = ['script'];
export const rewriteModes = Object.freeze({ light: '轻度改写', bold: '激进改写' });
export const defaultRewriteMode = 'bold';

export function rewriteMode(controller) {
  const mode = controller.metadata?.pluginData?.redrawMode?.rewriteMode;
  return rewriteModes[mode] ? mode : defaultRewriteMode;
}

export function storyInputStage(controller, stages) {
  return stages.rewrite && controller.metadata?.pluginData?.redrawMode?.rewriteEnabled !== false
    ? 'rewrite' : 'recognition';
}

// Move one node's standard input (edge, reference and prompt token) to another upstream node.
export function retargetInput(doc, nodeId, fromIds, toId) {
  const node = doc.nodes.find(item => item.id === nodeId);
  if (!node) return doc;
  const from = new Set(fromIds.filter(id => id && id !== toId));
  doc.connections = doc.connections.filter(edge => !(edge.toNodeId === nodeId && from.has(edge.fromNodeId)));
  if (!doc.connections.some(edge => edge.toNodeId === nodeId && edge.fromNodeId === toId)) {
    doc.connections.push({ id: 'redraw-story-edge-' + crypto.randomUUID(), fromNodeId: toId, toNodeId: nodeId });
  }
  node.metadata.referenceNodeIds = [...new Set([...(node.metadata.referenceNodeIds || []).filter(id => !from.has(id)), toId])];
  for (const field of ['prompt', 'composerContent']) if (typeof node.metadata[field] === 'string') {
    for (const id of from) node.metadata[field] = node.metadata[field].replaceAll(`@[node:${id}]`, `@[node:${toId}]`);
  }
  return doc;
}

// Switch only the script's story input. Authored rules, results and receipts are retained.
export function configureStoryRewrite(canvas, binding, enabled, mode) {
  if (typeof enabled !== 'boolean') throw new Error('请选择是否启用故事改写');
  if (mode !== undefined && !rewriteModes[mode]) throw new Error('改写方式只能是轻度改写或激进改写');
  if (!binding?.stages.rewrite) throw new Error('请先加载故事改写节点');
  const next = structuredClone(canvas);
  const controller = next.nodes.find(node => node.id === binding.controller.id);
  controller.metadata.pluginData ||= {};
  controller.metadata.pluginData.redrawMode = { ...controller.metadata.pluginData.redrawMode, rewriteEnabled: enabled,
    ...(mode ? { rewriteMode: mode } : {}) };
  const recognition = (binding.stages.recognition || binding.controller).id, rewrite = binding.stages.rewrite.id;
  for (const stage of storyConsumers) if (binding.stages[stage]) {
    retargetInput(next, binding.stages[stage].id, [enabled ? recognition : rewrite], enabled ? rewrite : recognition);
  }
  return next;
}
