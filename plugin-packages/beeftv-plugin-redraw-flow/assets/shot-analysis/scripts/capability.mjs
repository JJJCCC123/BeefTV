import { mkdir, readFile, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveInput } from './input.mjs';
import { CapabilityPublisher } from './canvas-output.mjs';
import { detect, groupShots, exportBatch, exportKeyframes, recognize, saveJson } from './pipeline.mjs';
import { exportShotMedia } from './shot-media.mjs';
import { mergeResults } from './result.mjs';
import { createProgressPublisher } from './progress.mjs';
import { recoverResponses } from './response-recovery.mjs';
import { runQueue } from './queue.mjs';
import { prepareFrames } from './sampled-media.mjs';
import { recognizeSampled, recoverSampledResponses, createRequestLimiter } from './sampled.mjs';
import { detectAudioPauses } from './audio-recognition.mjs';

async function readState(dir) {
  try { return JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

async function acquireLock(dir) {
  const path = join(dir, 'execution.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      return async () => { await handle.close(); await rm(path, { force: true }); };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const lock = JSON.parse(await readFile(path, 'utf8'));
      try { process.kill(lock.pid, 0); }
      catch (err) { if (err.code === 'ESRCH') { await rm(path); continue; } throw err; }
      throw new Error('相同拉片任务正在执行，请查看原任务进度，不能重复提交');
    }
  }
  throw new Error('无法取得拉片任务锁');
}

export async function executeCapability(task, config, mcp, defaultPrompt, overrides = {}) {
  const { signal = new AbortController().signal, ...operations } = overrides;
  signal.throwIfAborted();
  const action = task.action ?? 'preflight';
  if (!['preflight', 'local', 'run', 'status', 'publish'].includes(action)) throw new Error('未知拉片动作');
  if (action === 'status' && task.taskDirectory) {
    const saved = await readState(task.taskDirectory);
    if (!saved) throw new Error('未找到该拉片任务');
    return { ...saved.state, taskDirectory: task.taskDirectory };
  }
  const input = await resolveInput({ ...task, action }, config, mcp, defaultPrompt);
  signal.throwIfAborted();
  const base = { executionId: input.executionId, taskDirectory: input.dir, sourceNodeId: input.sourceNodeId, model: input.modelKey, duration: input.duration };
  if (action === 'preflight') return { ...base, stage: 'ready', message: '原片、音轨、工具及模型配置已检查；未调用模型', paidRequests: 0 };
  if (action === 'status') return { ...base, ...(await readState(input.dir))?.state ?? { stage: 'not_started' } };
  await mkdir(input.dir, { recursive: true });
  const release = await acquireLock(input.dir);
  try {
    const previous = await readState(input.dir);
    let manifest = previous?.manifest ?? null, batches = previous?.batches ?? [];
    let state = { ...previous?.state, ...base, stage: previous?.state?.stage ?? 'idle', running: true };
    // Existing tasks retain their recorded method and paid receipts.
    state.recognitionMethod = previous ? previous.state.recognitionMethod ?? 'continuous_av' : config.recognitionMethod ?? 'continuous_av';
    const sampled = ['sampled_av', 'sampled_asr'].includes(state.recognitionMethod);
    const runtime = { ...config, recognitionMethod: state.recognitionMethod, audioRecognition: input.audioRecognition, audioConnection: input.audioConnection,
      sourcePath: input.sourcePath, providerId: input.providerId, model: input.model, executionRules: input.prompt, retryFailed: task.retryFailed === true };
    if (sampled) runtime.limitSampledRequest = createRequestLimiter(config.concurrency ?? 1);
    const mediaOps = { detect, groupShots, exportBatch, exportKeyframes, recognize: sampled ? recognizeSampled : recognize,
      recoverResponses: sampled ? recoverSampledResponses : recoverResponses, prepareFrames, exportShotMedia, ...operations };
    const publisher = new CapabilityPublisher(mcp, input);
    let saveQueue = Promise.resolve();
    const save = () => {
      state.completed = batches.filter(b => b.status === 'completed').length;
      state.total = batches.length; state.shotCount = manifest?.shots.length ?? 0;
      const snapshot = structuredClone({ manifest, batches, state });
      const work = saveQueue.then(() => saveJson(join(input.dir, 'state.json'), snapshot));
      saveQueue = work.catch(() => {}); return work;
    };
    for (const b of batches) if (b.status === 'running') { b.status = 'uncertain'; b.error = '上次请求已中断，先核对原响应，不自动重提'; }
    await mediaOps.recoverResponses(input.dir, batches);
    await saveJson(join(input.dir, 'execution.json'), { ...input, action });
    delete state.error;
    try {
      if (action !== 'publish') {
        if (!manifest) {
          state.stage = 'detecting'; await save();
          manifest = await mediaOps.detect(runtime, input.dir, signal);
          batches = mediaOps.groupShots(manifest.shots, manifest.duration, config.targetSeconds, config.contextSeconds);
          await save();
        }
      }
      signal.throwIfAborted();
      if (!manifest) throw new Error('尚无本地拉片记录，不能回填');
      if (sampled && action === 'run' && !operations.recognize && batches.some(b => b.status === 'pending' || task.retryFailed === true && b.status === 'failed')) {
        state.stage = 'sampling'; await save();
        manifest.sampledFrames = await mediaOps.prepareFrames(runtime, input.dir, manifest, signal);
        if (state.recognitionMethod === 'sampled_asr' && !manifest.audioPauses) manifest.audioPauses = await detectAudioPauses(runtime, signal);
        await saveJson(join(input.dir, 'manifest.json'), manifest); await save();
      }
      runtime.manifest = manifest;
      state.stage = 'cutting'; await save();
      const media = await mediaOps.exportShotMedia(runtime, input.dir, manifest, signal);
      state.stage = 'publishing'; await save();
      if (input.canvasId) for (const shot of media.shots) { signal.throwIfAborted(); await publisher.upload(shot); await saveJson(join(input.dir, 'shot-media.json'), media); }
      state.resultPath = join(input.dir, '完整逐镜音画描述.md');
      state.manifestPath = join(input.dir, 'manifest.json');
      state.shotsDirectory = join(input.dir, 'shots');
      const publish = createProgressPublisher(input, media, publisher, signal);
      runtime.onSampledProgress = async (completed, total) => {
        state.sampledProgress = { completed, total }; await save();
        state.output = await publish(state, manifest, batches);
        await save();
      };
      if (action === 'run' && batches.some(b => b.status === 'pending' || task.retryFailed === true && b.status === 'failed')) {
          state.stage = 'recognizing'; await save();
          state.output = await publish(state, manifest, batches);
          delete state.publishError; await save();
          if (!sampled) for (const batch of batches) if (!batch.file) { signal.throwIfAborted(); await mediaOps.exportBatch(runtime, input.dir, batch, signal); await save(); }
          if (task.retryFailed === true) for (const b of batches) if (b.status === 'failed') b.status = 'pending';
          let publishBlocked = false;
          await runQueue(batches.filter(b => b.status === 'pending'), config.concurrency ?? 1, async batch => {
            signal.throwIfAborted();
            batch.status = 'running'; await save();
            try { signal.throwIfAborted(); await mediaOps.recognize(runtime, input.dir, batch, signal); batch.status = 'completed'; delete batch.error; }
            catch (e) { batch.status = e.uncertain || signal.aborted || /timeout|abort|fetch failed|terminated|ECONNRESET/i.test(e.message) ? 'uncertain' : 'failed'; batch.error = signal.aborted ? '用户已停止本次识别，原响应保留，未确认请求不自动重提' : e.message; }
            await save();
            if (!signal.aborted) {
              try { state.output = await publish(state, manifest, batches); delete state.publishError; }
              catch (e) { state.publishError = e.message; publishBlocked = true; }
              await save();
            }
          }, () => signal.aborted || publishBlocked);
      }
      signal.throwIfAborted();
      const result = mergeResults(manifest, batches);
      state.stage = result.complete ? 'completed' : action === 'local' ? 'local_completed' : 'incomplete';
      state.running = false;
      state.uncertain = batches.filter(b => b.status === 'uncertain').length;
      state.failed = batches.filter(b => b.status === 'failed').length;
      delete state.publishError;
      await save();
      try { state.output = await publish(state, manifest, batches); }
      catch (e) { signal.throwIfAborted(); state.publishError = e.message; }
      await save();
      return state;
    } catch (e) { state.stage = signal.aborted ? 'stopped' : 'failed'; state.running = false; state.error = signal.aborted ? '已停止执行，已完成批次和原响应保留' : e.message; await save(); return state; }
  } finally { await release(); }
}
