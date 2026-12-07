import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { inputsOf, workflowBinding } from './model.mjs';
import { resourceFile } from './resource-media.mjs';
import { flowFault } from './faults.mjs';
import { resolveModel } from './assets/shot-analysis/scripts/audio-recognition.mjs';

const exec = promisify(execFile);
const requestTimeoutMs = 300000;
// Inline base64 video above this size is re-encoded spatially; audio and timeline stay intact.
const inlineVideoLimit = 30 * 1024 * 1024;

export const recognitionNode = binding => binding.stages.recognition || binding.controller;
const ruleText = node => (node?.metadata?.composerContent ?? node?.metadata?.prompt ?? '').trim();
// V7 step 1 handed the script the source's timing and shots; the authored rule is sent as written, this follows it.
// MiMo leaves out fields the authored JSON template lacks unless an example shows them, and read a bare
// "no comma" note as "no punctuation, split at every pause".
export const timelineInstruction = '另外按原片时间记录，供分段剧本照原片安排画面。'
  + 'utterances 的每一条都加 "start"、"end" 两个数字字段：这句在原片里开口和说完的秒数，一位小数，'
  + '例如 {"id":"u1","speakerId":"s1","kind":"现场对白","text":"叔叔，你找谁？","start":8.2,"end":9.6,"basis":"…","uncertainty":""}。'
  + '另返回 "shots"：[{"start":秒,"end":秒,"picture":"这个镜头里看得见谁、各在哪里、按先后做了什么动作（开门、进门、转身、拿起或放下什么）"}]，按原片切镜逐个记录，从 0 秒连续到片尾。'
  + 'text 照原话加标点：句末用。？！，句中只在真的停顿处加逗号，一口气连着说的地方不加；同一个人连着说的一段话记成一条，不按停顿拆成几条。';

// Whole-video recognition: one request returns dialogue copy and story facts.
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
  const executionId = createHash('sha256').update(JSON.stringify({ version: 'direct', request: timelineInstruction, sourceHash, prompt, modelKey })).digest('hex');
  const dir = join(runtime.task.directory, 'recognition', executionId.slice(0, 24));
  await mkdir(dir, { recursive: true });
  const result = await recognizeOnce(runtime, { dir, sourcePath, prompt, modelKey, retry: intent.attempt > 1 });
  runtime.checkStopped?.();
  const durationSeconds = await probeDuration(runtime.config, sourcePath);
  return publishDirectRecognition(runtime, doc, binding, { executionId, sourceResourceId, sourceNodeId: sources[0].id, result, durationSeconds });
}

async function recognizeOnce(runtime, { dir, sourcePath, prompt, modelKey, retry }) {
  const receiptFile = join(dir, 'request.json'), resultFile = join(dir, 'result.json');
  const previous = await readJSON(receiptFile);
  if (previous?.state === 'received') {
    const saved = await readJSON(resultFile);
    if (saved) return saved;
  }
  if (previous?.state === 'submitted') {
    throw Object.assign(flowFault('recognition-uncertain', '上次原片识别请求已发出但结果不明，为避免重复计费未自动重提；原请求记录已保留。'), { retryable: false });
  }
  if (previous?.state === 'failed') {
    // A parser fix must not cost another paid request for an already returned reply.
    const saved = await readFile(join(dir, 'response.json'), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    const reparsed = saved && transcriptFromReply(saved);
    if (reparsed?.transcript) {
      await saveJSON(resultFile, reparsed.transcript);
      await saveJSON(receiptFile, { ...previous, state: 'received', error: undefined, reparsedAt: new Date().toISOString() });
      return reparsed.transcript;
    }
  }
  if (previous && !retry) throw flowFault('recognition-failed', previous.error || '上次原片识别未成功，请重试本步');
  const channel = await recognitionChannel(runtime, modelKey);
  const mediaPath = await transmissionCopy(runtime.config, sourcePath, dir);
  const media = await readFile(mediaPath);
  const body = { model: channel.model, stream: false, max_tokens: 18000, thinking: { type: 'disabled' }, response_format: { type: 'json_object' },
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt + '\n\n' + timelineInstruction },
      { type: 'video_url', video_url: { url: 'data:video/mp4;base64,' + media.toString('base64') } }] }] };
  const record = { state: 'submitted', modelKey, startedAt: new Date().toISOString(), mediaBytes: media.length };
  await saveJSON(receiptFile, record);
  let raw;
  try {
    const response = await fetch(channel.baseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + channel.apiKey },
      body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(requestTimeoutMs), ...(runtime.signal ? [runtime.signal] : [])]),
    });
    raw = await response.text();
    await writeFile(join(dir, 'response.json'), raw.replaceAll(channel.apiKey, '[REDACTED]').replaceAll(channel.baseUrl, '[UPSTREAM]'));
    if (!response.ok) return fail(`识别模型返回 HTTP ${response.status}，原响应已保存`);
  } catch (error) {
    // The request may have reached the upstream; keep the receipt as unknown.
    runtime.checkStopped?.();
    throw Object.assign(flowFault('recognition-uncertain', '原片识别请求中断，结果不明，未自动重提；原请求记录已保留。'), { retryable: false, cause: error });
  }
  const { transcript, error, retryable } = transcriptFromReply(raw);
  if (!transcript) return fail(error, retryable);
  await saveJSON(resultFile, transcript);
  await saveJSON(receiptFile, { ...record, state: 'received', finishedAt: new Date().toISOString() });
  return transcript;

  async function fail(message, retryable = true) {
    await saveJSON(receiptFile, { ...record, state: 'failed', error: message, finishedAt: new Date().toISOString() });
    throw Object.assign(flowFault('recognition-failed', message), retryable ? {} : { retryable: false });
  }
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

function transcriptFromReply(raw) {
  let choice;
  try { choice = JSON.parse(raw).choices?.[0]; } catch { return { error: '识别模型响应不是 JSON' }; }
  if (choice?.finish_reason === 'content_filter') return { error: '识别模型拦截了这段视频（内容过滤），请换用其他音画模型', retryable: false };
  if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') return { error: '识别模型没有返回完整结果' };
  try { return { transcript: parseTranscript(choice.message.content) }; } catch (error) { return { error: error.message }; }
}

export function parseTranscript(content) {
  let value;
  try { value = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
  catch { throw new Error('识别结果不是完整 JSON'); }
  if (value?.access?.video !== true || value?.access?.audio !== true) throw new Error('识别模型没有同时读取画面和声音');
  if (!Array.isArray(value.speakers) || !Array.isArray(value.utterances) || !Array.isArray(value.events)) throw new Error('识别结果缺少人物、原声或事件');
  if (!value.utterances.length) throw new Error('识别结果没有任何原声');
  const speakers = new Map(), utterances = new Set();
  for (const s of value.speakers) {
    if (!s?.id || speakers.has(s.id) || typeof s.label !== 'string' || !s.label.trim()) throw new Error('识别结果的人物列表无效');
    speakers.set(s.id, s.label.trim());
  }
  for (const u of value.utterances) {
    if (['null', ''].includes(u?.speakerId)) u.speakerId = null;
    if (!u?.id || utterances.has(u.id) || typeof u.text !== 'string' || !u.text.trim()
      || (u.speakerId != null && !speakers.has(u.speakerId))) throw new Error('识别结果的原声条目无效');
    utterances.add(u.id);
  }
  // Source times and shots are asked for by the program; a reply without them still carries the dialogue.
  for (const u of value.utterances) {
    if (u.start == null && u.end == null) continue;
    const [start, end] = [u.start, u.end].map(Number);
    if (!(start >= 0 && end >= start)) throw new Error('识别结果的原声时间无效');
    Object.assign(u, { start, end });
  }
  if (value.shots != null) {
    if (!Array.isArray(value.shots)) throw new Error('识别结果的原片镜头无效');
    for (const shot of value.shots) {
      const [start, end] = [shot?.start, shot?.end].map(Number);
      if (!(start >= 0 && end > start) || typeof shot.picture !== 'string' || !shot.picture.trim()) throw new Error('识别结果的原片镜头无效');
      Object.assign(shot, { start, end });
    }
  }
  for (const e of value.events) {
    if (typeof e?.description !== 'string' || !e.description.trim() || !Array.isArray(e.utteranceIds)
      || e.utteranceIds.some(id => !utterances.has(id))) throw new Error('识别结果的事件条目无效');
  }
  return value;
}

const seconds = value => String(Number(value.toFixed(1)));
const speakerName = label => label.replace(/[（(][^）)]*[）)]/g, '').trim() || label.trim();
const speakerNote = label => [...label.matchAll(/[（(]([^）)]*)[）)]/g)].map(m => m[1].trim()).filter(Boolean).join('；');

export function transcriptText(transcript) {
  const labels = new Map(transcript.speakers.map(s => [s.id, speakerName(s.label)]));
  const people = transcript.speakers.map(s => '- ' + speakerName(s.label) + (speakerNote(s.label) ? '：' + speakerNote(s.label) : ''));
  const lines = transcript.utterances.map((u, i) => `${i + 1}. ${labels.get(u.speakerId) || '说话人未确认'}（${u.kind || '不确定'}）：${u.text.trim()}`
    + (u.start != null ? `\n   [原片 ${seconds(u.start)}—${seconds(u.end)} 秒]` : '')
    + (u.uncertainty?.trim() ? `\n   [待核实：${u.uncertainty.trim()}]` : ''));
  const shots = (transcript.shots || []).map((shot, i) => `${i + 1}. ${seconds(shot.start)}—${seconds(shot.end)} 秒：${shot.picture.trim()}`);
  const events = transcript.events.map((e, i) => `${i + 1}. ${e.description.trim()}`);
  const doubts = (transcript.uncertainties || []).filter(item => typeof item === 'string' && item.trim()).map(item => '- ' + item.trim());
  return ['## 人物', ...people, '', '## 原声文案', ...lines, ...(shots.length ? ['', '## 原片镜头', ...shots] : []), '', '## 故事事实', ...events, ...(doubts.length ? ['', '## 待核实', ...doubts] : [])].join('\n') + '\n';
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

async function probeDuration(config, path) {
  if (!config?.ffprobe) return undefined;
  const { stdout } = await exec(config.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], { windowsHide: true });
  return Number(Number(stdout.trim()).toFixed(2));
}

function splitModelKey(key) {
  const index = key.indexOf('::');
  return [key.slice(0, index), key.slice(index + 2)];
}

async function transmissionCopy(config, sourcePath, dir) {
  if ((await stat(sourcePath)).size <= inlineVideoLimit) return sourcePath;
  const target = join(dir, 'transmission.mp4');
  if (await stat(target).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; })) return target;
  const temp = target + '.' + randomUUID() + '.mp4';
  await exec(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', sourcePath, '-map', '0:v:0', '-map', '0:a:0',
    '-vf', 'scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1', '-fps_mode', 'passthrough',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-c:a', 'copy', '-movflags', '+faststart', temp], { windowsHide: true, maxBuffer: 1e6 });
  await rename(temp, target);
  return target;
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
