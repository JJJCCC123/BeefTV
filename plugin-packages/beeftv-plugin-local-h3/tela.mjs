import { endpoint, failed, json, taskId } from './common.mjs';
import { ensureTela } from './tela-launcher.mjs';

export async function models(ctx) {
  await ensureTela(ctx);
  return json(ctx, '/models');
}

export async function submit(request, ctx) {
  await ensureTela(ctx);
  // The bridge persists acceptance before returning. Transport failures remain
  // unknown to the host; a stable idempotency key prevents duplicate renders.
  try {
    return await json(ctx, '/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) }, 90000);
  } catch (error) {
    if ([400, 413, 415, 422].includes(error.status)) return failed(error, ctx);
    throw error;
  }
}

export async function query(id, _request, ctx) {
  taskId(id);
  await ensureTela(ctx);
  const result = await json(ctx, '/jobs/' + encodeURIComponent(id));
  if (result.status === 'succeeded') result.result = {
    videos: [{ url: endpoint(ctx) + '/jobs/' + encodeURIComponent(id) + '/video', mimeType: 'video/mp4', ephemeral: true }],
  };
  return result;
}

export async function releaseMemory(ctx) {
  await ensureTela(ctx);
  return (await json(ctx, '/free', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).released;
}
