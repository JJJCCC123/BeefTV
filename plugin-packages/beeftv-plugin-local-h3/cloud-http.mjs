import { signal } from './common.mjs';

export function cloudEndpoint(ctx) {
  const url = new URL(ctx.config.baseUrl);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    || url.username || url.password || url.search || url.hash) throw new Error('请填写云端服务的 HTTPS API 地址');
  if (!ctx.config.apiKey?.trim()) throw new Error('请填写云端服务的 API Key');
  return url.href.replace(/\/$/, '');
}

export function cloudMessage(value, ctx) {
  let text = String(value || '云端服务请求失败');
  if (ctx.config.apiKey) text = text.replaceAll(ctx.config.apiKey, '[已隐藏]');
  return text.replace(/https?:\/\/[^\s<>"']+/g, '[服务地址]').slice(0, 800);
}

export function transferURL(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('云端服务未返回安全的素材传输地址');
  }
  if (url.username || url.password) throw new Error('云端素材地址包含无效凭据');
  return url.href;
}

export async function cloudJSON(ctx, path, { body, idempotencyKey } = {}) {
  const response = await fetch(cloudEndpoint(ctx) + '/' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + ctx.config.apiKey, 'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'error', signal: signal(ctx, 90000) });
  let value;
  try { value = await response.json(); }
  catch { throw new Error(`云端服务返回了无法解析的响应（${response.status}）`); }
  if (!response.ok || (value.error && !value.id)) {
    const error = new Error(cloudMessage(value.error?.message || `云端请求失败（${response.status}）`, ctx));
    error.status = response.status;
    throw error;
  }
  return value;
}
