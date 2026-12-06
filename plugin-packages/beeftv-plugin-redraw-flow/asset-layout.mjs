import { assetBranches } from './model.mjs';

// Reserve one column per category, irrespective of which branch finishes first.
export function assetOutputPosition(binding, stage, index) {
  const templates = assetBranches.map(branch => binding.stages[branch.stages[2]]).filter(Boolean);
  const width = Math.max(720, ...templates.map(node => node.width || 720));
  const height = Math.max(640, ...templates.map(node => node.height || 405));
  return {
    x: Math.max(...templates.map(node => node.position.x + (node.width || 720))) + 160
      + assetBranches.findIndex(branch => branch.stages[2] === stage) * (width + 160),
    y: Math.min(...templates.map(node => node.position.y)) + index * (height + 100),
  };
}

export function repairAssetOutputLayout(doc, binding) {
  const owned = doc.nodes.filter(node => node.metadata?.redrawAssetItem?.controllerNodeId === binding.controller.id
    && node.metadata.redrawAssetItem.executionId === binding.controller.metadata.redrawWorkflow.executionId);
  const overlaps = owned.some((node, i) => owned.slice(i + 1).some(other => (
    node.position.x < other.position.x + (other.width || 720) && node.position.x + (node.width || 720) > other.position.x
    && node.position.y < other.position.y + (other.height || 405) && node.position.y + (node.height || 405) > other.position.y
  )));
  if (!overlaps) return false;
  for (const node of owned) node.position = assetOutputPosition(binding, node.metadata.redrawAssetItem.stage, node.metadata.redrawAssetItem.index);
  return true;
}
