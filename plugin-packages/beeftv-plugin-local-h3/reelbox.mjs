import { failed, fileName, mediaBlob, ordered } from './common.mjs';
import { cloudMessage } from './cloud-http.mjs';
import { referencePrompt } from './reference-prompt.mjs';
import { selectedPresets } from './reelbox-catalog.mjs';
import { reelboxJSON, resultURL, uploadReference } from './reelbox-http.mjs';

async function catalog(ctx) { return selectedPresets(await reelboxJSON(ctx, 'presets')); }

export async function models(ctx) { return (await catalog(ctx)).map(entry => entry.model); }

function jobId(value) {
  const id = String(value ?? '');
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(id)) throw new Error('H3 服务未返回有效任务号，请保留原请求身份核对');
  return id;
}

async function taskState(job, ctx) {
  const id = jobId(job?.id);
  if (job.status === 'failed' || job.status === 'cancelled') return { taskId: id,
    status: job.status === 'failed' ? 'failed' : 'cancelled', message: cloudMessage(job.error?.message || job.error || 'H3 任务未完成', ctx) };
  if (['pending', 'running'].includes(job.status)) return { taskId: id, status: 'processing' };
  if (job.status !== 'done') throw new Error('H3 任务状态无法识别，请继续查询原任务');
  if (job.has_video !== true) throw new Error('H3 任务已完成但视频尚未就绪，请继续取回原任务');
  return { taskId: id, status: 'succeeded', result: { videos: [{ url: await resultURL(ctx, id), mimeType: 'video/mp4', ephemeral: true }] } };
}

export async function submit(request, ctx) {
  let body, identity;
  try {
    identity = request.extra?.idempotencyKey;
    if (!identity || typeof identity !== 'string') throw new Error('本次生成缺少稳定的请求身份，尚未提交');
    if (!request.model?.trim() || !request.prompt?.trim()) throw new Error('请选择模型并填写分镜内容');
    const entry = (await catalog(ctx)).find(entry => entry.model.id === request.model);
    if (!entry) throw new Error('所选 H3 能力当前不可用，请重新读取模型');
    const images = ordered(request.images), audios = ordered(request.audios), videos = ordered(request.videos);
    const prompt = referencePrompt(request.prompt, images, audios, { videos });
    const refs = {};
    for (const [kind, items, field] of [['image', images, 'images'], ['video', videos, 'ref_videos'], ['audio', audios, 'ref_audios']]) {
      refs[field] = [];
      for (const [index, item] of items.entries()) {
        try {
          const blob = mediaBlob(item, kind, Infinity);
          refs[field].push(await uploadReference(ctx, blob, kind, fileName(blob)));
        } catch (error) {
          const label = { image: '张参考图', video: '份参考视频', audio: '份参考音频' }[kind];
          throw new Error(`第 ${index + 1} ${label}：${cloudMessage(error.message, ctx)}`);
        }
      }
    }
    const item = entry.item;
    body = { [item.family === 'template' ? 'workflow_id' : 'preset']: item.name, prompt,
      seconds: request.duration ?? item.default_seconds, ...refs, client_request_id: identity };
    // Recipe dimensions are locked. Templates can use their declared canvas or its portrait counterpart.
    let width = item.width || item.canvas_width, height = item.height || item.canvas_height;
    if (item.family === 'template' && request.aspectRatio) {
      const [w, h] = request.aspectRatio.split(':').map(Number);
      if (w > 0 && h > 0 && (w < h) !== (width < height)) [width, height] = [height, width];
    }
    body.width = width; body.height = height;
    const seed = request.providerOptions?.['reelbox-h3']?.seed;
    if (seed !== undefined) body.seed = seed;
  } catch (error) { return failed(new Error(cloudMessage(error.message, ctx)), ctx); }
  let receipt;
  try { receipt = await reelboxJSON(ctx, 'jobs', { body, idempotencyKey: identity }); }
  catch (error) {
    if ([400, 401, 402, 403, 404, 409, 413, 415, 422, 429].includes(error.status)) return failed(error, ctx);
    // An interrupted response may have accepted the order. Recover by identity, never create another order.
    try { receipt = await reelboxJSON(ctx, 'jobs/by-request/' + encodeURIComponent(identity)); }
    catch { throw new Error(cloudMessage(error.message, ctx)); }
  }
  return taskState(receipt.job, ctx);
}

export async function query(id, _request, ctx) {
  jobId(id);
  const response = await reelboxJSON(ctx, 'jobs/' + encodeURIComponent(id));
  if (jobId(response.job?.id) !== id) throw new Error('H3 回执不属于原任务，停止回填');
  return taskState(response.job, ctx);
}
