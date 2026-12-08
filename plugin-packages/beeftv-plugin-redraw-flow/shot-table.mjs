// Shared transcript serialization for downstream consumers.

export function parseTranscript(content, { allowSilent = false } = {}) {
  let value;
  try { value = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
  catch { throw new Error('识别结果不是完整 JSON'); }
  if (value?.access?.video !== true || value?.access?.audio !== true) throw new Error('识别模型没有同时读取画面和声音');
  if (!Array.isArray(value.speakers) || !Array.isArray(value.utterances) || !Array.isArray(value.events)) throw new Error('识别结果缺少人物、原声或事件');
  if (!value.utterances.length && !allowSilent) throw new Error('识别结果没有任何原声');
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
const speakerNote = speaker => [...speaker.label.matchAll(/[（(]([^）)]*)[）)]/g)].map(m => m[1].trim()).concat(String(speaker.look || '').trim()).filter(Boolean).join('；');

export function transcriptText(transcript) {
  const labels = new Map(transcript.speakers.map(s => [s.id, speakerName(s.label)]));
  const people = transcript.speakers.map(s => '- ' + speakerName(s.label) + (speakerNote(s) ? '：' + speakerNote(s) : ''));
  const lines = transcript.utterances.map((u, i) => `${i + 1}. ${labels.get(u.speakerId) || '说话人未确认'}（${u.kind || '不确定'}）：${u.text.trim()}`
    + (u.start != null ? `\n   [原片 ${seconds(u.start)}—${seconds(u.end)} 秒]` : '')
    + (u.uncertainty?.trim() ? `\n   [待核实：${u.uncertainty.trim()}]` : ''));
  const shots = (transcript.shots || []).map((shot, i) => `${i + 1}. ${seconds(shot.start)}—${seconds(shot.end)} 秒`
    + (shot.place ? '｜' + shot.place.replace(/[｜：:]/g, ' ') : '') + (shot.people?.length ? '｜入画 ' + shot.people.map(id => labels.get(id) || id).join('、') : '')
    + `：${shot.framing ? '【' + shot.framing + '】' : ''}${shot.picture.trim()}`);
  const captions = (transcript.captions || []).map((item, i) => `${i + 1}. ${seconds(item.start)}—${seconds(item.end)} 秒：${item.text.replace(/\s*\n\s*/g, ' ')}`);
  const songs = (transcript.songs || []).map((item, i) => `${i + 1}. ${seconds(item.start)}—${seconds(item.end)} 秒：${item.text}`);
  const events = transcript.events.map((e, i) => `${i + 1}. ${e.description.trim()}`);
  const doubts = (transcript.uncertainties || []).filter(item => typeof item === 'string' && item.trim()).map(item => '- ' + item.trim());
  return ['## 人物', ...people, '', '## 原声文案', ...lines, ...(shots.length ? ['', '## 原片镜头', ...shots] : []),
    ...(captions.length ? ['', '## 画面旁白字', ...captions] : []), ...(songs.length ? ['', '## 背景歌曲', ...songs] : []),
    '', '## 故事事实', ...events, ...(doubts.length ? ['', '## 待核实', ...doubts] : [])].join('\n') + '\n';
}
