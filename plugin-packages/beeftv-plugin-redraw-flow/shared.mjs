import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { maxRetries } from './retry.mjs';
import { flowFault } from './faults.mjs';

export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const importFile = path => import(pathToFileURL(path).href);

export function serialExecutor() {
  let tail = Promise.resolve();
  return operation => {
    const pending = tail.then(operation);
    tail = pending.catch(() => {});
    return pending;
  };
}

// Replay only the SAME read or idempotent operation. A timeout never becomes a
// fresh paid submission. The original client has its own transport diagnostics.
export function retryingClient(client, delay) {
  return { ...client, call: async (tool, params) => {
    const replayable = Boolean(params?.operationId) || ['canvas.get', 'task.get', 'task.wait', 'model.catalog', 'canvas.generation.propose'].includes(tool);
    for (let attempt = 1; ; attempt++) {
      try { return await client.call(tool, params); }
      catch (error) {
        if (['generation_model_unavailable', 'generation_model_not_configured', 'generation_model_kind_mismatch'].includes(error.reason)) {
          throw Object.assign(flowFault('generation-model', error.message), { reason: error.reason, retryable: false });
        }
        if (!replayable || error.flowCode === 'canvas-conflict' || error.uncertain || error.retryable === false || attempt > maxRetries) throw error;
        await delay(1000 * attempt);
      }
    }
  } };
}
