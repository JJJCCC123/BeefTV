import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from './shared.mjs';
import { workflowBinding } from './model.mjs';
import { validateTextOutput } from './text-validation.mjs';
import { generationFailure } from './runtime-generation.mjs';

export async function executeTextStage(runtime, step, state, directory, stage, intent) {
  const call = op => step.execute({ ...runtime.task, stage, op, runId: intent.receiptId, execute: true }, runtime.client);
  const { snapshot, submission } = await runtime.exclusive(async () => {
    await runtime.bind(await runtime.read());
    const snapshot = await prepareTextStage(runtime, call, state, directory, stage, intent.receiptId, intent.request);
    return { snapshot, submission: await call('submit') };
  });
  if (submission.status === 'pending_approval') throw Object.assign(new Error('该节点等待生成审批，请在原任务批准后继续'), { retryable: false });
  for (;;) {
    runtime.checkStopped();
    const result = await runtime.exclusive(() => call('collect'));
    if (result.status === 'delivered-unreviewed') {
      await runtime.normalizeText?.(stage);
      const latest = await runtime.read(), current = workflowBinding(latest).stages[stage];
      try { validateTextOutput(latest, stage); }
      catch (error) {
        await recordTextReviewFailure(runtime, state, directory, latest, stage, intent, error);
        error.retryable ??= current.metadata.taskOutcome?.regenerate === 'allowed';
        throw error;
      }
      return { taskIds: result.taskIds, validation: 'full-text-delivered', completedBasis: snapshot.basis };
    }
    if (result.status === 'task-needs-attention') {
      const task = await backendTask(runtime, result.taskIds?.[0]);
      throw generationFailure(workflowBinding(await runtime.read()).stages[stage], '原任务失败，请查看节点原因', task);
    }
    await runtime.delay(2000);
  }
}

// Retry decisions read the backend task outcome: a failed text task is never bound, so its node may still
// show the task as queued.
async function backendTask(runtime, taskId) {
  if (!taskId) return undefined;
  const waited = await runtime.client.call('task.wait', { taskId, timeoutMs: 0 });
  return waited?.tasks?.find(task => task.taskId === taskId);
}

export async function recordTextReviewFailure(runtime, state, directory, doc, stage, { receiptId, basis }, error) {
  const current = workflowBinding(doc).stages[stage];
  // Quality state belongs to the receipt; authored prompts remain untouched. The next attempt under the same
  // basis receives the problems together with the rejected draft.
  await state.atomicJSON(join(directory, 'stage-invalid-' + hash([stage, receiptId]) + '.json'), {taskId: current.metadata.taskId, reason: error.flowCode, basis,
    ...(error.problems ? { problems: error.problems, content: current.metadata.content } : {})});
}

export async function prepareTextStage(runtime, call, state, directory, stage, receiptId, request) {
  let prepared = await call('prepare');
  const basisFile = join(directory, 'stage-basis-' + hash([stage, receiptId]) + '.json');
  let snapshot = await state.readJSON(basisFile);
  const doc = await runtime.read();
  const node = workflowBinding(doc).stages[stage];
  const basis = await runtime.basis(doc, node, stage);
  const invalid = await state.readJSON(join(directory, 'stage-invalid-' + hash([stage, receiptId]) + '.json'));
  const qualityRetry = prepared.status === 'delivered-unreviewed' && invalid?.taskId === node.metadata?.taskId
    && prepared.taskIds?.length === 1 && prepared.taskIds[0] === invalid.taskId
    && node.metadata.taskOutcome?.phase === 'ready';
  const failedTaskId = prepared.status === 'task-needs-attention' ? prepared.taskIds?.[0] : undefined;
  const outcome = failedTaskId ? (await backendTask(runtime, failedTaskId))?.outcome : node.metadata?.taskOutcome;
  // A failure the backend wants confirmed (the request may already be billed) is resubmitted only when this
  // request names that exact task, as the image and keyframe retries do.
  const confirmed = Boolean(failedTaskId) && request?.stage === stage
    && request.value?.retryTasks?.some(item => item.nodeId === node.id && item.taskId === failedTaskId);
  if ((failedTaskId && outcome?.phase === 'failed' || qualityRetry)
    && (outcome?.regenerate === 'allowed' || outcome?.regenerate === 'confirm' && confirmed)) {
    await rename(prepared.receiptFile, prepared.receiptFile + '.failed-' + crypto.randomUUID());
    prepared = await call('prepare');
    snapshot = undefined;
  }
  if (snapshot && snapshot.basis !== basis && prepared.status === 'prepared') {
    // The native runner persists "submitting" BEFORE any upstream call. Only
    // a proven unsubmitted quote may be archived and rebuilt after user edits.
    await rename(prepared.receiptFile, prepared.receiptFile + '.unsubmitted-' + crypto.randomUUID());
    prepared = await call('prepare');
    snapshot = undefined;
  }
  if (!snapshot) {
    snapshot = { basis };
    await state.atomicJSON(basisFile, snapshot);
  }
  return snapshot;
}
