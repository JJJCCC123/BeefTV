import { randomUUID } from 'node:crypto';

export function endpoint(ctx) {
  const url = new URL(ctx.config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('请填写本机服务根地址');
  }
  return url.origin;
}

export function signal(ctx, timeout = 30000) {
  return AbortSignal.any([AbortSignal.timeout(timeout), ...(ctx.signal ? [ctx.signal] : [])]);
}

export async function json(ctx, path, options = {}, timeout = 30000) {
  const response = await fetch(endpoint(ctx) + path, { ...options, redirect: 'error', signal: signal(ctx, timeout) });
  const body = await response.text();
  const value = body ? JSON.parse(body) : {};
  if (!response.ok) {
    const error = new Error(message(value, `本地服务请求失败（${response.status}）`));
    error.status = response.status;
    throw error;
  }
  return value;
}

export function message(value, fallback) {
  const text = typeof value === 'string' ? value : value?.exception_message ?? value?.error?.message ?? value?.error ?? value?.message;
  return typeof text === 'string' && text.trim() ? text.trim().slice(0, 600) : fallback;
}

export function ordered(items = []) {
  return [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function mediaBlob(media, kind, maxBytes) {
  const data = media.dataUrl || (media.url?.startsWith('data:') ? media.url : '');
  const match = /^data:([^;,]+);base64,([a-zA-Z0-9+/=\r\n]+)$/.exec(data);
  if (!match || !match[1].startsWith(kind + '/')) throw new Error('请先将参考素材导入工作区，使用本地内嵌素材传输');
  if (match[2].length > Math.ceil(maxBytes / 3) * 4 + 4) throw new Error('参考素材超过本地工作流的大小上限');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > maxBytes) throw new Error('参考素材为空或超过本地工作流的大小上限');
  return new Blob([bytes], { type: match[1] });
}

export function fileName(blob, prefix = randomUUID()) {
  const ext = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
    'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav', 'audio/x-pn-wav': 'wav', 'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
    'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
    'video/x-matroska': 'mkv', 'video/x-msvideo': 'avi',
  }[blob.type];
  if (!ext) throw new Error('本地工作流不支持该参考素材格式');
  return prefix + '.' + ext;
}

export function failed(error, ctx) {
  ctx.signal?.throwIfAborted();
  return { status: 'failed', message: error.message };
}

export function taskId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(value)) throw new Error('本地任务号无效');
  return value;
}
