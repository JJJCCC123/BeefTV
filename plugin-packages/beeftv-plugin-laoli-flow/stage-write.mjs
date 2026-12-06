import { workflowBinding } from '../beeftv-plugin-redraw-flow/model.mjs';
import { stageBasis } from './state.mjs';

// Parallel branches share one canvas. Read inside the short write section so
// progress updates and sibling results cannot be replaced by an older snapshot.
export function updateStage(runtime, stage, basis, metadata) {
  return runtime.updateDocument(doc => {
    const node = workflowBinding(doc).stages[stage];
    if (stageBasis(doc, node, stage) !== basis) throw Object.assign(new Error('执行期间输入或节点规则已变化，原任务已保留，请核对后重新执行'), { retryable: false });
    return { ...doc, nodes: doc.nodes.map(n => n.id === node.id ? { ...n, metadata: { ...n.metadata, ...metadata } } : n) };
  });
}
