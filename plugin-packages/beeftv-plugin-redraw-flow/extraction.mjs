import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { inputsOf, workflowBinding } from './model.mjs';
import { resourceFile } from './resource-media.mjs';
import { audioRoute, resolveModel, asrPayload } from './assets/shot-analysis/scripts/audio-recognition.mjs';
import { saveJson } from './assets/shot-analysis/scripts/pipeline.mjs';
import { sourceMedia, planFrames } from './recognition-media.mjs';
import { modelConnection, requestModel, parseObject, stop, parallelMap } from './recognition-requests.mjs';

export const extractionRevision = 'frames-asr-v1';
export const extractionNode = binding => binding.stages.extraction || binding.stages.recognition || binding.controller;
export const ruleText = node => node?.metadata?.composerContent ?? node?.metadata?.prompt ?? '';

async function images(sheets) {
  return Promise.all(sheets.map(async sheet => ({ type: 'image_url', image_url: {
    url: 'data:image/jpeg;base64,' + (await readFile(sheet.file)).toString('base64'), detail: 'high',
  } })));
}

export async function extractSource(runtime, doc, binding, intent = {}) {
  const node = extractionNode(binding), sources = inputsOf(doc, node).filter(n => n.type === 'video');
  if (sources.length !== 1 || !sources[0].metadata?.storageKey?.startsWith('resource:')) throw stop('source-required', '请连接唯一已导入的原视频');
  const source = sources[0], sourceResourceId = source.metadata.storageKey.slice(9), modelKey = node.metadata.model;
  const sourcePath = await resourceFile(runtime, source), sourceHash = createHash('sha256').update(await readFile(sourcePath)).digest('hex');
  const prompt = ruleText(node), route = audioRoute(runtime.config);
  const executionId = createHash('sha256').update(JSON.stringify({ extractionRevision, sourceHash, modelKey, prompt, route,
    threshold: runtime.config.threshold, minSceneSeconds: runtime.config.minSceneSeconds, audioSeconds: runtime.config.audioSeconds,
    visionSheetsPerRequest: runtime.config.visionSheetsPerRequest || 4 })).digest('hex');
  const dir = join(runtime.task.directory, 'extraction', executionId.slice(0, 24));
  const job = { runtime, dir, retry: intent.attempt > 1 }, media = runtime.recognitionMedia || sourceMedia;
  const connection = await modelConnection(runtime, modelKey);
  const { provider, model } = resolveModel(JSON.parse(await readFile(runtime.config.providerSettings, 'utf8')), route.modelKey);
  const audioConnection = { baseUrl: provider.apiUrl, apiKey: provider.apiKey, model, modelKey: route.modelKey };
  const measured = await media.measureSource(runtime.config, sourcePath, dir, runtime.signal);
  const shots = planFrames(measured.cuts, measured.duration);
  const startedAt = new Date().toISOString();
  const requests = [
    async () => {
      const spans = await media.audioSpans(runtime.config, sourcePath, measured.duration, runtime.signal);
      return parallelMap(spans, runtime.config.concurrency || 5, async span => {
        const file = await media.audioClip(runtime.config, sourcePath, dir, span, runtime.signal);
        const text = await requestModel(job, `audio-${span.index}`, audioConnection, asrPayload({ model, audioRecognition: route },
          [{ type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,' + (await readFile(file)).toString('base64') } }]));
        return { index: span.index, start: span.start, end: span.end, text };
      });
    },
    async () => {
      const sheets = await media.frameSheets(runtime.config, sourcePath, dir, shots, runtime.signal, { overview: true });
      const text = await requestModel(job, 'overview', connection, { model: connection.model, stream: false, max_tokens: 5000,
        messages: [{ role: 'system', content: '看全片静帧总览，为后续分批看图统一人物和地点称呼。只列可见外貌和地点，不编姓名、不推断关系、不听声音。返回 JSON：{"people":[{"label":"稳定称呼","look":"可见外貌与换装"}],"places":["稳定地点称呼"]}。不输出分析过程。' },
          { role: 'user', content: [{ type: 'text', text: '全片每镜一张真实静帧，按 S 镜头号排列。' }, ...await images(sheets)] }] });
      const cast = parseObject(text);
      if (!Array.isArray(cast.people) || !Array.isArray(cast.places)) throw stop('extraction-format', '总览缺少人物或地点名单，原文已保留');
      return cast;
    },
  ];
  const [audio, cast] = await parallelMap(requests, 2, run => run());
  const sheets = await media.frameSheets(runtime.config, sourcePath, dir, shots, runtime.signal);
  const size = runtime.config.visionSheetsPerRequest || 4, batches = [];
  let group = [];
  for (let i = 0; i < sheets.length; i++) {
    group.push(sheets[i]);
    const lastShot = sheets[i].frames.at(-1).id.match(/^S\d+/)[0];
    const nextShot = sheets[i + 1]?.frames[0].id.match(/^S\d+/)[0];
    if (i === sheets.length - 1 || group.length >= size && lastShot !== nextShot) { batches.push(group); group = []; }
  }
  const descriptions = await parallelMap(batches, runtime.config.concurrency || 5, async (batch, i) => {
    runtime.checkStopped?.();
    const ids = new Set(batch.flatMap(s => s.frames.map(f => Number(f.id.match(/^S(\d+)/)[1]))));
    const wanted = shots.filter(s => ids.has(s.index));
    const value = parseObject(await requestModel(job, `vision-${i + 1}`, connection, { model: connection.model, stream: false, max_tokens: 16000,
      messages: [{ role: 'system', content: prompt }, { role: 'user', content: [
        { type: 'text', text: JSON.stringify({ cast, shots: wanted.map(s => ({ index: s.index, frames: s.frames })) }) }, ...await images(batch),
      ] }] }));
    validatePictures(value, wanted);
    return value.shots;
  });
  // A shot stays in one batch even when its frames span two sheets.
  const details = descriptions.flat(), counts = new Map();
  for (const shot of details) counts.set(shot.index, (counts.get(shot.index) || 0) + 1);
  if (counts.size !== shots.length || [...counts.values()].some(n => n !== 1)) throw stop('extraction-shots', '看图结果镜头重复或缺失，请核对分批记录');
  const raw = { version: extractionRevision, executionId, sourceResourceId, sourceNodeId: source.id, duration: measured.duration,
    audio, shots: shots.map(s => ({ ...s, ...details.find(d => d.index === s.index), start: s.start, end: s.end })), ...cast };
  await saveJson(join(dir, 'raw-material.json'), raw);
  await saveJson(join(dir, 'run.json'), { startedAt, finishedAt: new Date().toISOString(), modelKey, audioModelKey: route.modelKey,
    shots: shots.length, audioRequests: audio.length, visionRequests: batches.length + 1 });
  await publishExtraction(runtime, node, raw);
  return { executionId, directory: dir, shots: shots.length, audioSegments: audio.length };
}

export function validatePictures(value, wanted) {
  if (!Array.isArray(value.shots) || value.shots.length !== wanted.length) throw stop('extraction-format', '看图返回镜头数量不符，停止，原文已保留');
  for (const shot of wanted) {
    const found = value.shots.filter(s => s.index === shot.index);
    const row = found[0];
    if (found.length !== 1 || !['place','framing','picture'].every(k => typeof row[k] === 'string' && row[k].trim())
      || !Array.isArray(row.people) || !row.people.every(p => typeof p === 'string')
      || !['dialogueSubtitles','narrativeText'].every(k => Array.isArray(row[k]) && row[k].every(t =>
        typeof t.text === 'string' && shot.frames.some(f => f.id === t.frameId)))) {
      throw stop('extraction-format', `镜头 ${shot.index} 字段或帧号不符，停止，原文已保留`);
    }
  }
}

async function publishExtraction(runtime, original, raw) {
  const doc = await runtime.read(), binding = workflowBinding(doc), node = extractionNode(binding);
  const source = inputsOf(doc, node).filter(n => n.type === 'video');
  if (!node || node.id !== original.id || ruleText(node) !== ruleText(original) || node.metadata.model !== original.metadata.model
    || source.length !== 1 || source[0].id !== raw.sourceNodeId || source[0].metadata.storageKey !== 'resource:' + raw.sourceResourceId) {
    throw stop('extraction-changed', '执行期间原片、模型或规则已变化，原结果保留，不覆盖当前画布');
  }
  const updates = new Map([[node.id, { ...node, metadata: { ...node.metadata, content: JSON.stringify(raw, null, 2), status: 'idle', error: '',
    extractionInput: { complete: true, executionId: raw.executionId, sourceResourceId: raw.sourceResourceId, durationSeconds: raw.duration } } }]]);
  const controller = updates.get(binding.controller.id) || binding.controller;
  updates.set(controller.id, { ...controller, metadata: { ...controller.metadata,
    redrawWorkflow: { ...controller.metadata.redrawWorkflow, executionId: raw.executionId, sourceResourceId: raw.sourceResourceId } } });
  await runtime.patch(doc, [...updates.values()]);
}
