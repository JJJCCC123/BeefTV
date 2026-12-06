import { createHash } from 'node:crypto';
import { failed, fileName, mediaBlob, ordered, signal, taskId } from './common.mjs';
import { referencePrompt } from './reference-prompt.mjs';
import { cloudModel } from './cloud-catalog.mjs';
import { cloudEndpoint, cloudJSON, cloudMessage, transferURL } from './cloud-http.mjs';

export async function models(ctx) {
  const catalog = await cloudJSON(ctx, 'models');
  if (!Array.isArray(catalog.data)) throw new Error('云端服务未返回模型目录');
  return catalog.data.map(cloudModel).filter(Boolean);
}

async function upload(ctx, item, kind, index) {
  const label = { image: `第 ${index + 1} 张参考图`, audio: `第 ${index + 1} 份参考音频`, video: `第 ${index + 1} 份参考视频` }[kind];
  try {
    const blob = mediaBlob(item, kind, Infinity), bytes = Buffer.from(await blob.arrayBuffer());
    const digest = createHash('sha256').update(bytes).digest('hex');
    const receipt = await cloudJSON(ctx, 'uploads', { body: { filename: fileName(blob, digest), content_type: blob.type,
      byte_length: bytes.length, sha256: digest, reuse_existing: true } });
    const id = taskId(receipt.asset_id);
    if (!(receipt.reused === true && receipt.state === 'READY')) {
      const target = receipt.upload;
      if (target?.method !== 'PUT') throw new Error('云端服务未返回上传位置');
      // Signed storage uploads must never receive this service's API key.
      const response = await fetch(transferURL(target.url), { method: 'PUT', headers: target.headers || {},
        body: blob, redirect: 'error', signal: signal(ctx, 180000) });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`素材上传失败（${response.status}）`);
      const complete = await cloudJSON(ctx, 'uploads/' + encodeURIComponent(id) + '/complete', { body: {} });
      if (complete.state !== 'READY') throw new Error('云端素材尚未就绪');
    }
    return { asset_id: id, role: kind === 'image' && ['first_frame', 'last_frame'].includes(item.role) ? item.role : 'reference_' + kind };
  } catch (error) { throw new Error(label + '：' + cloudMessage(error.message, ctx)); }
}

export async function submit(request, ctx) {
  let body, idempotencyKey;
  try {
    cloudEndpoint(ctx);
    idempotencyKey = request.extra?.idempotencyKey;
    if (!idempotencyKey || typeof idempotencyKey !== 'string') throw new Error('本次生成缺少稳定的请求身份，尚未提交');
    if (!request.model?.trim() || !request.prompt?.trim()) throw new Error('请选择模型并填写分镜内容');
    const images = ordered(request.images), audios = ordered(request.audios), videos = ordered(request.videos);
    const options = request.providerOptions?.['hi-run-h3'] || {};
    // Alias numbering is resolved by the API from the real media, including
    // reference videos which may or may not contain their own audio track.
    const prompt = referencePrompt(request.prompt, images, audios, { videos, audioAliases: true });
    const inputs = [];
    for (const [kind, items] of [['image', images], ['video', videos], ['audio', audios]]) {
      for (const [index, item] of items.entries()) inputs.push(await upload(ctx, item, kind, index));
    }
    const parameters = {};
    for (const [key, value] of Object.entries({ duration: request.duration, resolution: request.resolution, aspect_ratio: request.aspectRatio,
      generate_audio: request.extra?.generateAudio ?? (request.generateAudio === true ? true : undefined),
      mute_reference_video: options.muteReferenceVideo, seed: options.seed })) {
      if (value !== undefined && value !== '') parameters[key] = value;
    }
    body = { model: request.model, prompt, inputs, parameters, optimize_prompt: options.optimizePrompt === true };
    if (images.some(item => ['first_frame', 'last_frame'].includes(item.role))) body.mode = 'frames_to_video';
  } catch (error) { return failed(new Error(cloudMessage(error.message, ctx)), ctx); }
  let receipt;
  try { receipt = await cloudJSON(ctx, 'generations', { body, idempotencyKey }); }
  catch (error) {
    // Explicit request rejections did not create a task. A timeout or server
    // fault may have done so: let the host preserve its submission-unknown state.
    if ([400, 401, 402, 403, 404, 409, 413, 415, 422, 429].includes(error.status)) return failed(error, ctx);
    throw error;
  }
  if (!receipt.id) throw new Error('云端未返回任务号，请核对服务端任务记录，不自动重复提交');
  return taskState(receipt, ctx);
}

async function taskState(task, ctx) {
  const id = taskId(task.id), status = task.status;
  if (['failed', 'cancelled', 'canceled'].includes(status)) return { taskId: id, status: status === 'failed' ? 'failed' : 'cancelled',
    message: cloudMessage(task.error?.message || task.failure_reason || '云端任务未完成', ctx) };
  if (status !== 'succeeded') {
    if (!['pending', 'queued', 'confirming', 'delayed', 'generating', 'finalizing', 'cancelling', 'processing', 'running', 'submitted'].includes(status)) throw new Error('云端任务状态无法识别，请保留原任务号继续查询');
    return { taskId: id, status: 'processing' };
  }
  const outputs = task.outputs?.filter(item => item.media_type === 'video') || [];
  if (!outputs.length) throw new Error('云端任务成功但尚未返回视频，请沿用原任务号取回');
  const videos = [];
  for (let output of outputs) {
    if (!output.download_url && output.asset_id) output = await cloudJSON(ctx, 'assets/' + encodeURIComponent(taskId(output.asset_id)));
    if (!output.download_url) throw new Error('原视频下载链接暂不可用，请继续取回原任务');
    videos.push({ url: transferURL(output.download_url), mimeType: output.content_type || 'video/mp4', ephemeral: true });
  }
  return { taskId: id, status: 'succeeded', result: { videos } };
}

export async function query(id, _request, ctx) {
  taskId(id);
  const task = await cloudJSON(ctx, 'generations/' + encodeURIComponent(id));
  if (task.id !== id) throw new Error('云端回执不属于原任务，停止回填');
  return taskState(task, ctx);
}
