import { flowFault } from './faults.mjs';

export function videoLimit(value) {
  if (value === undefined || value === null || value === '') return null;
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 1) throw flowFault('directory-limit', '处理数量请填写正整数，留空表示全部。');
  return count;
}

export function sourceBatch(files, run, directory, limit) {
  const previous = run.batch;
  if (previous?.directory === directory && previous.status !== 'succeeded') {
    const current = new Map(files.map(file => [file.identity, file]));
    for (const file of previous.files) {
      if (!run.completed.includes(file.identity) && !current.has(file.identity)) {
        throw flowFault('directory-batch-changed', '本批尚未完成的原片已移动或发生变化，请恢复原片后继续；已完成结果保留。');
      }
    }
    return previous;
  }
  const pending = files.filter(file => !run.completed.includes(file.identity) || !run.archives?.[file.identity]);
  const count = videoLimit(limit);
  return { directory, limit: count, files: pending.slice(0, count ?? pending.length), status: 'running' };
}
