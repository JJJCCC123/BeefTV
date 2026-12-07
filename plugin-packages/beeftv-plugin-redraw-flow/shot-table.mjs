// The shot table is the source film as data. The program owns structure (pieces, cut times, speaker ids,
// which lines count); the models only fill in what is seen and heard.

export const pieceSeconds = 30;
export const longShotSeconds = 8;
const cutTolerance = 0.4;
const heardThreshold = 0.4;

const round1 = value => Number(value.toFixed(1));
const spoken = text => String(text || '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
const sung = text => /唱|歌/.test(text || '');

// Pieces of about `target` seconds, each ending on a detected cut when one is near, so no shot is split.
export function planPieces(cuts, duration, target = pieceSeconds) {
  const pieces = [];
  let start = 0;
  while (duration - start > target * 1.5) {
    const aim = start + target;
    const near = cuts.filter(cut => cut > start + target / 2 && cut < Math.min(start + target * 1.5, duration - target / 3));
    const stop = near.length ? near.reduce((best, cut) => Math.abs(cut - aim) < Math.abs(best - aim) ? cut : best) : aim;
    pieces.push({ index: pieces.length + 1, start, end: stop });
    start = stop;
  }
  pieces.push({ index: pieces.length + 1, start, end: duration });
  return pieces;
}

// The fixed part of what the program asks of every piece, shown on the recognition step.
export const pieceRules = 'shots 的每一条另加 "framing"：景别和机位，例如 大特写、近景、中景、全景、俯拍、过肩。'
  + '另加 "place"：这个镜头的时间和地点，写成「白天，大圣庙殿内」这样；同一个地方每次用一字不差的写法。'
  + '另加 "people"：这个镜头画面里看得见的人，写 speakers 里的 id 数组，没有人写空数组。'
  + `一个镜头超过 ${longShotSeconds} 秒时，按画面里的变化（叠化、闪回、特写插入、人物变样）拆成几条，每条不超过 4 秒。`
  + 'speakers 的每一条另加 "look"：一句话外貌（年龄、发型、胡子、衣服、头饰），供认出同一个人；画面里反复出现但不说话的重要人物也列进 speakers。'
  + 'picture 和 events 里用称呼指人，不写 id；picture 里不再重复景别。'
  + '唱出来的歌词和背景歌曲里的人声，kind 写「歌曲」，不算对白。没人说话的地方不写台词。'
  + '另返回 "captions"：[{"start":秒,"end":秒,"text":"原文"}]，只记画面上交代剧情的旁白字（位置、颜色、字体和台词字幕不同的那种），逐字照录；台词字幕不记；没有就返回空数组。';

// The part that changes per piece: its own clock, the measured cuts inside it, and the cast named so far.
export function pieceInstruction(piece, cuts, cast = [], places = []) {
  const inner = cuts.filter(cut => cut > piece.start + 0.2 && cut < piece.end - 0.2).map(cut => round1(cut - piece.start));
  const known = cast.map(person => `${person.id} ${person.label}${person.look ? '（' + person.look + '）' : ''}`);
  return `这段视频长 ${round1(piece.end - piece.start)} 秒，是整部片子的第 ${piece.index} 段；所有时间都按这段视频自己的时间写，从 0 开始。`
    + `本地程序已测到这段里的切镜点在第 ${inner.join('、') || '（无）'} 秒：shots 按这些切点逐个镜头记录，start、end 用这些切点。`
    + (known.length ? `前面几段已经定下的人物：${known.join('；')}。这段里是同一个人就沿用同一个 id 和称呼，哪怕他换了衣服；新出现的人再新增，id 用 n1、n2。` : '')
    + (places.length ? `前面几段已经用过的地点：${places.join('；')}。还是同一个地方就照抄，不换说法。` : '');
}

// Maps a piece's speakers onto the film-wide cast; people not named before join it.
export function adoptSpeakers(cast, value) {
  const ids = new Map();
  for (const speaker of value.speakers) {
    const label = speaker.label.trim();
    // "老妇（女声）" is the same person as "老妇".
    let person = cast.find(item => item.id === speaker.id) || cast.find(item => speakerName(item.label) === speakerName(label));
    if (!person) {
      person = { id: 'c' + (cast.length + 1), label, look: String(speaker.look || '').trim() };
      cast.push(person);
    } else if (!person.look && speaker.look) person.look = String(speaker.look).trim();
    ids.set(speaker.id, person.id);
  }
  return ids;
}

// What is worth one more request for this piece. Everything else the program repairs itself.
export function pieceProblems(value, piece, cuts) {
  const length = piece.end - piece.start, problems = [];
  const shots = value.shots || [];
  if (!shots.length) return ['没有返回 shots'];
  const edges = shots.flatMap(shot => [shot.start, shot.end]);
  const missed = cuts.filter(cut => cut > piece.start + cutTolerance && cut < piece.end - cutTolerance)
    .map(cut => cut - piece.start).filter(cut => !edges.some(edge => Math.abs(edge - cut) <= cutTolerance));
  if (missed.length) problems.push(`这些切镜点没有作为镜头的起止：第 ${missed.map(round1).join('、')} 秒`);
  const long = shots.filter(shot => shot.end - shot.start > longShotSeconds + 2);
  if (long.length) problems.push(`这些镜头超过 ${longShotSeconds} 秒没有拆开：${long.map(shot => `${round1(shot.start)}—${round1(shot.end)} 秒`).join('、')}`);
  if (value.utterances.some(item => item.start == null || item.end > length + 1)) problems.push('有台词没写时间，或时间超出了这段视频的长度');
  return problems;
}

// Share of a line's character pairs that the speech model also heard. Very short lines cannot be judged.
export function heardShare(text, heardText) {
  const line = spoken(text), heard = spoken(heardText);
  if (line.length <= 3) return 1;
  let hits = 0;
  for (let i = 0; i < line.length - 1; i++) if (heard.includes(line.slice(i, i + 2))) hits++;
  return hits / (line.length - 1);
}

function pieceShots(value, piece, cuts) {
  const snap = time => {
    const cut = cuts.find(item => Math.abs(item - time) <= cutTolerance);
    return Math.min(piece.end, Math.max(piece.start, cut ?? time));
  };
  let shots = (value.shots || []).map(shot => ({ start: snap(piece.start + shot.start), end: snap(piece.start + shot.end),
    framing: String(shot.framing || '').trim(), picture: shot.picture.trim(),
    place: typeof shot.place === 'string' ? shot.place.trim() : '', people: Array.isArray(shot.people) ? shot.people : [] }))
    .map(shot => ({ ...shot, picture: shot.framing && shot.picture.startsWith(shot.framing) ? shot.picture.slice(shot.framing.length).replace(/^[，,：:\s]+/, '') || shot.picture : shot.picture })).sort((a, b) => a.start - b.start);
  if (!shots.length) shots = [{ start: piece.start, end: piece.end, framing: '', picture: '这一段没有返回镜头记录' }];
  // One unbroken run over the piece: each shot ends where the next begins.
  const run = [];
  for (const shot of shots) {
    const previous = run.at(-1);
    if (previous && shot.start - previous.start < 0.05) continue;
    if (previous) previous.end = shot.start;
    run.push(shot);
  }
  run[0].start = piece.start;
  run.at(-1).end = piece.end;
  // A measured cut the model wrote across still divides the shot.
  return run.flatMap(shot => {
    const inside = cuts.filter(cut => cut > shot.start + cutTolerance && cut < shot.end - cutTolerance);
    const points = [shot.start, ...inside, shot.end];
    return points.slice(0, -1).map((start, i) => ({ ...shot, start, end: points[i + 1], ...(i ? { picture: '（切镜，画面接上一条）' + shot.picture } : {}) }));
  });
}

// Joins the pieces on the film's clock. `heard` is the speech model's text per audio span, or null when unchecked.
export function mergePieces(parts, { cuts, heard = null }) {
  const cast = [], utterances = [], songs = [], dropped = [], shots = [], captions = [], events = [], uncertainties = [];
  for (const { piece, value } of parts) {
    const ids = adoptSpeakers(cast, value), kept = new Map();
    // Ids belong in speakerId only; in prose a person goes by name.
    const names = new Map([...cast.map(person => [person.id, person]), ...value.speakers.map(speaker => [speaker.id, cast.find(person => person.id === ids.get(speaker.id))])]);
    const prose = text => text.replace(/[（(]\s*([a-z]\d+)\s*[）)]/g, (all, id) => names.has(id) ? '' : all)
      .replace(/(?<![A-Za-z0-9])[a-z]\d+(?![A-Za-z0-9])/g, id => names.has(id) ? speakerName(names.get(id).label) : id);
    for (const item of value.utterances) {
      const start = Math.min(piece.end, piece.start + (item.start ?? 0)), end = Math.min(piece.end, piece.start + (item.end ?? piece.end - piece.start));
      const speakerId = item.speakerId == null ? null : ids.get(item.speakerId) ?? null;
      const line = { speakerId, kind: item.kind || '不确定', text: item.text.trim(), start, end, uncertainty: String(item.uncertainty || '').trim() };
      const label = cast.find(person => person.id === speakerId)?.label;
      if (sung(line.kind) || sung(label)) { songs.push(line); continue; }
      if (heard) {
        const around = heard.filter(span => span.end > start - 3 && span.start < end + 3).map(span => span.text).join('');
        if (heardShare(line.text, around) < heardThreshold) { dropped.push(line); continue; }
      }
      kept.set(item.id, line);
      utterances.push(line);
    }
    shots.push(...pieceShots(value, piece, cuts).map(shot => ({ ...shot, picture: prose(shot.picture),
      people: [...new Set((shot.people || []).map(id => ids.get(id) ?? (cast.some(person => person.id === id) ? id : null)).filter(Boolean))] })));
    for (const item of value.captions || []) {
      if (typeof item?.text !== 'string' || !item.text.trim() || !(Number(item.end) > Number(item.start))) continue;
      captions.push({ start: piece.start + Number(item.start), end: Math.min(piece.end, piece.start + Number(item.end)), text: item.text.trim() });
    }
    for (const event of value.events) events.push({ description: prose(event.description.trim()), lines: event.utteranceIds.map(id => kept.get(id)).filter(Boolean) });
    for (const note of value.uncertainties || []) if (typeof note === 'string' && note.trim()) uncertainties.push(`第 ${piece.index} 段：${note.trim()}`);
  }
  utterances.sort((a, b) => a.start - b.start).forEach((line, i) => {
    line.id = 'u' + (i + 1);
    // Two lines never run at once: the earlier one ends where the next begins.
    const next = utterances[i + 1];
    if (next && next.start > line.start && line.end > next.start) line.end = next.start;
  });
  // Subtitles of spoken lines sometimes come back as narration captions.
  const dialogue = spoken(utterances.map(line => line.text).join('') + songs.map(line => line.text).join(''));
  const narration = captions.filter(item => !dialogue.includes(spoken(item.text)));
  if (dropped.length) uncertainties.push('已删除语音模型没有听到的台词：' + dropped.map(line => `${round1(line.start)} 秒「${line.text}」`).join('、'));
  if (!heard) uncertainties.push('没有配置专用语音模型，台词未经第二个模型核对');
  return { access: { video: true, audio: true },
    speakers: cast.filter(person => !sung(person.label)),
    utterances, songs, shots, captions: narration,
    events: events.map(event => ({ description: event.description, utteranceIds: event.lines.map(line => line.id) })),
    uncertainties, checks: { heard: Boolean(heard), dropped: dropped.length } };
}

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
