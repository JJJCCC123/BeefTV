import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { saveJson } from './pipeline.mjs';
import { makeBoards, exportAudio, planAudio } from './sampled-media.mjs';
import { audioPrompt, framePrompt } from './sampled-contract.mjs';
import { assembleSampled } from './sampled-result.mjs';
import { recoverUnits, requestUnit, sendSampledRequest } from './sampled-request.mjs';
import { runQueue } from './queue.mjs';
import { audioRoute, planAsrAudio } from './audio-recognition.mjs';

export function createRequestLimiter(concurrency) {
  let active = 0;
  const waiting = [];
  return async run => {
    if (active >= concurrency) await new Promise(resolve => waiting.push(resolve));
    else active++;
    try { return await run(); }
    finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
}

export function planSampled(batch, manifest, config) {
  const prefix = `sampled-${batch.index}`, units = [];
  const asr = config.recognitionMethod === 'sampled_asr';
  const audio = asr ? planAsrAudio(batch.start, batch.end, config.audioSeconds ?? 30, manifest.audioPauses)
    : planAudio(batch.start, batch.end, manifest.duration, config.audioSeconds ?? 30, config.audioContextSeconds ?? 4);
  for (const [index, unit] of audio.entries()) {
    units.push({ ...unit, id: `${prefix}-audio-${index + 1}`, kind: 'audio', status: 'pending',
      ...(asr ? { protocol: 'openai-asr', modelKey: audioRoute(config).modelKey } : {}) });
  }
  const frames = manifest.sampledFrames.filter(frame => batch.shots.some(shot => shot.index === frame.shotIndex));
  const size = config.framesPerRequest ?? 8;
  if (!Number.isInteger(size) || size < 1 || size > 16) throw new Error('逐帧分组数量配置无效');
  for (let start = 0; start < frames.length; start += size) units.push({ id: `${prefix}-frames-${start / size + 1}`, kind: 'frames', frames: frames.slice(start, start + size), status: 'pending' });
  return { method: asr ? 'sampled_asr' : 'sampled_av', shots: batch.shots, clipStart: batch.clipStart, units };
}

async function readJournal(dir, batch) {
  try { return JSON.parse(await readFile(join(dir, `sampled-${batch.index}.json`), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function assignResult(batch, journal) {
  batch.result = assembleSampled(journal);
  batch.meta = { method: journal.method, requests: journal.units.length,
    frames: journal.units.filter(unit => unit.kind === 'frames').reduce((sum, unit) => sum + unit.frames.length, 0) };
  delete batch.partialResult;
}

export async function recoverSampledResponses(dir, batches) {
  for (const batch of batches.filter(item => item.status !== 'completed')) {
    const journal = await readJournal(dir, batch);
    if (!journal) continue;
    await recoverUnits(dir, journal);
    batch.partialResult = assembleSampled(journal, { partial: true });
    await saveJson(join(dir, `sampled-${batch.index}.json`), journal);
    if (journal.units.every(unit => unit.status === 'completed')) { assignResult(batch, journal); batch.status = 'completed'; delete batch.error; }
    else if (journal.units.some(unit => unit.status === 'uncertain')) { batch.status = 'uncertain'; batch.error = '部分原声或逐帧请求回执未知，不自动重提'; }
    else if (journal.units.some(unit => unit.status === 'failed')) batch.status = 'failed';
    else batch.status = 'pending';
  }
}

export async function recognizeSampled(config, dir, batch, signal, overrides = {}) {
  const journal = await readJournal(dir, batch) ?? planSampled(batch, config.manifest, config);
  let saveQueue = Promise.resolve();
  const save = () => {
    const snapshot = structuredClone(journal);
    const work = saveQueue.then(() => saveJson(join(dir, `sampled-${batch.index}.json`), snapshot));
    saveQueue = work.catch(() => {}); return work;
  };
  const mediaDir = join(dir, 'sampled-media'); await mkdir(mediaDir, { recursive: true });
  await recoverUnits(dir, journal); await save();
  batch.partialResult = assembleSampled(journal, { partial: true });
  if (journal.units.some(unit => unit.status === 'uncertain')) throw Object.assign(new Error('部分原声或逐帧请求回执未知，不自动重提'), { uncertain: true });
  const send = overrides.send ?? sendSampledRequest;
  const run = async unit => {
    signal.throwIfAborted();
    if (unit.status === 'completed') return;
    if (unit.status === 'failed' && config.retryFailed !== true) throw new Error(unit.error || '原声或逐帧请求失败，等待明确重试');
    // Old receipts stay on disk; requestUnit owns the new attempt's response state.
    const prompt = unit.protocol === 'openai-asr' ? ''
      : unit.kind === 'audio' ? audioPrompt(unit, config.executionRules ?? '') : framePrompt(unit, config.executionRules ?? '');
    let media;
    if (overrides.media) media = await overrides.media(unit);
    else if (unit.kind === 'audio') {
      const asr = unit.protocol === 'openai-asr';
      const data = (await readFile(await exportAudio(config, mediaDir, unit, signal))).toString('base64');
      media = [{ type: 'input_audio', input_audio: { data: `data:audio/${asr ? 'wav' : 'mpeg'};base64,` + data,
        ...(!asr ? { format: 'mp3' } : {}) } }];
    }
    else {
      media = [];
      for (const file of await makeBoards(config, mediaDir, unit, signal)) media.push({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + (await readFile(file)).toString('base64') } });
    }
    const route = unit.protocol === 'openai-asr' ? { ...config, ...config.audioConnection, requestProtocol: unit.protocol } : config;
    const request = () => requestUnit(route, dir, unit, prompt, media, signal, send, save);
    if (config.limitSampledRequest) await config.limitSampledRequest(request);
    else await request();
    batch.partialResult = assembleSampled(journal, { partial: true });
    await config.onSampledProgress?.(journal.units.filter(item => item.status === 'completed').length, journal.units.length);
  };
  for (const kind of ['audio', 'frames']) {
    let failure;
    await runQueue(journal.units.filter(unit => unit.kind === kind && unit.status !== 'completed'), config.concurrency ?? 1,
      async unit => { try { await run(unit); } catch (error) { failure ??= error; } }, () => Boolean(failure) || signal.aborted);
    signal.throwIfAborted();
    if (journal.units.some(unit => unit.status === 'uncertain')) throw Object.assign(new Error('部分原声或逐帧请求回执未知，不自动重提'), { uncertain: true });
    if (failure) throw failure;
  }
  assignResult(batch, journal);
  await saveJson(join(dir, `batch-${batch.index}-result.json`), { result: batch.result, meta: batch.meta });
  return batch;
}
