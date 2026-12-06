import { endpoint, json } from './common.mjs';

const submitting = new Map();
const releasing = new Map();

export async function duringSubmission(ctx, operation) {
  const key = endpoint(ctx);
  // A release already requested finishes before this connection accepts a new prompt.
  while (releasing.has(key)) await releasing.get(key).catch(() => {});
  submitting.set(key, (submitting.get(key) || 0) + 1);
  try { return await operation(); }
  finally {
    const count = submitting.get(key) - 1;
    if (count) submitting.set(key, count); else submitting.delete(key);
  }
}

export async function releaseMemory(ctx) {
  const key = endpoint(ctx);
  if (submitting.has(key)) return false;
  if (releasing.has(key)) return releasing.get(key);
  const release = (async () => {
    const queue = await json(ctx, '/queue');
    if (!Array.isArray(queue.queue_running) || !Array.isArray(queue.queue_pending)) throw new Error('ComfyUI 未返回有效队列，未释放显存');
    if (queue.queue_running.length || queue.queue_pending.length || submitting.has(key)) return false;
    // ComfyUI consumes these flags at an execution boundary. A client racing
    // us to enqueue a prompt cannot cause a running workflow to be interrupted.
    await json(ctx, '/free', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }) });
    return true;
  })();
  releasing.set(key, release);
  try { return await release; } finally { releasing.delete(key); }
}

export async function releaseIdleMemory(ctx) {
  try { return await releaseMemory(ctx); }
  catch (error) {
    // Memory cleanup cannot turn an already completed generation into failure.
    ctx.log?.('ComfyUI 空闲显存释放未完成：' + error.message);
    return false;
  }
}
