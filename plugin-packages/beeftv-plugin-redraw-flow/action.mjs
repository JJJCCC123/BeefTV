import { workflowBinding, nodeConfiguration } from './model.mjs';
import { flowFault } from './faults.mjs';

// Create once; subsequent clicks only reconnect the existing editable node.
export function enableAction(doc, prompt) {
  const binding = workflowBinding(doc), script = binding?.stages.script, storyboard = binding?.stages.storyboard;
  if (!script || !storyboard) throw flowFault('action-input', '请先加载剧本整理与 V8 分镜节点。');
  const next = structuredClone(doc);
  let action = binding.stages.action && next.nodes.find(node => node.id === binding.stages.action.id);
  if (!action) {
    action = { id: 'redraw-action-' + crypto.randomUUID(), type: 'text', title: '动作可视化',
      position: { x: script.position.x + 480, y: script.position.y }, width: 420, height: 320,
      metadata: { ...nodeConfiguration(script), status: 'idle', prompt, composerContent: prompt, referenceNodeIds: [] } };
    next.nodes.push(action);
    const controller = next.nodes.find(node => node.id === binding.controller.id);
    controller.metadata.redrawWorkflow.steps = [...controller.metadata.redrawWorkflow.steps.filter(step => step.stage !== 'action'),
      { stage: 'action', nodeId: action.id }];
  }
  const output = next.nodes.find(node => node.id === storyboard.id);
  output.metadata.referenceNodeIds = (output.metadata.referenceNodeIds || []).filter(id => id !== script.id);
  output.metadata.referenceNodeIds = [...new Set([...output.metadata.referenceNodeIds, action.id])];
  next.connections = next.connections.filter(edge => !(edge.fromNodeId === script.id && edge.toNodeId === storyboard.id));
  for (const [fromNodeId, toNodeId] of [[script.id, action.id], [action.id, storyboard.id]]) {
    if (!next.connections.some(edge => edge.fromNodeId === fromNodeId && edge.toNodeId === toNodeId)) {
      next.connections.push({ id: 'redraw-action-edge-' + crypto.randomUUID(), fromNodeId, toNodeId });
    }
  }
  return next;
}
