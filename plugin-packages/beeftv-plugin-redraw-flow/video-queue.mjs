import { serialExecutor } from './shared.mjs';
import { flowFault } from './faults.mjs';

// Admission is ordered, collection overlaps. The existing upstream/backend
// queue owns GLOBAL concurrency; this lane never reserves imaginary local slots.
export async function runVideoQueue(ids, { submit, collect, retryItem, stopped = () => false }) {
  const admission = serialExecutor();
  let failure;
  const results = await Promise.allSettled(ids.map(id => retryItem(id, async () => {
    const receipt = await admission(async () => {
      if (stopped()) throw flowFault('flow-stopped', '已停止后续视频提交，已受理任务和结果保留。');
      if (failure) throw Object.assign(new Error('其他分段重试已耗尽，停止追加视频；原任务保留。'), { retryExhausted: true });
      return submit(id);
    });
    return receipt.done ? receipt : collect(receipt);
  }).catch(error => { failure ||= error; throw error; })));
  if (stopped()) throw flowFault('flow-stopped', '已停止后续视频提交，已受理任务和结果保留。');
  if (failure) throw failure;
  return results.map(result => result.value);
}
