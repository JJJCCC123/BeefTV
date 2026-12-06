// The official local read API retains fields that the CLI's queue projection
// omits. Read it directly; submission, uploads and authentication stay in CLI.
export async function readH3Status(baseURL = 'http://127.0.0.1:5180') {
  let response;
  try {
    response = await fetch(new URL('/api/status', baseURL), {
      signal: AbortSignal.timeout(5000), redirect: 'error',
    });
  } catch { return null; }
  if (!response.ok) { await response.body?.cancel(); return null; }
  let queue;
  try { queue = await response.json(); } catch { return null; }
  if (!Array.isArray(queue?.items)) return null;
  return { dispatching: queue.dispatching, concurrencyLimit: queue.concurrencyLimit,
    occupied: queue.occupied, sessionValid: queue.sessionValid,
    items: queue.items.map(item => ({
      queueId: item.queueId, taskId: item.taskId, queueTaskId: item.queueTaskId,
      workflowName: item.workflowName, status: item.status,
      progress: item.progressKnown === false ? undefined : item.progress,
      backendStatus: item.backendStatus, queueing: item.queueing,
      queuePosition: item.queuePosition, queueAhead: item.queueAhead,
      serverAccepted: item.serverAccepted, autoRetryCount: item.autoRetryCount,
      retryAt: item.retryAt, downloading: item.downloading,
      createdAt: item.createdAt, completedAt: item.completedAt,
      url: Boolean(item.url), downloadPath: item.downloadPath,
      ...(item.failure ? { failure: { reason: item.failure.reason, stage: item.failure.stage,
        httpStatus: item.failure.httpStatus, businessCode: item.failure.businessCode } } : {}),
    })) };
}
