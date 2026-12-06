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
    const snapshot = await prepareTextStage(runtime, call, state, directory, stage, intent.receiptId);
    return { snapshot, submission: await call('submit') };
  });
  if (submission.status === 'pending_approval') throw Object.assign(new Error('该节点等待生成审批，请在原任务批准后继续'), { retryable: false });
  for (;;) {
    runtime.checkStopped();
    const result = await runtime.exclusive(() => call('collect'));
    if (result.status === 'delivered-unreviewed') {
      const latest = await runtime.read(), current = workflowBinding(latest).stages[stage];
      try { validateTextOutput(latest, stage); }
      catch (error) {
        await recordTextReviewFailure(runtime, state, directory, latest, stage, intent.receiptId, error);
        error.retryable ??= current.metadata.taskOutcome?.regenerate === 'allowed';
        throw error;
      }
      return { taskIds: result.taskIds, validation: 'full-text-delivered', completedBasis: snapshot.basis };
    }
    if (result.status === 'task-needs-attention') {
      throw generationFailure(workflowBinding(await runtime.read()).stages[stage], '原任务失败，请查看节点原因');
    }
    await runtime.delay(2000);
  }
}

export async function recordTextReviewFailure(runtime, state, directory, doc, stage, receiptId, error) {
  const current = workflowBinding(doc).stages[stage];
  // Quality state belongs to the receipt; authored prompts remain untouched.
  await state.atomicJSON(join(directory, 'stage-invalid-' + hash([stage, receiptId]) + '.json'), {taskId: current.metadata.taskId, reason: error.flowCode});
}

export async function prepareTextStage(runtime, call, state, directory, stage, receiptId) {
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
  if ((prepared.status === 'task-needs-attention' && node.metadata?.taskOutcome?.phase === 'failed' || qualityRetry)
    && node.metadata.taskOutcome.regenerate === 'allowed') {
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
