import { join } from 'node:path';
import { hash } from './shared.mjs';
import { workflowBinding } from './model.mjs';
import { assertVideoDraft } from './video-contract.mjs';
import { flowFault } from './faults.mjs';

export function generationFailure(node, message, task) {
  const outcome = task?.outcome || node?.metadata?.taskOutcome;
  return Object.assign(flowFault('generation-failed', task?.error || node?.metadata?.error || node?.metadata?.taskError || message), {
    retryable: outcome?.phase === 'failed' && outcome.regenerate === 'allowed',
  });
}

// Only a node about to send a new image waits its turn; one that already has a task is just collected.
async function paceNewImage(runtime, id, confirmedTaskId) {
  if (!runtime.paceImage) return;
  if (confirmedTaskId || !(await runtime.read()).nodes.find(n => n.id === id)?.metadata?.taskId) await runtime.paceImage();
}

// One asset image or keyframe: wait its turn when it sends a new image, submit, collect. When the main channel returns
// nothing, the same node goes once more to the canvas's fallback image model.
export async function generateImage(runtime, retryItem, id, confirmedTaskId, prepare = async () => {}) {
  const attempt = (key, confirmed) => retryItem(key, async () => {
    runtime.checkStopped?.();
    await prepare();
    await paceNewImage(runtime, id, confirmed);
    const receipt = await runtime.submitGeneration(id, 'image', { confirmedTaskId: confirmed });
    confirmed = undefined;
    return runtime.collectGeneration(receipt);
  });
  try {
    return await attempt(id, confirmedTaskId);
  } catch (error) {
    const failedTaskId = error.flowCode === 'generation-failed' ? await switchToFallbackImage(runtime, id) : null;
    if (!failedTaskId) throw error;
    return attempt(id + '#fallback', failedTaskId);
  }
}

// Each image switches once: the failed task and the main model stay on the node as imageFallback.
async function switchToFallbackImage(runtime, id) {
  return runtime.exclusive(async () => {
    const doc = await runtime.read(), fallback = workflowBinding(doc).settings.imageFallbackModel;
    const node = doc.nodes.find(n => n.id === id), m = node?.metadata;
    if (!fallback || !m?.taskId || m.storageKey || m.imageFallback || m.model === fallback) return null;
    const metadata = { ...m, model: fallback, imageFallback: { taskId: m.taskId, model: m.model } };
    await runtime.commitUnlocked(doc, { ...doc, nodes: doc.nodes.map(n => n.id === id ? { ...n, metadata } : n) });
    return m.taskId;
  });
}

export function generationExecutor(runtime, state, directory) {
  const observations = new Map();
  return {
    submitGeneration: (id, kind, { confirmedTaskId, scope } = {}) => (runtime.exclusive || (fn => fn()))(async () => {
      runtime.checkStopped?.();
      const doc = await runtime.read(), node = doc.nodes.find(n => n.id === id);
      if (!node || (kind === 'text' ? !['text', 'markdown'].includes(node.type) : node.type !== kind)) throw new Error('生成节点已被移除或类型已变化');
      const executionId = workflowBinding(doc).controller.metadata.redrawWorkflow.executionId;
      if (node.metadata?.redrawOutput?.executionId !== executionId) throw new Error('生成节点属于其他原片');
      if (scope) return submitScoped(runtime, state, directory, doc, node, kind, executionId, scope);
      if (confirmedTaskId && node.metadata.taskId !== confirmedTaskId) {
        throw Object.assign(flowFault('retry-task-changed', '原图片任务已变化，请重新读取当前失败项；没有重复提交。'), { retryable: false });
      }
      const outcome = observations.get(node.metadata.taskId)?.outcome || node.metadata.taskOutcome;
      const retryOf = node.metadata.taskId && outcome?.phase === 'failed'
        && (outcome.regenerate === 'allowed'
          || outcome.regenerate === 'confirm' && node.metadata.taskId === confirmedTaskId)
        ? node.metadata.taskId : undefined;
      if (node.metadata.taskId && !retryOf) return { nodeId: id, taskId: node.metadata.taskId, executionId };
      if (kind === 'video') assertVideoDraft(doc, node);
      const receiptFile = join(directory, 'submission-' + hash(retryOf ? [executionId, id, retryOf] : [executionId, id]) + '.json');
      let intent = await state.readJSON(receiptFile);
      if (intent?.rejected?.reason === 'revision_conflict') intent = null;
      // Submission binds its task to the node at once, so an accepted receipt whose task the node does not carry
      // belongs to a deleted node that had the same id (a rebuilt asset or segment); this node starts afresh.
      if (intent?.receipt && !node.metadata.taskId) intent = null;
      if (!intent) {
        const proposal = await runtime.client.call('canvas.generation.propose', { canvasId: doc.id, nodeIds: [id], kind, ...(retryOf ? {regenerate: true} : {}) });
        if (!proposal.proposalId || !proposal.source) throw new Error('生成单未返回有效身份');
        if (kind === 'video' && proposal.source.canvasRevision !== doc.revision) throw new Error('提交准备期间画布已变化，请重读分镜后继续，尚未提交视频生成');
        intent = { proposal, operationId: 'redraw-generate-' + hash([doc.id, id, executionId, proposal.proposalId]) };
        await state.atomicJSON(receiptFile, intent);
      }
      if (intent.receipt) return intent.receipt;
      const { proposal, operationId } = intent;
      runtime.checkStopped?.();
      const submitted = await submitIntent(runtime, state, receiptFile, intent, retryOf ? 'canvas.generation.regenerate' : 'canvas.generation.submit', { canvasId: doc.id, nodeIds: [id], kind,
        proposalId: proposal.proposalId, expectedRevision: proposal.source.canvasRevision,
        expectedModelConfigRevision: proposal.source.modelConfigRevision, operationId });
      if (submitted.status === 'pending_approval') throw new Error('该生成单等待审批，请批准原单后继续');
      if (submitted.taskIds?.length !== 1) {
        const error = flowFault('generation-unconfirmed', '提交结果待确认，保留原生成单，不重复提交'); error.uncertain = true; error.retryable = false; throw error;
      }
      const receipt = { nodeId: id, taskId: submitted.taskIds[0], executionId };
      await state.atomicJSON(receiptFile, { ...intent, receipt });
      return receipt;
    }),
    collectGeneration: async ({ nodeId, taskId, executionId }) => {
      for (;;) {
        runtime.checkStopped?.();
        const doc = await runtime.read(), binding = workflowBinding(doc), node = doc.nodes.find(n => n.id === nodeId);
        if (binding.controller.metadata.redrawWorkflow.executionId !== executionId || !node || node.metadata?.taskId !== taskId) {
          throw new Error('原片或节点任务已变化，停止旧结果交接，保留原任务');
        }
        let result;
        try {
          result = await runtime.client.call('task.wait', { taskId, canvasId: doc.id, nodeId, timeoutMs: 5000 });
        } catch (error) {
          runtime.checkStopped?.();
          // Transport retries are handled by the shared client with this same
          // taskId. Exhausting them pauses collection, not paid generation.
          throw Object.assign(flowFault('generation-observation', '暂时无法查询“' + node.title + '”的原任务，任务已保留；恢复连接后继续取回。'), { retryable: false });
        }
        const task = result.tasks?.find(item => item.taskId === taskId);
        if (task) observations.set(taskId, task);
        if (result.completed && result.bound && !result.bindingObservationFailed) return { nodeId, taskId };
        if (result.failed || result.cancelled) {
          const latest = (await runtime.read()).nodes.find(n => n.id === nodeId);
          throw generationFailure(latest, '原任务未完整交付，请查看“' + node.title + '”的失败原因；继续取回沿用原任务', task);
        }
        await runtime.delay(2000);
      }
    },
  };
}

// Text stages can be rerun for changed inputs. Persist the complete submission
// intent before calling the API; replay a lost response with the same operation.
async function submitScoped(runtime, state, directory, doc, node, kind, executionId, scope) {
  const file = join(directory, 'scoped-submission-' + hash([executionId, node.id, scope]) + '.json');
  let intent = await state.readJSON(file);
  if (intent?.rejected?.reason === 'revision_conflict') intent = null;
  if (intent?.receipt && !node.metadata.taskId) intent = null; // a deleted node's receipt, as above
  if (intent?.receipt) {
    if (node.metadata.taskId !== intent.receipt.taskId) throw Object.assign(new Error('节点已关联另一任务，请重读当前节点后继续'), { retryable: false });
    return intent.receipt;
  }
  if (!intent) {
    const outcome = node.metadata.taskOutcome;
    if (node.metadata.taskId && !['ready', 'failed'].includes(outcome?.phase)) {
      throw Object.assign(new Error('此节点原任务尚未完成，请继续取回原任务'), { retryable: false });
    }
    if (node.metadata.taskId && outcome?.regenerate !== 'allowed') throw generationFailure(node, '此节点暂不允许重新生成');
    const regenerate = Boolean(node.metadata.taskId);
    const proposal = await runtime.client.call('canvas.generation.propose', { canvasId: doc.id, nodeIds: [node.id], kind, regenerate });
    if (!proposal.proposalId || !proposal.source) throw new Error('生成单未返回有效身份');
    intent = { proposal, regenerate, operationId: 'workflow-generate-' + hash([doc.id, node.id, executionId, scope, proposal.proposalId]) };
    await state.atomicJSON(file, intent);
  }
  runtime.checkStopped?.();
  const submitted = await submitIntent(runtime, state, file, intent, intent.regenerate ? 'canvas.generation.regenerate' : 'canvas.generation.submit', {
    canvasId: doc.id, nodeIds: [node.id], kind, proposalId: intent.proposal.proposalId,
    expectedRevision: intent.proposal.source.canvasRevision, expectedModelConfigRevision: intent.proposal.source.modelConfigRevision,
    operationId: intent.operationId,
  });
  if (submitted.status === 'pending_approval') throw Object.assign(new Error('该生成单等待批准，请在原单批准后继续'), { retryable: false });
  if (submitted.taskIds?.length !== 1) throw Object.assign(new Error('提交结果待确认，保留原操作身份，不重复创建生成单'), { retryable: false });
  const receipt = { nodeId: node.id, taskId: submitted.taskIds[0], executionId };
  await state.atomicJSON(file, { ...intent, receipt });
  return receipt;
}

// Only an explicit pre-submission rejection permits a fresh proposal. Unknown
// transport results keep the original operation so a restart cannot charge twice.
async function submitIntent(runtime, state, file, intent, tool, input) {
  try { return await runtime.client.call(tool, input); }
  catch (error) {
    let reason = error.reason;
    if (!reason) {
      try { reason = JSON.parse(error.message).reason; } catch { /* Legacy MCP may return plain text. */ }
    }
    if (reason !== 'revision_conflict') throw error;
    await state.atomicJSON(file, { ...intent, rejected: { reason } });
    throw Object.assign(flowFault('generation-proposal-stale', '画布版本已更新，原生成单未被受理；重读当前参数后重试。'), { retryable: true });
  }
}
