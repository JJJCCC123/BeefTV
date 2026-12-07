import { assetBranches, workflowBinding } from './model.mjs';

// A category plan is text. Its individual images already carry complete drafts;
// the empty image parameter template must never become a media reference.
export function syncAssetOutputLinks(canvas) {
  const binding = workflowBinding(canvas);
  const executionId = binding?.controller.metadata.redrawWorkflow.executionId;
  if (!executionId) return { changed: false, linked: 0 };
  const nodes = new Map(canvas.nodes.map(node => [node.id, node])), sources = new Map();
  for (const branch of assetBranches) {
    const plan = binding.stages[branch.stages[1]], handoff = plan?.metadata?.redrawAssetHandoff;
    if (handoff?.executionId !== executionId || !Array.isArray(handoff.nodeIds)) continue;
    for (const id of handoff.nodeIds) {
      const node = nodes.get(id), item = node?.metadata?.redrawAssetItem;
      if (node?.type === 'image' && item?.controllerNodeId === binding.controller.id
        && item.executionId === executionId && item.stage === branch.stages[2]) sources.set(id, plan.id);
    }
  }
  const seen = new Set(); let changed = false;
  const earlierRound = id => {
    const item = nodes.get(id)?.metadata?.redrawAssetItem;
    return item?.controllerNodeId === binding.controller.id && item.executionId !== executionId;
  };
  canvas.connections = canvas.connections.filter(edge => {
    // An earlier round's images stay on the canvas with their own tasks, but no plan of this round made them.
    if (edge.id === 'redraw-asset-output-' + edge.toNodeId && earlierRound(edge.toNodeId)) { changed = true; return false; }
    const source = sources.get(edge.toNodeId);
    if (!source) return true;
    if (edge.id === 'redraw-asset-output-' + edge.toNodeId && edge.fromNodeId !== source) { changed = true; return false; }
    if (edge.fromNodeId !== source) return true;
    if (seen.has(edge.toNodeId)) { changed = true; return false; }
    seen.add(edge.toNodeId); return true;
  });
  for (const [id, source] of sources) if (!seen.has(id)) {
    canvas.connections.push({ id: 'redraw-asset-output-' + id, fromNodeId: source, toNodeId: id,
      fromAnchorRatio: 0.5, toAnchorRatio: 0.5 });
    changed = true;
  }
  return { changed, linked: sources.size };
}
