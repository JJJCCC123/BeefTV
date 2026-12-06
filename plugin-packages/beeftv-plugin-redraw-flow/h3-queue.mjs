import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from './shared.mjs';
import { H3_POLL_INTERVAL } from './h3-observer.mjs';
import { maxRetries } from './retry.mjs';
import { h3ItemPhase } from './h3-progress.mjs';

const pending = item => ['pending', 'queued', 'waiting'].includes(item.status);

export function h3QueueStatus(queue) {
  const known = Number.isInteger(queue.concurrencyLimit) && queue.concurrencyLimit > 0
    && Number.isInteger(queue.occupied) && queue.occupied >= 0;
  return { dispatching: queue.dispatching === true,
    concurrencyLimit: known ? queue.concurrencyLimit : null, occupied: known ? queue.occupied : null,
    available: known ? Math.max(0, queue.concurrencyLimit - queue.occupied) : null,
    waiting: (queue.items || []).filter(pending).length };
}

// Many collectors observe the same client queue. Share a minute-long snapshot;
// mutations explicitly invalidate it, so an enqueue is never hidden by caching.
export function h3QueueReader(call, { shared, now = Date.now } = {}) {
  let snapshot, expires = 0, invalidating = Promise.resolve();
  return {
    invalidate: () => {
      snapshot = undefined; expires = 0;
      invalidating = invalidating.catch(() => {}).then(() => shared?.invalidate());
      return invalidating;
    },
    read: ({ fresh = false } = {}) => {
      if (fresh || !snapshot || now() >= expires) {
        const next = invalidating.catch(() => {}).then(() => shared ? shared.read(call, { fresh }) : call('queue'));
        snapshot = next; expires = now() + H3_POLL_INTERVAL;
        next.catch(() => { if (snapshot === next) snapshot = undefined; });
      }
      return snapshot;
    },
  };
}

// Read the ORIGINAL per-canvas receipts, not a second ownership ledger. They
// work across separate runner processes and are saved before queue-start.
export async function ownedH3QueueIds(root, state, queue) {
  const wanted = new Set((queue.items || []).filter(pending).map(item => item.queueId)), owned = new Set();
  if (queue.dispatching || !wanted.size) return owned;
  const directories = async path => {
    try { return (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory() && /^[a-f\d]{64}$/.test(entry.name)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  };
  for (const canvas of await directories(root)) {
    const jobs = join(root, canvas.name, 'app-h3');
    for (const dir of await directories(jobs)) {
      const job = await state.readJSON(join(jobs, dir.name, 'job.json'));
      if (job?.executionId && job.nodeId && dir.name === hash([job.executionId, job.nodeId]) && wanted.has(job.queueId)) owned.add(job.queueId);
    }
  }
  return owned;
}

export function assertManagedH3Queue(queue, owned = new Set()) {
  if (!queue.dispatching && queue.items?.some(item => pending(item) && !owned.has(item.queueId))) {
    throw new Error('APP H3 有其他等待任务，请在客户端启动队列后继续；不会自动启动无关任务');
  }
}

// The client owns the queue and performs retries on the SAME queueId. Never
// replace an accepted item via enqueue. The official CLI exposes no retry or
// redownload command; observe its own automatic retries instead of inventing one.
export async function recoverH3Item(_call, job, item, save, now = Date.now()) {
  const clientCount = Number.isSafeInteger(item.autoRetryCount) && item.autoRetryCount >= 0 ? item.autoRetryCount : undefined;
  if (clientCount !== undefined) {
    job.retryCount = (job.retryCount || 0) + Math.max(0, clientCount - (job.clientRetryCount || 0));
    job.clientRetryCount = clientCount;
  }
  if ((job.taskId || job.queueTaskId) && (item.taskId !== job.taskId || item.queueTaskId !== job.queueTaskId)) {
    job.history = [...(job.history || []), { queueId: job.queueId, taskId: job.taskId, queueTaskId: job.queueTaskId }];
  }
  // A retry can clear remote IDs; never mistake the previous attempt's ID for
  // the active one. History remains in the original persisted job.
  job.taskId = item.taskId;
  job.queueTaskId = item.queueTaskId;
  if (item.downloadPath || item.downloading || item.retryAt || !['failed','error','completed','success','succeeded'].includes(item.status)) {
    delete job.failureSeenAt;
    delete job.recoveryPending;
    await save(job);
    return;
  }
  const complete = ['completed','success','succeeded'].includes(item.status);
  if (h3ItemPhase(item) === 'checking') { await save(job); return 'checking'; }
  if (!complete && clientCount !== undefined && (job.retryCount || 0) >= maxRetries) {
    await save(job);
    throw Object.assign(new Error('APP H3 三次重试已耗尽，已停止；原任务和回执保留'), { retryExhausted: true });
  }
  if (complete) { await save(job); return 'downloading'; }
  // Give the client a full observation interval to schedule its retry. If it
  // remains terminal, stop locally and retain the receipt for manual recovery.
  if (!job.failureSeenAt) job.failureSeenAt = now;
  if (now - job.failureSeenAt < H3_POLL_INTERVAL) { await save(job); return 'checking'; }
  await save(job);
  throw Object.assign(new Error('APP H3 客户端仍显示失败，请在客户端核对原任务；回执保留，不重复提交'), { retryExhausted: true });
}

// Resuming the dispatcher is safe only when it cannot start unrelated work.
export async function resumeH3Queue(call, queue, queueId, owned = new Set([queueId])) {
  const item = queue.items?.find(i => i.queueId === queueId);
  if (!item) throw new Error('APP H3 原队列项不存在，请核对原任务，不重新提交');
  if (!queue.dispatching && pending(item)) {
    assertManagedH3Queue(queue, owned);
    await call('queue-start');
  }
  return item;
}
