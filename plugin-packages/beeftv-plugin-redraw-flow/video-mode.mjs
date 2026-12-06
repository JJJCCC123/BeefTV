import { workflowBinding } from './model.mjs';

export const videoModes = { api: 'API 云端', local: '本地引擎', client: 'CLI' };

// Protocol adapters identify the route; names of individual models do not.
export function videoMode(model, protocol) {
  if (model?.startsWith('app-h3::')) return 'client';
  return ['local-h3-ref2va', 'local-h3-tela'].includes(protocol) ? 'local' : 'api';
}

export function ownsWorkflowVideo(doc, nodeId) {
  let binding;
  try { binding = workflowBinding(doc); } catch { return false; }
  const node = doc.nodes.find(n => n.id === nodeId);
  return Boolean(binding?.stages.video && node?.type === 'video' && (node.id === binding.stages.video.id
    || node.metadata?.redrawOutput?.controllerNodeId === binding.controller.id && node.metadata.redrawOutput.stage === 'video'));
}

export function canChangeVideoRoute(node) {
  const m = node.metadata || {};
  if (m.appH3Receipt) return false;
  if (m.taskOutcome) return m.taskOutcome.phase === 'failed' && m.taskOutcome.regenerate === 'allowed';
  return !m.taskId && !m.storageKey && !m.generationSubmissionState;
}
