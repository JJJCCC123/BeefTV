import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseAudio, parseFrames } from './sampled-contract.mjs';
import { asrPayload, parseAsr } from './audio-recognition.mjs';

export const recognitionTimeoutMs = 300000;

export async function sendSampledRequest(config, prompt, media, signal) {
  let provider;
  try {
    const settings = JSON.parse(await readFile(config.providerSettings, 'utf8'));
    provider = settings.settings?.customProviders?.find(item => item.id === config.providerId);
    if (!provider?.apiKey || !provider?.apiUrl) throw new Error('所选识别模型连接不完整');
  } catch (error) { throw Object.assign(error, { submitted: false }); }
  const response = await fetch(provider.apiUrl.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST', headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(config.requestProtocol === 'openai-asr' ? asrPayload(config, media)
      : { model: config.model, stream: false, max_tokens: 14000, response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, ...media] }] }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(config.requestTimeoutMs ?? recognitionTimeoutMs)]),
  });
  try { return { status: response.status, raw: await response.text() }; }
  catch (error) { throw Object.assign(error, { responseStatus: response.status }); }
}

// Keep machine-readable transport causes, never upstream URLs, headers or keys.
function transportDiagnostic(error, startedAt) {
  const causes = [];
  const visit = (item, depth = 0) => {
    if (!item || depth > 4) return;
    const name = /^[A-Za-z][A-Za-z0-9]*Error$/.test(item.name) ? item.name : 'Error';
    const code = /^[A-Z][A-Z0-9_]{1,63}$/.test(item.code) ? item.code : undefined;
    causes.push({ name, ...(code ? { code } : {}) });
    visit(item.cause, depth + 1);
    for (const nested of item.errors ?? []) visit(nested, depth + 1);
  };
  visit(error);
  return { at: new Date().toISOString(), elapsedMs: Date.now() - Date.parse(startedAt), causes };
}

export function parseUnitResponse(raw, unit) {
  let response;
  try { response = JSON.parse(raw); }
  catch { throw new Error('识别回包不是完整 JSON，原响应已保留'); }
  const choice = response.choices?.[0];
  if (choice?.finish_reason !== 'stop') throw new Error('识别回包未正常结束，原文保留，不能作为完整结果');
  if (typeof choice.message?.content !== 'string') throw new Error('识别回包缺少正文');
  // Strict JSON: never salvage partial frame objects or invent missing fields.
  return { result: (unit.protocol === 'openai-asr' ? parseAsr : unit.kind === 'audio' ? parseAudio : parseFrames)(choice.message.content, unit),
    meta: { usage: response.usage, model: response.model, finishReason: choice.finish_reason } };
}

export async function recoverUnits(dir, journal) {
  for (const unit of journal.units) {
    if (!['running', 'uncertain', 'failed'].includes(unit.status)) continue;
    try {
      if (unit.responseStatus !== undefined && (unit.responseStatus < 200 || unit.responseStatus >= 300)) throw new Error(`识别请求返回HTTP ${unit.responseStatus}，原响应已保留`);
      Object.assign(unit, parseUnitResponse(await readFile(join(dir, unit.responseFile ?? `${unit.id}-response.json`), 'utf8'), unit));
      unit.status = 'completed'; delete unit.error; delete unit.diagnostic;
    } catch (error) {
      if (error.code === 'ENOENT' && unit.status !== 'failed') { unit.status = 'uncertain'; unit.error ||= '原请求回执未知，不自动重提'; }
      else if (error.code !== 'ENOENT') { unit.status = 'failed'; unit.error = error.message; }
    }
  }
}

export async function requestUnit(config, dir, unit, prompt, media, signal, send, save) {
  signal.throwIfAborted();
  await writeFile(join(dir, `${unit.id}-prompt.txt`), prompt);
  unit.attempt = (unit.attempt ?? 0) + 1;
  unit.responseFile = `${unit.id}-attempt-${unit.attempt}-response.json`;
  delete unit.responseStatus;
  unit.status = 'running'; unit.startedAt = new Date().toISOString(); await save();
  try {
    const response = await send(config, prompt, media, signal);
    await writeFile(join(dir, unit.responseFile), response.raw);
    unit.responseStatus = response.status;
    if (response.status < 200 || response.status >= 300) throw new Error(`识别请求返回HTTP ${response.status}，原响应已保留`);
    Object.assign(unit, parseUnitResponse(response.raw, unit));
    unit.status = 'completed'; delete unit.error; delete unit.diagnostic;
  } catch (error) {
    unit.responseStatus ??= error.responseStatus;
    const diagnostic = transportDiagnostic(error, unit.startedAt);
    const codes = diagnostic.causes.map(item => item.code).filter(Boolean);
    const notSent = error.submitted === false || codes.length > 0 && codes.every(code =>
      ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code));
    const received = unit.responseStatus !== undefined && error.responseStatus === undefined;
    const rejected = unit.responseStatus !== undefined && (unit.responseStatus >= 300 || unit.responseStatus < 200);
    unit.status = notSent || received || rejected ? 'failed' : 'uncertain';
    unit.diagnostic = { ...diagnostic, attempt: unit.attempt };
    unit.error = unit.status === 'uncertain' ? `原请求回执未知，不自动重提${codes.length ? `（${codes.join(' / ')}）` : ''}`
      : notSent ? `识别请求未能连接或尚未发出${codes.length ? `（${codes.join(' / ')}）` : ''}` : error.message;
    await writeFile(join(dir, `${unit.id}-attempt-${unit.attempt}-error.json`), JSON.stringify(unit.diagnostic, null, 2));
    await save();
    throw Object.assign(new Error(unit.error), { uncertain: unit.status === 'uncertain' });
  }
  await save();
}
