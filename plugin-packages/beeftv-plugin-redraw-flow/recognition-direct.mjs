import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { inputsOf, workflowBinding } from './model.mjs';
import { resourceFile } from './resource-media.mjs';
import { flowFault } from './faults.mjs';
import { resolveModel, audioRoute, asrPayload } from './assets/shot-analysis/scripts/audio-recognition.mjs';
import { planPieces, pieceInstruction, pieceRules, pieceProblems, adoptSpeakers, mergePieces, parseTranscript, transcriptText } from './shot-table.mjs';
import { sourceMedia } from './recognition-media.mjs';

export { parseTranscript, transcriptText };
const requestTimeoutMs = 300000;

export const recognitionNode = binding => binding.stages.recognition || binding.controller;
const ruleText = node => (node?.metadata?.composerContent ?? node?.metadata?.prompt ?? '').trim();
// V7 step 1 handed the script the source's timing and shots; the authored rule is sent as written, this follows it.
// MiMo leaves out fields the authored JSON template lacks unless an example shows them, and read a bare
// "no comma" note as "no punctuation, split at every pause".
export const timelineInstruction = '另外按原片时间记录，供分段剧本照原片安排画面。'
  + 'utterances 的每一条都加 "start"、"end" 两个数字字段：这句在原片里开口和说完的秒数，一位小数，'
  + '例如 {"id":"u1","speakerId":"s1","kind":"现场对白","text":"叔叔，你找谁？","start":8.2,"end":9.6,"basis":"…","uncertainty":""}。'
  + '另返回 "shots"：[{"start":秒,"end":秒,"picture":"这个镜头里看得见谁、各在哪里、按先后做了什么动作（开门、进门、转身、拿起或放下什么）"}]，按原片切镜逐个记录，从 0 秒连续到片尾。'
  + 'text 照原话加标点：句末用。？！，句中只在真的停顿处加逗号，一口气连着说的地方不加；同一个人连着说的一段话记成一条，不按停顿拆成几条。'
  + pieceRules;

// The film is read in pieces cut at measured shot changes: a model asked for a whole film drifts on the clock after
// about a minute. A speech model hears the same audio, and a line only counts when both agree.
export async function recognizeDirect(runtime, doc, binding, intent = {}) {
  const node = recognitionNode(binding);
  const sources = inputsOf(doc, node).filter(n => n.type === 'video');
  if (sources.length !== 1) throw flowFault('source-binding', '识别节点必须对应一个当前原视频');
  const sourceResourceId = sources[0].metadata?.storageKey?.match(/^resource:(.+)$/)?.[1];
  if (!sourceResourceId) throw flowFault('source-required', '当前原视频尚未保存到工作区');
  const prompt = ruleText(node), modelKey = node.metadata?.model;
  if (!prompt.includes('"utterances"')) throw flowFault('recognition-rule', '识别规则需要返回整片直读的 JSON 格式（含 utterances），请重新加载模式或改用整片直读规则');
  if (!modelKey?.includes('::')) throw flowFault('recognition-model', '请为原片识别选择一个已配置的音画模型');
  const sourcePath = await resourceFile(runtime, sources[0]);
  const sourceHash = createHash('sha256').update(await readFile(sourcePath)).digest('hex');
  const executionId = createHash('sha256').update(JSON.stringify({ version: 'pieces', request: timelineInstruction, sourceHash, prompt, modelKey })).digest('hex');
  const dir = join(runtime.task.directory, 'recognition', executionId.slice(0, 24));
  await mkdir(dir, { recursive: true });
  const channel = await recognitionChannel(runtime, modelKey);
  const media = runtime.recognitionMedia || sourceMedia, retry = intent.attempt > 1;
  const { duration, cuts } = await media.measureSource(runtime.config, sourcePath, dir, runtime.signal);
  const job = { runtime, media, dir, sourcePath, retry };
  const heard = await hearSource(job, duration);
  const parts = [], cast = [], places = [];
  for (const piece of planPieces(cuts, duration)) {
    runtime.checkStopped?.();
    const value = await readPiece(job, channel, { piece, cuts, cast, places, prompt });
    adoptSpeakers(cast, value);
    for (const shot of value.shots || []) if (typeof shot.place === 'string' && shot.place.trim() && !places.includes(shot.place.trim())) places.push(shot.place.trim());
    parts.push({ piece, value });
  }
  const result = mergePieces(parts, { cuts, heard });
  if (!result.utterances.length) throw flowFault('recognition-failed', '识别结果没有任何原声');
  await saveJSON(join(dir, 'result.json'), result);
  runtime.checkStopped?.();
  return publishDirectRecognition(runtime, doc, binding, { executionId, sourceResourceId, sourceNodeId: sources[0].id, result, durationSeconds: Number(duration.toFixed(2)) });
}

// One piece, asked once; asked a second time only when the reply cannot be used as it stands.
async function readPiece(job, channel, { piece, cuts, cast, places, prompt }) {
  const text = prompt + '\n\n' + timelineInstruction + '\n' + pieceInstruction(piece, cuts, cast, places);
  const ask = (name, request) => paidReply(job, name, { usable: raw => Boolean(pieceValue(raw).value), send: async mark => {
    const clip = await job.media.pieceClip(job.runtime.config, job.sourcePath, job.dir, piece, job.runtime.signal);
    const video = (await readFile(clip)).toString('base64');
    await mark();
    return post(job.runtime, channel, { model: channel.model, stream: false, max_tokens: 18000, thinking: { type: 'disabled' }, response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: [{ type: 'text', text: request },
        { type: 'video_url', video_url: { url: 'data:video/mp4;base64,' + video } }] }] });
  } });
  const first = pieceValue(await ask(`piece-${piece.index}`, text));
  if (first.blocked) throw Object.assign(flowFault('recognition-failed', first.error), { retryable: false });
  const problems = first.value ? pieceProblems(first.value, piece, cuts) : [first.error];
  if (!problems.length) return first.value;
  const second = pieceValue(await ask(`piece-${piece.index}-again`, text + '\n上一次返回有这些问题，请改正后重新返回完整 JSON：' + problems.join('；')));
  if (second.blocked) throw Object.assign(flowFault('recognition-failed', second.error), { retryable: false });
  const value = second.value || first.value;
  if (!value) throw flowFault('recognition-failed', `第 ${piece.index} 段：${second.error}`);
  return value;
}

function pieceValue(raw) {
  let choice;
  try { choice = JSON.parse(raw).choices?.[0]; } catch { return { error: '识别模型响应不是 JSON' }; }
  if (choice?.finish_reason === 'content_filter') return { blocked: true, error: '识别模型拦截了这段视频（内容过滤），请换用其他音画模型' };
  if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') return { error: '识别模型没有返回完整结果' };
  try { return { value: parseTranscript(choice.message.content, { allowSilent: true }) }; } catch (error) { return { error: error.message }; }
}

// The speech model's text for each audio span, or null when no speech model is configured.
async function hearSource(job, duration) {
  const { runtime } = job;
  let route, provider, model;
  try {
    route = audioRoute(runtime.config);
    ({ provider, model } = resolveModel(JSON.parse(await readFile(runtime.config.providerSettings, 'utf8')), route.modelKey));
  } catch { return null; }
  const text = raw => { try { const content = JSON.parse(raw).choices?.[0]?.message?.content; return typeof content === 'string' ? content : null; } catch { return null; } };
  const spans = await job.media.audioSpans(runtime.config, job.sourcePath, duration, runtime.signal);
  return Promise.all(spans.map(async span => {
    const raw = await paidReply(job, `audio-${span.index}`, { usable: raw => text(raw) != null, send: async mark => {
      const clip = await job.media.audioClip(runtime.config, job.sourcePath, job.dir, span, runtime.signal);
      const audio = (await readFile(clip)).toString('base64');
      await mark();
      return post(runtime, { baseUrl: provider.apiUrl, apiKey: provider.apiKey }, asrPayload({ audioRecognition: route, model },
        [{ type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,' + audio } }]));
    } });
    if (text(raw) == null) throw flowFault('recognition-failed', '语音模型没有返回听写结果，请重试本步');
    return { start: span.start, end: span.end, text: text(raw) };
  }));
}

async function post(runtime, channel, body) {
  const response = await fetch(channel.baseUrl.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + channel.apiKey },
    body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(requestTimeoutMs), ...(runtime.signal ? [runtime.signal] : [])]),
  });
  return { ok: response.ok, status: response.status, raw: (await response.text()).replaceAll(channel.apiKey, '[REDACTED]').replaceAll(channel.baseUrl, '[UPSTREAM]') };
}

// Every paid request keeps its own receipt. A reply already on disk is never paid for twice; a request whose
// outcome is unknown is never sent again on its own.
async function paidReply(job, name, { usable, send }) {
  const receiptFile = join(job.dir, name + '.request.json'), replyFile = join(job.dir, name + '.response.json');
  const previous = await readJSON(receiptFile);
  if (previous?.state === 'received') {
    const saved = await readFile(replyFile, 'utf8');
    if (usable(saved) || !job.retry) return saved;
  }
  if (previous?.state === 'submitted') {
    throw Object.assign(flowFault('recognition-uncertain', '上次原片识别请求已发出但结果不明，为避免重复计费未自动重提；原请求记录已保留。'), { retryable: false });
  }
  if (previous?.state === 'failed' && !job.retry) throw flowFault('recognition-failed', previous.error || '上次原片识别未成功，请重试本步');
  const record = { state: 'submitted', startedAt: new Date().toISOString() };
  let reply, sent = false;
  try {
    // Cutting the media comes first; the receipt is written only when the request is about to leave.
    reply = await send(async () => { await saveJSON(receiptFile, record); sent = true; });
  } catch (error) {
    job.runtime.checkStopped?.();
    if (error.flowCode) throw error;
    if (!sent) throw Object.assign(flowFault('recognition-failed', '原片识别在本地准备素材时失败，尚未发出请求，请重试本步'), { cause: error });
    throw Object.assign(flowFault('recognition-uncertain', '原片识别请求中断，结果不明，未自动重提；原请求记录已保留。'), { retryable: false, cause: error });
  }
  await writeFile(replyFile, reply.raw);
  if (!reply.ok) {
    const error = `识别模型返回 HTTP ${reply.status}，原响应已保存`;
    await saveJSON(receiptFile, { ...record, state: 'failed', error, finishedAt: new Date().toISOString() });
    throw flowFault('recognition-failed', error);
  }
  await saveJSON(receiptFile, { ...record, state: 'received', finishedAt: new Date().toISOString() });
  return reply.raw;
}

// The workspace config says whether the channel is enabled; its key is redacted for plugins,
// so credentials come from the local provider settings like the other recognition paths.
async function recognitionChannel(runtime, modelKey) {
  const [channelId, model] = splitModelKey(modelKey);
  const { config } = await runtime.client.call('business_call', { tool: 'business_get_workspace_model_config' });
  const channel = config?.channels?.find(item => item.id === channelId);
  if (!channel || channel.enabled === false || !channel.models?.includes(model)) {
    throw flowFault('recognition-model', '所选原片识别模型未配置或已停用，请检查模型渠道');
  }
  let settings;
  try { settings = JSON.parse(await readFile(runtime.config.providerSettings, 'utf8')); }
  catch { throw flowFault('recognition-model', '读不到本机模型渠道配置，请检查拉片技能的 providerSettings 设置'); }
  try {
    const { provider } = resolveModel(settings, modelKey);
    return { baseUrl: provider.apiUrl, apiKey: provider.apiKey, model };
  } catch { throw flowFault('recognition-model', '所选原片识别模型缺少本机连接地址或密钥，请检查模型渠道'); }
}

export async function publishDirectRecognition(runtime, doc, binding, { executionId, sourceResourceId, sourceNodeId, result, durationSeconds }) {
  const rule = recognitionNode(binding);
  const fresh = await runtime.read(), live = workflowBinding(fresh), current = live.controller, currentRule = recognitionNode(live);
  const latest = inputsOf(fresh, currentRule).filter(n => n.type === 'video');
  if (latest.length !== 1 || latest[0].id !== sourceNodeId || latest[0].metadata?.storageKey !== 'resource:' + sourceResourceId) {
    throw Object.assign(new Error('识别期间原片已变化，保留原执行记录，不向当前流程回填'), { retryable: false });
  }
  if (currentRule.id !== rule.id || ruleText(currentRule) !== ruleText(rule) || currentRule.metadata?.model !== rule.metadata?.model) {
    throw Object.assign(new Error('识别规则或模型已变化，保留原执行记录，不覆盖当前流程'), { retryable: false });
  }
  const flowExecution = currentRule.id === current.id ? executionId : current.metadata.redrawWorkflow.executionId;
  if (!flowExecution) throw new Error('识别缺少当前视频的流程身份，请重新开始当前视频');
  const metadata = { ...currentRule.metadata, content: transcriptText(result), status: 'idle',
    shotAnalysisInput: { complete: true, method: 'direct', executionId, sourceResourceId, utterances: result.utterances.length, ...(durationSeconds > 0 ? { durationSeconds } : {}) },
    shotAnalysisState: { stage: 'completed', executionId, sourceResourceId, sourceNodeId, running: false } };
  if (currentRule.id === current.id) metadata.redrawWorkflow = { ...current.metadata.redrawWorkflow, executionId, sourceResourceId };
  delete metadata.generationPreflightError;
  await runtime.patch(fresh, [{ ...currentRule, metadata }]);
  return { executionId, utterances: result.utterances.length, events: result.events.length };
}

function splitModelKey(key) {
  const index = key.indexOf('::');
  return [key.slice(0, index), key.slice(index + 2)];
}

async function readJSON(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function saveJSON(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(value, null, 2));
  await rename(temp, file);
}
