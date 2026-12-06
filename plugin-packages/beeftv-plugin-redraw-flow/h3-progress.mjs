export function h3ItemPhase(item) {
  if (item.downloadPath) return 'ready';
  if (['canceled', 'cancelled'].includes(item.status)) return 'canceled';
  if (['failed', 'error'].includes(item.status)) {
    if (item.retryAt) return 'queued';
    const accepted = item.taskId || item.queueTaskId || item.serverAccepted;
    return accepted && !['remote_task_failed', 'remote_missing', 'definite_program_error'].includes(item.failure?.reason)
      ? 'checking' : 'failed';
  }
  if (item.downloading || ['completed', 'success', 'succeeded'].includes(item.status)) return 'downloading';
  if (item.queueing || /QUEUED|PENDING|WAITING/.test(item.backendStatus || '')) return 'queued';
  if (item.taskId || item.queueTaskId || item.serverAccepted) return 'generating';
  if (item.retryAt) return 'queued';
  return ['pending', 'queued', 'waiting'].includes(item.status) ? 'queued' : 'submitting';
}

export function h3FailureMessage(item) {
  const reasons = { remote_task_failed: '云端生成失败', remote_missing: '云端任务不存在',
    network_failed: '查询或提交网络失败', upstream_error: '云端网关暂时不可用',
    upload_failed: '参考素材上传失败', capacity_full: '云端通道已满',
    session_invalid: '客户端授权已失效', validation_failed: '云端拒绝任务参数',
    rate_limited: '云端请求受限', definite_program_error: '云端执行出错' };
  const failure = item.failure || {};
  const details = [Number.isInteger(failure.httpStatus) ? 'HTTP ' + failure.httpStatus : '',
    /^[A-Z\d_]{1,50}$/i.test(String(failure.businessCode || '')) ? 'code ' + failure.businessCode : ''].filter(Boolean);
  return (reasons[failure.reason] || '客户端任务失败，等待核对原任务') + (details.length ? '（' + details.join(' / ') + '）' : '');
}

export function h3ItemReceipt(job, item) {
  return { queueId: job.queueId, executionId: job.executionId,
    ...(item.taskId ? { taskId: item.taskId } : {}),
    ...(item.queueTaskId ? { queueTaskId: item.queueTaskId } : {}),
    phase: h3ItemPhase(item),
    ...(Number.isFinite(item.progress) ? { progress: item.progress } : {}),
    ...(job.retryCount ? { retryCount: job.retryCount } : {}),
    ...(item.retryAt ? { retryAt: item.retryAt } : {}),
    ...(item.failure ? { failure: { reason: item.failure.reason, stage: item.failure.stage }, error: h3FailureMessage(item) } : {}) };
}

const replacedAttemptFields = new Set([
  'generationSubmissionState', 'generationFailure', 'generationPreflightError', 'generationErrorCode',
  'generationErrorSummary', 'generationProviderCode', 'generationOutputNodeIds', 'retryOf', 'attemptGroupId',
  'failedPromptFingerprint', 'failedInputFingerprint', 'resourceReloadAvailable', 'processingLabel', 'progress',
  'error', 'errorDetails',
]);

// The client receipt owns this attempt. Leaving a native task binding behind
// lets its failure projection overwrite the new client's running state.
export function withH3Receipt(node, receipt, fields = {}) {
  const metadata = Object.fromEntries(Object.entries(node.metadata || {})
    .filter(([key]) => !/^task[A-Z]/.test(key) && !replacedAttemptFields.has(key)));
  return { ...node, metadata: { ...metadata,
    generationExecutor: { pluginId: 'local-redraw-flow', id: 'h3-video' }, generationDetached: true,
    status: 'loading', error: '', errorDetails: '', appH3Receipt: receipt, ...fields,
  } };
}
