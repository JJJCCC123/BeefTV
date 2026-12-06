import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

// This adapter accepts audio only. Model/provider choices belong to local
// configuration, never to a model-name branch in the canvas UI.
export function audioRoute(config) {
  const route = config.audioRecognition;
  if (route?.protocol !== 'openai-asr' || !route.modelKey) throw new Error('请配置专用语音识别连接');
  return route;
}

export function resolveModel(settings, key) {
  const provider = settings.settings?.customProviders?.find(item => key?.startsWith(`toonflow-text-${item.id}::`));
  const model = provider && key.slice(`toonflow-text-${provider.id}::`.length);
  if (!provider?.apiUrl || !provider.apiKey || !model) throw new Error('所选识别模型连接不完整');
  return { provider, model };
}

export async function detectAudioPauses(config, signal) {
  const { stderr } = await exec(config.ffmpeg, ['-hide_banner', '-nostats', '-threads', '2', '-i', config.sourcePath,
    '-vn', '-af', 'silencedetect=noise=-35dB:d=0.3', '-f', 'null', '-'],
  { windowsHide: true, signal, maxBuffer: 8 * 1024 * 1024 });
  const pauses = [];
  let start;
  for (const match of stderr.matchAll(/silence_(start|end):\s*([\d.e+-]+)/g)) {
    if (match[1] === 'start') start = Number(match[2]);
    else if (Number.isFinite(start)) { pauses.push({ start, end: Number(match[2]) }); start = undefined; }
  }
  return pauses;
}

// Non-overlapping audio covers the entire main interval exactly once. Prefer
// measured quiet gaps near the target length, without declaring them no-speech.
export function planAsrAudio(start, end, seconds = 30, pauses = []) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('原声分组参数无效');
  const units = [];
  for (let point = start; point < end - 0.000001;) {
    const limit = Math.min(end, point + seconds);
    const gap = limit < end ? pauses.filter(p => p.end > point + seconds / 2 && p.start < limit)
      .map(p => Math.min(limit, (Math.max(p.start, point) + p.end) / 2)).filter(p => p > point).at(-1) : undefined;
    const stop = gap ?? limit;
    units.push({ start: point, end: stop, clipStart: point, clipEnd: stop,
      boundaryCut: stop < end && gap === undefined });
    point = stop;
  }
  return units;
}

export function asrPayload(config, media) {
  const route = audioRoute(config);
  if (media.length !== 1 || media[0].type !== 'input_audio') throw new Error('专用听写请求只接受一个原声音频附件');
  return { model: config.model, stream: false, asr_options: { language: route.language || 'zh' },
    messages: [{ role: 'user', content: media }] };
}

export function parseAsr(text, unit) {
  if (typeof text !== 'string') throw new Error('专用听写回包缺少文本');
  return { audio_access: true, utterances: text.trim() ? [{ id: 'a1', start: 0, end: unit.clipEnd - unit.clipStart,
    text: text.trim(), timing: 'segment', speaker: '说话人未分离', type: '人声听写（类别未分离）',
    delivery: '时间为实际送入的音频片段范围，未逐句对齐；语气与人物归属未确认' }] : [], sounds: [],
  uncertainties: ['专用语音识别只返回片段听写；未提供逐句时间、声音身份、语气及音乐环境音分析，不能据此标注静音或把同段台词配给同一人物。',
    ...(unit.boundaryCut ? ['本音频片段到达分组边界，原声在下一片段继续；不补造边界处未听清的字词。'] : [])] };
}
