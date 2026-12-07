import { executionOrder, workflowBinding, settingsPatch, inputsOf } from './model.mjs';
import { scheduleWorkflow } from './schedule.mjs';
import { retryOperation } from './retry.mjs';
import { sourceBatch } from './source-batch.mjs';
import { approveReview, reviewHold } from './review-gates.mjs';

export async function executeWorkflow(request, runtime, stopped = () => false) {
  const read = () => runtime.read(request.canvasId);
  if (request.action === 'h3-options') return runtime.h3Options();
  if (request.action === 'video-options') return runtime.videoOptions();
  if (request.action === 'load') return runtime.load(await read());
  if (request.action === 'configure') return runtime.configure(await read(), request.kind, request.value);
  let doc = await read(), binding = workflowBinding(doc);
  if (!binding) throw new Error('请先加载模式');
  // Validate the live graph before importing a file or starting generation.
  const order = executionOrder(doc, { only: request.stage, lane: request.kind });
  // Without an export step a run cannot finish a source, so it never advances or archives the directory.
  const partial = Boolean(request.stage || request.kind) || !order.includes('delivery');
  const previous = binding.controller.metadata.pluginData?.redrawRun;
  if (previous?.operationId === request.operationId && previous.status === 'succeeded') return previous;
  let files = partial
    ? [await runtime.sourceForStep?.(doc, previous?.completed || []) || null]
    : await runtime.sources(doc, binding.settings);
  const directory = doc.sourceDirectory || '';
  // Single-step actions share the current video's progress with the full run.
  let run = previous && previous.directory === directory ? structuredClone(previous) : { steps: {}, completed: [...(previous?.completed || [])], archives: { ...previous?.archives } };
  run.directory = directory;
  if (!partial && directory) {
    run.batch = sourceBatch(files, run, directory, binding.settings.videoLimit);
    files = run.batch.files;
  }
  // Reviews belong to 一键开始 and only when the canvas turns them on (off by default: the user judges the finished
  // video). A single step or the asset line is the user's own explicit choice, and an open review stays open
  // through it until the next 一键开始 approves it.
  const full = !request.stage && !request.kind, reviewing = full && binding.settings.reviewStops === true;
  if (full) { run = approveReview(run, previous); delete run.waiting; }
  run = { ...run, operationId: request.operationId, stage: request.stage, kind: request.kind, status: 'running', error: '', updatedAt: new Date().toISOString() };
  let publishing = Promise.resolve();
  const publish = () => {
    const snapshot = structuredClone(run);
    const pending = publishing.then(async () => {
      await runtime.updateRun(request.canvasId, snapshot);
      runtime.progress?.(snapshot);
    });
    publishing = pending.catch(() => {});
    return pending;
  };
  const finishSource = async file => {
    if (!runtime.finishSource) return;
    run.archives ||= {};
    if (run.archives[file.identity]) return;
    run.archives[file.identity] = await runtime.finishSource(file);
    await publish();
  };
  await publish();
  try {
    for (const file of files) {
      if (stopped()) break;
      if (file && run.completed.includes(file.identity)) { await finishSource(file); continue; }
      if (file) {
        await runtime.importSource(await read(), file);
        if (run.sourceIdentity !== file.identity) { run.steps = {}; run.reviews = {}; delete run.waiting; }
        run.sourceIdentity = file.identity; run.sourceName = file.name;
        await publish();
      } else if (await runtime.ensureSource?.(await read())) {
        run.steps = {}; run.reviews = {}; delete run.waiting;
        await publish();
      }
      // Re-read the graph at every boundary. Never cache a model or prompt across steps.
      await scheduleWorkflow(read, request, async stage => {
        const doc = await read(), binding = workflowBinding(doc), node = binding.stages[stage];
        const basis = await runtime.basis(doc, node, stage);
        const old = run.steps[stage];
        if (old?.status === 'succeeded' && old.basis === basis && await runtime.delivered(doc, stage)) return;
        // The original receipt survives status/config changes and process restarts.
        // Only a completed stage may create a new attempt for edited inputs.
        const receiptId = old && (old.status !== 'succeeded' || old.basis === basis) ? old.receiptId || old.basis : basis;
        const continuing = previous?.operationId === request.operationId && old?.basis === basis;
        run.steps[stage] = { ...(continuing ? old : {}), status: continuing ? old.status : 'running',
          basis, receiptId, nodeId: node?.id, startedAt: old?.startedAt || new Date().toISOString() };
        await publish();
        // A blocked input belongs to the selected step and never starts its upstream.
        try {
        const step = run.steps[stage];
        const retryOptions = { publish, delay: ms => runtime.delay(ms), stopped };
        const retryItem = (id, operation) => {
          step.items ||= {};
          const state = step.items[id] ||= {};
          return retryOperation(operation, { ...retryOptions, state });
        };
        const observeQueue = async queue => {
          if (JSON.stringify(step.queue) === JSON.stringify(queue)) return;
          step.queue = queue;
          await publish();
        };
        // Validation, execution and collection all get the initial try plus
        // three retries. Exhausted item budgets never multiply at stage level.
        const result = await retryOperation(async attempt => {
          const latest = await read(), target = workflowBinding(latest).stages[stage];
          await runtime.validateStep?.(latest, stage);
          if (target) for (const input of inputsOf(latest, target)) {
            if (input.metadata?.status === 'loading') throw new Error('上游仍在处理：' + input.title);
          }
          return runtime.execute(stage, { request, basis, receiptId, attempt, stopped, retryItem, observeQueue });
        }, { ...retryOptions, state: step });
        const current = await read();
        const completedBasis = await runtime.basis(current, workflowBinding(current).stages[stage], stage);
        run.steps[stage] = { ...run.steps[stage], basis: result?.completedBasis || completedBasis, status: 'running', result, finishedAt: new Date().toISOString() };
        if (result?.completedBasis && result.completedBasis !== completedBasis) throw new Error('该步骤执行期间规则或上游已改变，原结果已保留；请核对后重新执行本步');
        run.steps[stage].status = 'succeeded';
        if (result?.nextStepIssue) {
          const { stage: next, ...issue } = result.nextStepIssue;
          run.steps[next] = { ...run.steps[next], ...issue, status: 'failed' };
        }
        await publish();
        } catch (error) {
          if (stopped() && error.flowCode === 'flow-stopped') throw error;
          run.steps[stage] = {...run.steps[stage], status: 'failed', error: error.message};
          await publish();
          throw error;
        }
      }, stopped, (stage, order) => reviewing ? reviewHold(run, order, stage) : null);
      if (stopped()) break;
      if (file && !partial) {
        // Persist success before touching the original. Archival failure may be
        // retried, but can never cause another generation of this source.
        run.completed.push(file.identity); await publish(); await finishSource(file);
      }
    }
    if (!partial && run.batch && !stopped()) run.batch.status = 'succeeded';
    run.status = stopped() ? 'stopped' : 'succeeded'; await publish(); return run;
  } catch (error) {
    if (error.flowCode === 'workflow-confirmation') {
      run.status = 'waiting'; run.waiting = error.waiting; run.error = '';
      await publish(); return run;
    }
    if (stopped() && error.flowCode === 'flow-stopped') {
      run.status = 'stopped'; run.error = '';
      for (const step of Object.values(run.steps)) if (['running', 'retrying'].includes(step.status)) step.status = 'pending';
      await publish(); return run;
    }
    run.status = 'failed'; run.error = error.message;
    for (const step of Object.values(run.steps)) if (['running', 'retrying'].includes(step.status)) { step.status = 'failed'; step.error = error.message; }
    await publish(); throw error;
  }
}

export function replaceRun(controller, run) {
  const result = settingsPatch(controller, {});
  result.metadata.pluginData.redrawRun = structuredClone(run);
  return result;
}
