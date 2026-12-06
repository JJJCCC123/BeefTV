import { flowFault } from './faults.mjs';

export const maxRetries = 3;

// All stages use the same budget. Callers must resume their persisted receipt;
// retrying an observation never authorizes a second upstream submission.
export async function retryOperation(operation, { state = {}, publish = async () => {}, delay = async () => {}, stopped = () => false } = {}) {
  if (state.exhausted) throw Object.assign(new Error(state.error), { retryExhausted: true, flowCode: state.reason });
  let resumeAttempt = state.status === 'running' && state.attempt > 0;
  while (true) {
    if (stopped()) throw flowFault('flow-stopped', '已停止执行，原任务与结果保留。');
    state.attempt = (state.attempt || 0) + (resumeAttempt ? 0 : 1);
    resumeAttempt = false;
    state.retryCount = state.attempt - 1;
    state.status = 'running';
    await publish();
    try {
      const result = await operation(state.attempt);
      state.status = 'succeeded';
      delete state.error;
      return result;
    } catch (error) {
      if (stopped() || error.flowCode === 'flow-stopped') throw error;
      state.error = error.message;
      state.reason = error.flowCode;
      // A backend-confirmed hold is not another generation attempt. In
      // particular an uncertain receipt must never spend a fake retry budget.
      if (error.retryable === false || error.retryExhausted || state.attempt > maxRetries) {
        state.status = 'failed';
        if (error.retryable !== false) {
          state.exhausted = true;
          error.retryExhausted = true;
        }
        await publish();
        throw error;
      }
      state.status = 'retrying';
      await publish();
      await delay(1000 * state.attempt);
    }
  }
}
