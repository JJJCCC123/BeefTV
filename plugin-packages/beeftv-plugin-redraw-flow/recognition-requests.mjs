import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { saveJson } from './assets/shot-analysis/scripts/pipeline.mjs';
import { resolveModel } from './assets/shot-analysis/scripts/audio-recognition.mjs';
import { flowFault } from './faults.mjs';

export async function modelConnection(runtime, modelKey) {
  const { channels } = await runtime.client.call('model.catalog', { capability: 'text' });
  const split = modelKey?.indexOf('::') ?? -1;
  const channel = channels?.find(item => item.id === modelKey?.slice(0, split));
  const model = modelKey?.slice(split + 2);
  if (split < 0 || !channel?.models?.some(item => (item.modelKey || item.id) === model && item.available !== false)) {
    throw Object.assign(flowFault('recognition-model', '所选文字模型不可用，请检查节点模型和渠道'), { retryable: false });
  }
  const settings = JSON.parse(await readFile(runtime.config.providerSettings, 'utf8'));
  const { provider } = resolveModel(settings, modelKey);
  return { model, baseUrl: provider.apiUrl, apiKey: provider.apiKey, modelKey };
}

export async function readJSON(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// Persist before sending. A lost response never becomes an automatic second charge.
// Completed sibling requests remain reusable when just one batch fails.
export async function requestModel(job, name, connection, body) {
  await mkdir(job.dir, { recursive: true });
  const file = join(job.dir, name), fingerprint = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const previous = await readJSON(file + '.receipt.json');
  if (previous && previous.fingerprint !== fingerprint) throw stop('request-changed', '请求材料发生变化，请重新执行本步，原回执已保留');
  if (previous?.state === 'received') return responseText(await readJSON(file + '.response.json'));
  if (previous?.state === 'submitted') throw stop('recognition-uncertain', '原请求已发出但结果不明，未自动重提；请先核对原回执');
  if (previous?.state === 'failed' && !job.retry) throw flowFault('recognition-failed', previous.error);
  // Save the body without connection headers. Only image/audio data and the actual prompts belong here.
  await saveJson(file + '.request.json', { modelKey: connection.modelKey, body });
  const startedAt = new Date().toISOString(), start = performance.now();
  const receipt = { state: 'submitted', fingerprint, startedAt, modelKey: connection.modelKey };
  await saveJson(file + '.receipt.json', receipt);
  let response, raw;
  const clean = text => [connection.apiKey, connection.baseUrl].filter(Boolean)
    .reduce((value, secret) => value.replaceAll(secret, secret === connection.apiKey ? '[REDACTED]' : '[UPSTREAM]'), String(text));
  const cleanError = text => clean(text).replace(/https?:\/\/[^\s"<>]+/g, '[UPSTREAM]');
  try {
    response = await (job.runtime.fetch || fetch)(connection.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + connection.apiKey },
      body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(job.runtime.config.requestTimeoutMs || 300000),
        ...(job.runtime.signal ? [job.runtime.signal] : [])]),
    });
    raw = await response.text();
  } catch {
    job.runtime.checkStopped?.();
    throw stop('recognition-uncertain', '模型请求中断，结果不明，未自动重提；请先核对原回执');
  }
  const finished = { ...receipt, finishedAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - start), status: response.status };
  let value;
  try { value = JSON.parse(raw); } catch {
    await writeFile(file + '.response.txt', cleanError(raw));
    await saveJson(file + '.receipt.json', { ...finished, state: response.ok ? 'received' : 'failed',
      error: `模型返回 HTTP ${response.status}，响应不是有效 JSON：${cleanError(raw).slice(0, 4000)}` });
    if (response.ok) throw stop('recognition-incomplete', '模型响应不是有效 JSON，原响应已保留，停止后续步骤');
    throw flowFault('recognition-failed', `模型返回 HTTP ${response.status}：${cleanError(raw).slice(0, 4000)}`);
  }
  // Internal reasoning is neither the result nor an archive artifact.
  for (const choice of value?.choices || []) if (choice.message) {
    delete choice.message.reasoning; delete choice.message.reasoning_content; delete choice.message.reasoning_details;
  }
  const safe = JSON.parse((!response.ok || value?.error ? cleanError : clean)(JSON.stringify(value)));
  await saveJson(file + '.response.json', safe);
  if (!response.ok || value?.error) {
    const message = cleanError(value?.error?.message || value?.message || raw).slice(0, 4000);
    const error = `模型返回 HTTP ${response.status}：${message}`;
    await saveJson(file + '.receipt.json', { ...finished, state: 'failed', error });
    throw flowFault('recognition-failed', error);
  }
  await saveJson(file + '.receipt.json', { ...finished, state: 'received', usage: safe?.usage ?? '未返回', cost: safe?.cost ?? '未返回' });
  const text = responseText(safe);
  await writeFile(file + '.txt', text);
  return text;
}

function responseText(value) {
  const choice = value?.choices?.[0];
  if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string' || !choice.message.content.trim()) {
    throw stop('recognition-incomplete', `模型返回不完整（${choice?.finish_reason || '缺少正文'}），已保留返回，停止后续步骤`);
  }
  return choice.message.content;
}

export const stop = (code, message, problems) => Object.assign(flowFault(code, message), { retryable: false, ...(problems ? { problems } : {}) });
export function parseObject(text) {
  try { return JSON.parse(text.replace(/^\s*```(?:json)?\s*/, '').replace(/\s*```\s*$/, '')); }
  catch { throw stop('recognition-format', '模型未按 JSON 格式返回，原文已保留，请核对后决定是否重跑'); }
}

export async function parallelMap(items, limit, operation) {
  const values = new Array(items.length), errors = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      try { values[index] = await operation(items[index], index); }
      catch (error) { errors.push(error); }
    }
  }));
  if (errors.length) throw errors[0];
  return values;
}
