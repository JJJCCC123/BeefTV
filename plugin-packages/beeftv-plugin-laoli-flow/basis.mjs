import { workflowBinding, inputsOf, nodeConfiguration } from '../beeftv-plugin-redraw-flow/model.mjs';
import { benchmarkInputSettings } from './benchmark-config.mjs';
import { productionModelSettings } from './production-settings.mjs';

// Browser and runner hash these same values using their platform's SHA-256.
export function stageBasisInput(doc, node, stage) {
  const binding = workflowBinding(doc), visiting = new Set();
  const walk = current => {
    if (visiting.has(current.id)) throw new Error('流程连线形成循环');
    visiting.add(current.id);
    let content = current.id === node?.id ? null : current.metadata?.content;
    if (content && current.metadata?.laoliStage === 'setup' && binding.controller.metadata.redrawWorkflow.mode === 'benchmark') {
      content = JSON.stringify({ mode: 'benchmark', ...benchmarkInputSettings(binding.settings, stage) });
    } else if (content && current.metadata?.laoliStage === 'setup' && ['setup','source','topics'].includes(stage)) {
      try { const settings = JSON.parse(content); delete settings.topicChoice; delete settings.topicRoute; content = JSON.stringify(settings); } catch { /* Authored non-JSON content still invalidates its users. */ }
    }
    const value = [current.id, nodeConfiguration(current), content,
      current.metadata?.storageKey, inputsOf(doc, current).map(walk)];
    visiting.delete(current.id); return value;
  };
  const settings = binding.controller.metadata.redrawWorkflow.mode === 'benchmark' ? benchmarkInputSettings(binding.settings, stage) : { ...binding.settings };
  if (['setup', 'source', 'topics'].includes(stage)) { delete settings.topicChoice; delete settings.topicRoute; }
  const value = [stage, node && walk(node), settings, binding.controller.metadata.redrawWorkflow.executionId];
  const production = productionModelSettings(doc, stage);
  if (production) value.push(production);
  return value;
}

export function approvalStampInput(doc, stage, basis) {
  const binding = workflowBinding(doc), node = binding.stages[stage];
  return [basis, node?.metadata?.content,
    stage === 'assetImages' ? doc.nodes.filter(n => n.metadata?.redrawOutput?.stage === stage
      && n.metadata.redrawOutput.executionId === binding.controller.metadata.redrawWorkflow.executionId)
      .map(n => [n.id, n.metadata.storageKey, n.metadata.taskId]) : null];
}

export async function browserApprovalStamp(doc, stage) {
  const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify(value)))), byte => byte.toString(16).padStart(2, '0')).join('');
  const node = workflowBinding(doc).stages[stage];
  return digest(approvalStampInput(doc, stage, await digest(stageBasisInput(doc, node, stage))));
}
