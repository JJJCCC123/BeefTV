// Shared by the canvas workflow and the installed text runner.
export const storyConsumers = ['script', 'characters', 'scenes', 'props'];

export function storyInputStage(controller, stages) {
  return stages.rewrite && controller.metadata?.pluginData?.redrawMode?.rewriteEnabled !== false
    ? 'rewrite' : 'restoration';
}

// Switch only the story inputs. Authored rules, results and receipts are retained.
export function configureStoryRewrite(canvas, binding, enabled, targets = storyConsumers) {
  if (typeof enabled !== 'boolean') throw new Error('请选择是否启用故事改写');
  if (!binding?.stages.restoration || !binding.stages.rewrite) throw new Error('请先加载内容还原与故事改写节点');
  const next = structuredClone(canvas);
  const controller = next.nodes.find(node => node.id === binding.controller.id);
  controller.metadata.pluginData ||= {};
  controller.metadata.pluginData.redrawMode = { ...controller.metadata.pluginData.redrawMode, rewriteEnabled: enabled };
  const restoration = binding.stages.restoration.id, rewrite = binding.stages.rewrite.id;
  const source = enabled ? rewrite : restoration, previous = enabled ? restoration : rewrite;
  for (const stage of targets) {
    const node = next.nodes.find(item => item.id === binding.stages[stage]?.id);
    if (!node) continue;
    next.connections = next.connections.filter(edge => !(edge.toNodeId === node.id && edge.fromNodeId === previous));
    if (!next.connections.some(edge => edge.toNodeId === node.id && edge.fromNodeId === source)) {
      next.connections.push({ id: 'redraw-story-edge-' + crypto.randomUUID(), fromNodeId: source, toNodeId: node.id });
    }
    node.metadata.referenceNodeIds = [...new Set([...(node.metadata.referenceNodeIds || []).filter(id => id !== previous), source])];
    for (const field of ['prompt', 'composerContent']) if (typeof node.metadata[field] === 'string') {
      node.metadata[field] = node.metadata[field].replaceAll(`@[node:${previous}]`, `@[node:${source}]`);
    }
  }
  return next;
}
