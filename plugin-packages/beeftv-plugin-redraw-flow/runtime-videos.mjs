import { workflowBinding } from './model.mjs';
import { createAppH3, h3Connection } from './runtime-h3.mjs';
import { flowFault } from './faults.mjs';
import { videoReviewProblem } from './video-review.mjs';
import { assertVideoDraft } from './video-contract.mjs';
import { retryOperation } from './retry.mjs';
import { runVideoQueue } from './video-queue.mjs';
import { canChangeVideoRoute } from './video-mode.mjs';
import { prepareSegmentNodes } from './runtime-segments.mjs';

// Segment drafts are rebuilt from the current script and template before the queue starts;
// each submission only re-checks that the draft still matches them.
async function currentDraft(runtime, id, executionId) {
  const doc = await runtime.read(), binding = workflowBinding(doc), node = doc.nodes.find(n => n.id === id);
  if (binding.controller.metadata.redrawWorkflow.executionId !== executionId) throw new Error('原片已变化，停止旧视频流程');
  if (!node || node.metadata.redrawOutput?.executionId !== executionId) throw new Error('分镜节点已被移除或属于其他原片，请核对当前画布');
  const reviewProblem = videoReviewProblem(node);
  if (reviewProblem) throw flowFault('video-review-failed', node.title + '：' + reviewProblem + '。原结果已保留，请修复该分段后继续。');
  if (canChangeVideoRoute(node)) assertVideoDraft(doc, node);
  return { node, clientSelected: binding.stages.video.metadata.model?.startsWith('app-h3::') === true };
}

export async function executeVideos(runtime, stopped = () => false, intent = {}) {
  // Recovery tests inject a prepared round; the workflow always rebuilds from the current script.
  const { nodeIds: ids, executionId } = await (runtime.prepareSegments || prepareSegmentNodes)(runtime, 'video');
  let h3;
  const retryItem = intent.retryItem || ((_, operation) => retryOperation(operation, { delay: ms => runtime.delay(ms), stopped }));
  const selectedId = intent.request?.value?.nodeId;
  if (selectedId && !ids.includes(selectedId)) throw new Error('此视频节点不属于当前流程，尚未提交');
  await runVideoQueue(selectedId ? [selectedId] : ids, { stopped, retryItem,
    submit: async id => {
      const { node: current, clientSelected } = await currentDraft(runtime, id, executionId);
      if (current.metadata.storageKey && (!current.metadata.taskId || current.metadata.taskOutcome?.phase === 'ready')) return { nodeId: id, done: true };
      if (current.metadata.model?.startsWith('app-h3::')) {
        // Accepted jobs keep their original route. Only the currently selected
        // client route may start its application while those jobs are recovered.
        const connection = await (h3 ||= h3Connection(runtime, { autoLaunch: clientSelected }).catch(error => { h3 = undefined; throw error; }));
        const currentApp = await createAppH3(runtime, current, connection, intent.observeQueue);
        return { ...await currentApp.submitGeneration(id, ids), adapter: currentApp };
      }
      return runtime.submitGeneration(id, 'video');
    },
    collect: receipt => receipt.adapter ? receipt.adapter.collectGeneration(receipt) : runtime.collectGeneration(receipt),
  });
  return { nodeIds: ids };
}
