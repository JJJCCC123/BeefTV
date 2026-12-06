import { assetBranches, workflowBinding } from './model.mjs';

// Project backend outcomes from this source's actual image items. A failed
// category never authorizes replacing another source or a successful image.
export function failedImageTargets(canvas, stage) {
  const branch = assetBranches.find(item => item.stages[2] === stage);
  if (!branch) return [];
  const binding = workflowBinding(canvas);
  if (!binding) return [];
  const executionId = binding.controller.metadata.redrawWorkflow.executionId;
  const ids = new Set(binding.stages[branch.stages[1]]?.metadata?.redrawAssetHandoff?.nodeIds || []);
  return canvas.nodes.filter(node => {
    const item = node.metadata?.redrawAssetItem;
    return node.type === 'image' && ids.has(node.id) && item?.controllerNodeId === binding.controller.id
      && item.executionId === executionId && item.stage === stage && node.metadata.taskId
      && node.metadata.taskOutcome?.phase === 'failed';
  }).map(node => ({ nodeId: node.id, taskId: node.metadata.taskId, title: node.title,
    regenerate: node.metadata.taskOutcome.regenerate }));
}
