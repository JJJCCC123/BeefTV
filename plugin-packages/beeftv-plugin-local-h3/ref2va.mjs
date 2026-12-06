import { randomUUID } from 'node:crypto';
import { workflow } from './workflow.mjs';
import { referencePrompt } from './reference-prompt.mjs';
import { endpoint, json, failed, fileName, mediaBlob, message, ordered, taskId } from './common.mjs';
import { duringSubmission, releaseIdleMemory } from './idle-memory.mjs';
export { releaseMemory } from './idle-memory.mjs';

export const model = { id: 'h3Ref2va', displayName: 'H3 Ref2VA · 本地分镜生成', capability: 'video' };

export async function verifyWorkflow(ctx, graph) {
  const info = await json(ctx, '/object_info');
  for (const node of Object.values(graph)) {
    const definition = info[node.class_type];
    if (!definition) throw new Error(`ComfyUI 缺少节点 ${node.class_type}，请安装后重启服务`);
    const fields = { ...definition.input?.required, ...definition.input?.optional };
    for (const field of ['unet_name', 'clip_name', 'vae_name', 'lora_name', 'model_name', 'selection', 'attention', 'scheduler', 'ref_image_size']) {
      const choices = fields[field]?.[0];
      if (field in node.inputs && Array.isArray(choices) && !choices.includes(node.inputs[field])) {
        throw new Error(`ComfyUI 的 ${node.class_type} 未找到 ${node.inputs[field]}，请核对模型及节点版本`);
      }
    }
  }
}

export async function models(ctx) {
  endpoint(ctx);
  await verifyWorkflow(ctx, workflow('readiness check', [], 5, false, 42, 'readiness', 'localFixed'));
  return [model];
}

export async function submit(request, ctx) {
  try { endpoint(ctx); } catch (error) { return failed(error, ctx); }
  return duringSubmission(ctx, () => submitLocal(request, ctx));
}

async function submitLocal(request, ctx) {
  let prepared;
  // 此段尚未向推理队列提交，失败可明确返回；提交后网络中断交给宿主标记“结果不明”。
  try {
    const images = ordered(request.images), audios = ordered(request.audios);
    const duration = request.duration || 5, ratio = request.aspectRatio || '16:9';
    const options = request.providerOptions?.['local-h3-ref2va'] ?? {};
    const recipe = options.recipe ?? 'localFixed', seed = options.seed ?? 42;
    const secondPass = options.secondPass === undefined ? false : options.secondPass;
    if (request.model !== model.id || request.videos?.length || images.some(item => item.role === 'mask')) throw new Error('请选择本地 H3 分镜生成并连接参考图');
    if (!request.prompt?.trim() || images.length < 1 || images.length > 9 || audios.length > 3) throw new Error('H3 需要提示词、1–9 张参考图，最多可附 3 份声音参考');
    if (!Number.isInteger(duration) || duration < 3 || duration > 15 || !['16:9', '9:16'].includes(ratio) || !['720p', undefined, ''].includes(request.resolution)) throw new Error('本地 H3 支持 3–15 秒、720p、16:9 或 9:16');
    if (request.extra?.generateAudio === false) throw new Error('本地 H3 工作流保留原生音频，请保留声音');
    if (!['localFixed', 'realism06', 'officialRef2v'].includes(recipe) || !Number.isSafeInteger(seed) || seed < 0) throw new Error('H3 配方或种子无效');
    if (typeof secondPass !== 'boolean') throw new Error('720p 二采精修开关必须为布尔值');
    const id = randomUUID();
    const prompt = referencePrompt(request.prompt, images, audios);
    const graph = workflow(prompt, [], duration, ratio === '9:16', seed, 'beeftvH3' + id.replaceAll('-', ''), recipe, secondPass);
    const blobs = [...images.map(item => mediaBlob(item, 'image', 30 * 1024 * 1024)), ...audios.map(item => mediaBlob(item, 'audio', 30 * 1024 * 1024))];
    const names = blobs.map((blob, index) => fileName(blob, `${id}reference${index + 1}`));
    await verifyWorkflow(ctx, graph);
    const media = [];
    for (const [index, blob] of blobs.entries()) {
      const form = new FormData();
      form.append('image', blob, names[index]);
      form.append('overwrite', 'false');
      const saved = await json(ctx, '/upload/image', { method: 'POST', body: form }, 90000);
      const path = (saved.subfolder ? saved.subfolder + '/' : '') + saved.name;
      if (typeof saved.name !== 'string' || !saved.name || path.startsWith('/') || path.split(/[\\/]/).some(part => part === '..')) throw new Error('ComfyUI 返回的素材路径无效');
      const audio = index >= images.length;
      media.push({ kind: audio ? 'audio' : 'picture', file: path + ' [input]', name: (audio ? 'Audio ' : 'Picture ') + (audio ? index - images.length + 1 : index + 1) });
    }
    graph['10'].inputs.media_state = JSON.stringify(media);
    prepared = { id, graph };
  } catch (error) {
    return failed(error, ctx);
  }
  let receipt;
  try {
    receipt = await json(ctx, '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt_id: prepared.id, client_id: 'beeftvLocalH3', prompt: prepared.graph }) });
  } catch (error) {
    if ([400, 422].includes(error.status)) return failed(error, ctx);
    throw error;
  }
  if (receipt.prompt_id !== prepared.id) throw new Error('ComfyUI 回执与原任务号不一致，请核对队列，不自动重发');
  return { taskId: prepared.id, status: 'processing' };
}

export async function query(id, _request, ctx) {
  taskId(id);
  const history = (await json(ctx, '/history/' + encodeURIComponent(id)))[id];
  if (!history) {
    const queue = await json(ctx, '/queue');
    const present = [queue.queue_running, queue.queue_pending].some(items => items?.some(item => item[1] === id));
    if (!present) throw new Error('ComfyUI 尚未找到原任务，请核对历史记录；不会重新提交');
    return { taskId: id, status: 'processing' };
  }
  if (history.status?.status_str === 'error') {
    const failure = history.status.messages?.find(item => item[0] === 'execution_error');
    await releaseIdleMemory(ctx);
    return { taskId: id, status: 'failed', message: message(failure?.[1], '本地 H3 执行被中断，请查看 ComfyUI 日志') };
  }
  if (!history.status?.completed) return { taskId: id, status: 'processing' };
  await releaseIdleMemory(ctx);
  const video = history.outputs?.['40']?.gifs?.find(item => typeof item.filename === 'string' && item.filename.endsWith('-audio.mp4'));
  if (!video) return { taskId: id, status: 'failed', message: 'H3 已执行，但没有返回带原生音轨的视频' };
  const params = new URLSearchParams({ filename: video.filename, subfolder: video.subfolder ?? '', type: 'output' });
  return { taskId: id, status: 'succeeded', result: { videos: [{ url: endpoint(ctx) + '/view?' + params, mimeType: 'video/mp4', ephemeral: true }] } };
}
