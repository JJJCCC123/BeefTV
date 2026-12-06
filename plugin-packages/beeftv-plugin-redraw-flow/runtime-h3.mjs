import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { hash, importFile } from './shared.mjs';
import { inputsOf, workflowBinding } from './model.mjs';
import { resumeH3Queue, recoverH3Item, h3QueueReader, ownedH3QueueIds, assertManagedH3Queue, h3QueueStatus } from './h3-queue.mjs';
import { assertVideoDraft } from './video-contract.mjs';
import { H3_POLL_INTERVAL } from './h3-observer.mjs';
import { h3Connection } from './h3-client.mjs';
import { h3ItemReceipt, h3FailureMessage, withH3Receipt } from './h3-progress.mjs';
import { resourceFile } from './resource-media.mjs';
export { h3Connection } from './h3-client.mjs';

const exec = promisify(execFile);
const choice = value => value && typeof value === 'object' ? value.value : value;
const visible = (spec, fields) => !spec.visibleWhen || spec.visibleWhen.oneOf.map(String).includes(String(fields[spec.visibleWhen.field]));

function h3Defaults(definition, saved = {}) {
  const fields = { ...saved };
  for (const [key, spec] of Object.entries(definition.configurableItems)) {
    if (spec.kind === 'file' || ['prompt','duration'].includes(key) || fields[key] !== undefined) continue;
    const value = spec.default ?? spec.choices?.map(choice)[0];
    if (value !== undefined) fields[key] = value;
  }
  return fields;
}

export function h3Capabilities(definition, fields) {
  fields = h3Defaults(definition, fields);
  const items = definition.configurableItems;
  const files = Object.values(items).filter(spec => spec.kind === 'file' && visible(spec, fields));
  const durations = (items.duration?.choices || []).map(choice).map(Number).filter(Number.isFinite);
  const min = durations.length ? Math.min(...durations) : items.duration?.min;
  const max = durations.length ? Math.max(...durations) : items.duration?.max;
  if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error('APP H3 工作流未提供可用的时长范围');
  return { operations: ['reference_to_video'], duration: { min, max, step: 1 },
    references: { minImages: 1, maxImages: files.filter(f => f.type === 'image').length, maxAudios: files.filter(f => f.type === 'audio').length },
    ratios: items.aspect_ratio?.choices?.map(choice), resolutions: items.resolution?.choices?.map(choice),
    defaultRatio: fields.aspect_ratio?.split(' ')[0], defaultResolution: fields.resolution, generateAudio: { default: true } };
}

export function h3Fields(definition, node, template) {
  const fields = { ...h3Defaults(definition, { ...template.metadata.appH3?.fields, ...node.metadata.appH3?.fields }),
    prompt: node.metadata.composerContent || node.metadata.prompt || node.metadata.videoSegmentPlan?.videoMotionPrompt,
    duration: Number(node.metadata.videoSegmentPlan?.outputSeconds ?? node.metadata.seconds) };
  if (!Number.isFinite(fields.duration) || fields.duration <= 0) throw new Error('分镜视频缺少已规划的有效时长');
  const items = definition.configurableItems;
  for (const [key, configured] of [['resolution', node.metadata.vquality], ['aspect_ratio', node.metadata.size]]) {
    if (!configured || !items[key]) continue;
    const actual = items[key].choices?.map(choice).find(c => String(c).toLowerCase().split(' ')[0] === String(configured).toLowerCase());
    if (actual === undefined) throw new Error('当前节点参数不受 APP H3 工作流支持：' + key);
    fields[key] = actual;
  }
  for (const [key, spec] of Object.entries(items)) {
    if (!visible(spec, fields) || spec.kind === 'file') { delete fields[key]; continue; }
    if (fields[key] !== undefined && spec.choices && !spec.choices.map(choice).map(String).includes(String(fields[key]))) throw new Error('APP H3 节点参数不在当前可选范围：' + key);
    const required = spec.required || (spec.requiredWhen && spec.requiredWhen.oneOf.map(String).includes(String(fields[spec.requiredWhen.field])));
    if (required && (fields[key] === undefined || fields[key] === '')) throw new Error('APP H3 节点缺少参数：' + key);
    if (fields[key] !== undefined && (spec.min !== undefined && Number(fields[key]) < spec.min || spec.max !== undefined && Number(fields[key]) > spec.max)) throw new Error('APP H3 节点参数不在当前可选范围：' + key);
  }
  if (!fields.prompt?.trim()) throw new Error('分镜视频缺少完整提示词');
  for (const key of Object.keys(fields)) if (!items[key]) throw new Error('APP H3 不支持此节点参数：' + key);
  return fields;
}

function inputIdentity(doc, node, template) {
  const binding = workflowBinding(doc);
  const refs = (node.metadata.referenceNodeIds || []).map(id => doc.nodes.find(n => n.id === id));
  const sources = inputsOf(doc, binding.controller).filter(n => n.type === 'video');
  return hash([node.metadata.model, node.metadata.appH3, template.metadata.appH3, node.metadata.size, node.metadata.vquality,
    node.metadata.composerContent, node.metadata.prompt, node.metadata.videoSegmentPlan, node.metadata.videoReferenceOrder,
    [...refs, ...sources].map(n => [n?.id, n?.type, n?.metadata?.storageKey]), 'voice-reference-independent-duration']);
}

export async function createAppH3(runtime, template, connection, observeQueue = async () => {}) {
  const transport = connection || await h3Connection(runtime), { call } = transport;
  const queueReader = transport.queue || h3QueueReader(call);
  const workflow = template.metadata.model.slice('app-h3::'.length);
  const definitions = await call('workflows');
  const definition = definitions.workflows?.find(w => w.name === workflow);
  if (!definition) throw new Error('APP H3 已不提供当前节点选定的工作流');
  const fields = template.metadata.appH3?.fields || {};
  const capability = h3Capabilities(definition, fields);
  const state = await importFile(join(runtime.boot.skills['manju-hit-redraw'], 'scripts/canvas-state.mjs'));
  const owned = queue => ownedH3QueueIds(dirname(runtime.task.directory), state, queue);
  const snapshot = async fresh => {
    const queue = await queueReader.read({ fresh });
    await observeQueue({ model: template.metadata.model, ...h3QueueStatus(queue) });
    return queue;
  };
  const patchNode = (id, executionId, update) => runtime.exclusive(async () => {
    runtime.checkStopped?.();
    const doc = await runtime.read(), binding = workflowBinding(doc), node = doc.nodes.find(n => n.id === id);
    if (!node || binding.controller.metadata.redrawWorkflow.executionId !== executionId
      || node.metadata.redrawOutput?.executionId !== executionId) throw new Error('原片或分镜已变化，停止旧视频回填，保留原任务');
    return runtime.commitUnlocked(doc, { ...doc, nodes: doc.nodes.map(n => n.id === id ? update(n) : n) });
  });
  return {
    catalog: { models: [{ id: template.metadata.model, fullKey: template.metadata.model, available: true, capabilityConfig: { video: capability } }] },
    submitGeneration: id => (transport.admit || (operation => operation()))(async () => {
      let doc = await runtime.read(), binding = workflowBinding(doc), node = doc.nodes.find(n => n.id === id);
      const executionId = binding.controller.metadata.redrawWorkflow.executionId;
      if (node?.metadata.model !== template.metadata.model) throw new Error('分镜模型刚发生变化，请重读当前节点后继续，尚未提交视频');
      if (node.metadata.storageKey) return { nodeId: id, executionId, done: true };
      const dir = join(runtime.task.directory, 'app-h3', hash([executionId, id]));
      await mkdir(dir, { recursive: true });
      const jobFile = join(dir, 'job.json');
      let job = await state.readJSON(jobFile);
      const inputHash = inputIdentity(doc, node, template);
      if (!job || (!job.queueId && job.state === 'prepared' && job.inputHash !== inputHash)) {
        assertVideoDraft(doc, node);
        const values = h3Fields(definition, node, template), files = {}, mapping = [];
        const imageIds = node.metadata.videoReferenceOrder || node.metadata.videoSegmentPlan.referenceNodeIds;
        if (!imageIds?.length) throw new Error('本段没有匹配的新资产');
        const slots = Object.entries(definition.configurableItems).filter(([,s]) => s.kind === 'file' && visible(s, values));
        const images = slots.filter(([,s]) => s.type === 'image');
        if (imageIds.length > images.length) throw new Error('本段资产超过 APP H3 实时槽位，需要重新拆段');
        for (const [i, imageId] of imageIds.entries()) {
          const image = doc.nodes.find(n => n.id === imageId);
          if (image?.metadata?.redrawOutput?.executionId !== executionId) throw new Error('本段引用了其他轮次的资产');
          files[images[i][0]] = await resourceFile(runtime, image);
          mapping.push({ nodeId: imageId, slot: images[i][0], number: i + 1 });
        }
        const audioSlots = slots.filter(([,s]) => s.type === 'audio');
        const voices = (node.metadata.referenceNodeIds || []).map(id => doc.nodes.find(n => n.id === id)).filter(n => n?.type === 'audio');
        if (voices.length > audioSlots.length) throw new Error('本段参考音色超过 APP H3 实时槽位');
        for (const [i, voice] of voices.entries()) files[audioSlots[i][0]] = await resourceFile(runtime, voice);
        if (!voices.length && (node.metadata.appH3?.audioMode ?? template.metadata.appH3?.audioMode) !== 'none') {
          if (!audioSlots.length) throw new Error('当前 APP H3 模式没有音色参考槽位');
          const sources = inputsOf(doc, binding.controller).filter(n => n.type === 'video');
          if (sources.length !== 1) throw new Error('原声音色参考缺少唯一原视频');
          const source = await resourceFile(runtime, sources[0]);
          const probe = JSON.parse((await exec(runtime.config.ffprobe, ['-v','error','-show_format','-show_streams','-of','json',source], { windowsHide: true })).stdout);
          if (!probe.streams.some(s => s.codec_type === 'audio')) throw new Error('原片没有可用音轨，无法提供音色参考');
          const range = node.metadata.videoSegmentPlan.sourceAudioRange;
          if (range && (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start || range.end > Number(probe.format.duration) + .05)) throw new Error('原声音色参考区间无效');
          const audio = join(dir, 'voice-reference.m4a');
          // Reference timbre is independent of the new performance's duration.
          // Without a known source range, retain the whole track rather than
          // guessing a dialogue location from newly planned segment lengths.
          await exec(runtime.config.ffmpeg, ['-y','-v','error', ...(range ? ['-ss', String(range.start)] : []),
            '-i',source, ...(range ? ['-t', String(range.end-range.start)] : []),
            '-vn','-ac','1','-c:a','aac','-b:a','96k',audio], { windowsHide: true });
          files[audioSlots[0][0]] = audio;
        }
        values.prompt = values.prompt.replace(/@\[node:([^\]]+)\]/g, (full, nodeId) => {
          const image = mapping.find(m => m.nodeId === nodeId);
          if (image) return `<Picture ${image.number}>`;
          const audio = voices.findIndex(n => n.id === nodeId);
          if (audio >= 0) return `<Audio ${audio+1}>`;
          throw new Error('分镜提示词引用了本段素材以外的节点，请先核对节点引用');
        });
        values.prompt += '\n\n【素材编号】\n' + mapping.map(m => `<Picture ${m.number}> 对应本段参考${m.number}`).join('\n');
        const audios = Object.keys(files).filter(key => definition.configurableItems[key].type === 'audio');
        values.prompt += audios.map((_,i) => `\n<Audio ${i+1}> 为${voices[i]?.title || '原声音色'}参考，仅参考声音特征，由模型生成新音轨。对白、歌词、语气、情绪、停顿、音效和音乐严格遵循本段分镜的声音规范及原文、顺序和实际重复次数，不复制参考录音的台词或时间轴；参考音频时长不决定生成时长。`).join('');
        await state.atomicJSON(join(dir,'fields.json'), values);
        await state.atomicJSON(join(dir,'files.json'), files);
        await state.atomicJSON(join(dir,'workflow-snapshot.json'), definition);
        const label = [doc.title || doc.name, node.metadata.videoSegmentPlan.videoLabel || node.title || id].filter(Boolean).join(' · ').replace(/[\r\n]/g, ' ').slice(0, 90);
        job = { ...job, canvasId: doc.id, executionId, nodeId: id, taskName: job?.taskName || 'redraw-' + hash([doc.id,executionId,id]).slice(0,24) + '-' + label,
          mapping, inputHash, state: 'prepared' };
        await state.atomicJSON(jobFile, job);
      }
      if (job.canvasId && job.canvasId !== doc.id) throw new Error('APP H3 原回执不属于当前画布，停止提交');
      if (!job.canvasId) { job.canvasId = doc.id; await state.atomicJSON(jobFile, job); }
      if (!job.queueId) {
        runtime.checkStopped?.();
        if (job.state === 'submitting') { const e = new Error('APP H3 入队回执待确认，已保留本次任务名，请核对客户端，不能重复入队'); e.uncertain = true; throw e; }
        const queue = await snapshot(true);
        assertManagedH3Queue(queue, await owned(queue));
        runtime.checkStopped?.();
        const latest = await runtime.read(), current = latest.nodes.find(n => n.id === id);
        if (!current || workflowBinding(latest).controller.metadata.redrawWorkflow.executionId !== executionId) throw new Error('原片或分镜已变化，停止旧视频提交');
        if (inputIdentity(latest, current, template) !== job.inputHash) throw new Error('分镜参数或参考素材刚发生变化，请重试当前分段；尚未提交新任务');
        assertVideoDraft(latest, current);
        job.state = 'submitting'; job.submittedAt = new Date().toISOString(); await state.atomicJSON(jobFile, job);
        const receipt = await call('enqueue', ['--workflow',workflow,'--fields-file',join(dir,'fields.json'),'--files-file',join(dir,'files.json'),'--name',job.taskName,'--dir',dir]);
        job.queueId = receipt.queueId || receipt.item?.queueId;
        if (!job.queueId) throw new Error('APP H3 未返回队列身份，请核对原队列，不重复入队');
        job.state = 'accepted'; job.acceptedAt = new Date().toISOString(); await state.atomicJSON(jobFile, job);
        await queueReader.invalidate();
      }
      // Reattach a persisted receipt after a crash between enqueue and canvas commit.
      await patchNode(id, executionId, current => {
        const previous = current.metadata.appH3Receipt?.queueId;
        if (previous && previous !== job.queueId && !job.history?.some(item => item.queueId === previous)) throw new Error('分镜任务已变化，保留原队列，不覆盖新任务');
        return withH3Receipt(current, { queueId: job.queueId, taskId: job.taskId, executionId });
      });
      runtime.checkStopped?.();
      const queue = await snapshot(true);
      await resumeH3Queue(call, queue, job.queueId, await owned(queue));
      return { nodeId: id, queueId: job.queueId, executionId, jobFile };
    }),
    collectGeneration: async ({ nodeId: id, queueId, executionId, jobFile }) => {
      const job = await state.readJSON(jobFile);
      if (job?.queueId !== queueId || job.nodeId !== id || job.executionId !== executionId) throw new Error('APP H3 原回执不匹配，停止取回，不重新提交');
      for (;;) {
        runtime.checkStopped?.();
        const doc = await runtime.read(), node = doc.nodes.find(n => n.id === id);
        if (job.canvasId && job.canvasId !== doc.id) throw new Error('APP H3 原回执不属于当前画布，停止取回');
        if (workflowBinding(doc).controller.metadata.redrawWorkflow.executionId !== executionId
          || node?.metadata.appH3Receipt?.queueId !== queueId) throw new Error('原片或分镜任务已变化，停止旧视频取回，保留原任务');
        if (node.metadata.appH3Receipt.phase === 'delivered' && node.metadata.storageKey?.startsWith('resource:')) {
          return { queueId, taskId: node.metadata.appH3Receipt.taskId, resourceId: node.metadata.storageKey.slice('resource:'.length) };
        }
        const queue = await snapshot(false);
        const item = await resumeH3Queue(call, queue, job.queueId, await owned(queue));
        let recoveryPhase;
        try { recoveryPhase = await recoverH3Item(call, job, item, next => state.atomicJSON(jobFile, next), runtime.now?.()); }
        catch (error) {
          if (!error.retryExhausted) throw error;
          const message = h3FailureMessage(item) + '；' + error.message;
          job.state = 'failed'; job.failedAt ||= new Date().toISOString();
          job.observation = { ...h3ItemReceipt(job, item), phase: 'failed' };
          await state.atomicJSON(jobFile, job);
          await patchNode(id, executionId, target => withH3Receipt(target, job.observation,
            { status: 'error', error: message, errorDetails: message }));
          throw Object.assign(new Error(message), { retryExhausted: true });
        }
        const observation = h3ItemReceipt(job, item);
        if (recoveryPhase) observation.phase = recoveryPhase;
        if (JSON.stringify(node.metadata.appH3Receipt) !== JSON.stringify(observation)
          || node.metadata.taskId || !node.metadata.generationDetached || node.metadata.status === 'error') {
          await patchNode(id, executionId, target => {
            if (target.metadata.appH3Receipt?.queueId !== queueId) throw new Error('分镜任务已变化，停止旧视频回填');
            return withH3Receipt(target, observation, { status: observation.phase === 'canceled' ? 'error' : 'loading' });
          });
        }
        job.observation = observation;
        await state.atomicJSON(jobFile, job);
        if (observation.phase === 'canceled') {
          job.state = 'failed'; await state.atomicJSON(jobFile, job);
          await patchNode(id, executionId, target => {
            if (target.metadata.appH3Receipt?.queueId !== queueId) throw new Error('分镜任务已变化，停止旧视频回填');
            return withH3Receipt(target, observation, { status: 'error', error: 'APP H3 原分镜任务已取消' });
          });
          throw Object.assign(new Error('APP H3 原分镜任务已取消，保留原任务'), { retryExhausted: true });
        }
        if (item.downloadPath) {
          const info = await stat(item.downloadPath);
          if (!info.isFile() || info.size === 0) throw new Error('APP H3 原结果文件尚未下载完整，稍后沿用原任务取回');
          let probe;
          try { probe = JSON.parse((await exec(runtime.config.ffprobe, ['-v','error','-show_format','-show_streams','-of','json',item.downloadPath], { windowsHide: true })).stdout); }
          catch { throw new Error('APP H3 原结果文件尚不可读取，稍后沿用原任务取回'); }
          if (!probe.streams?.some(s => s.codec_type === 'video') || !(Number(probe.format?.duration) > 0)) throw new Error('APP H3 原结果未包含完整视频');
          const result = await runtime.client.call('business_call', { tool: 'business_post_resources', filePath: item.downloadPath,
            body: { kind: 'video' }, operationId: 'redraw-h3-import-' + hash([doc.id, executionId, id, job.queueId]) });
          const resource = result.resource;
          if (!resource?.id) throw new Error('APP H3 视频取回后未能入库，继续时仅重试原文件入库');
          await patchNode(id, executionId, target => {
            if (target.metadata.appH3Receipt?.queueId !== queueId) throw new Error('分镜任务已变化，停止旧视频回填');
            return withH3Receipt(target, { ...observation, phase: 'delivered' }, { content: '/api/resources/' + resource.id + '/file',
              storageKey: 'resource:' + resource.id, status: 'idle', mimeType: resource.mimeType || 'video/mp4',
              durationMs: Math.round(Number(probe.format.duration) * 1000) });
          });
          job.state = 'delivered'; job.deliveredAt = new Date().toISOString(); await state.atomicJSON(jobFile, job);
          return { queueId: job.queueId, taskId: job.taskId, resourceId: resource.id };
        }
        await runtime.delay(H3_POLL_INTERVAL);
      }
    },
  };
}
