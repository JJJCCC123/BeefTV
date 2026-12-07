import { signal } from './common.mjs';
import { cloudEndpoint, cloudMessage, transferURL } from './cloud-http.mjs';

export async function reelboxJSON(ctx, path, { body, idempotencyKey } = {}) {
  const response = await fetch(cloudEndpoint(ctx) + '/' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + ctx.config.apiKey, 'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'error', signal: signal(ctx, 90000) });
  let value;
  try { value = await response.json(); }
  catch {
    const error = new Error(`H3 服务返回了无法解析的响应（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  if (!response.ok || value.error) {
    const error = new Error(cloudMessage(value.message || value.error?.message || `H3 请求失败（${response.status}）`, ctx));
    error.status = response.status;
    error.reason = typeof value.error === 'string' ? value.error : '';
    throw error;
  }
  return value;
}

export async function uploadReference(ctx, blob, kind, name) {
  const receipt = await reelboxJSON(ctx, 'uploads/presign', { body: { name, size: blob.size, mime: blob.type, kind } });
  const targets = [...new Set([...(receipt.urls || []), receipt.url].filter(Boolean))];
  if (!receipt.key || !targets.length) throw new Error('H3 服务未返回素材上传地址');
  let failure;
  for (const target of targets) {
    ctx.signal?.throwIfAborted();
    try {
      // Storage must never receive the card credential, even on an alternate route.
      const response = await fetch(transferURL(target), { method: 'PUT', headers: { 'Content-Type': receipt.contentType || blob.type },
        body: blob, redirect: 'error', signal: signal(ctx, 180000) });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`素材直传失败（${response.status}）`);
      failure = undefined;
      break;
    } catch (error) { failure = error; }
  }
  if (failure) throw failure;
  const completed = await reelboxJSON(ctx, 'uploads/commit', { body: { key: receipt.key, name, kind } });
  if (!completed.item?.ref) throw new Error('H3 素材上传完成但尚未返回素材编号');
  return completed.item.ref;
}

export async function resultURL(ctx, id) {
  const address = cloudEndpoint(ctx) + '/jobs/' + encodeURIComponent(id) + '/video?download=1';
  const response = await fetch(address, { headers: { Authorization: 'Bearer ' + ctx.config.apiKey },
    redirect: 'manual', signal: signal(ctx, 90000) });
  await response.body?.cancel();
  if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.get('location')) {
    throw new Error(`H3 成片暂时无法下载（${response.status}），请继续取回原任务`);
  }
  const url = transferURL(new URL(response.headers.get('location'), address).href);
  if (url.includes(ctx.config.apiKey)) throw new Error('H3 成片地址包含凭据，停止下载');
  return url;
}
