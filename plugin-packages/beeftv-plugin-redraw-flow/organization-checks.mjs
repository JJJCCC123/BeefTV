// Read-only checks: never repair a model's words, speakers or source shot boundaries.
export const sectionNames = ['人物','原声文案','原片镜头','画面旁白字','背景歌曲','故事事实','待核实'];
export const normalizeSpeechText = text => String(text).replace(/[^\p{L}\p{N}]/gu, '');
const range = '(\\d+\\.\\d)\\s*[—–-]\\s*(\\d+\\.\\d)\\s*秒';
const rangeRE = new RegExp(range);

export function checklistSections(text) {
  const headings = [...text.matchAll(/^## (.+)\s*$/gm)];
  const sections = Object.fromEntries(headings.map((m, i) => [m[1].trim(), text.slice(m.index + m[0].length, headings[i + 1]?.index ?? text.length).trim()]));
  return { headings: headings.map(m => m[1].trim()), sections };
}

export function checklistLines(text) {
  const { sections } = checklistSections(text);
  return [...(sections['原声文案'] || '').matchAll(/^(\d+)\. ([^\n]+?)[（(](现场对白|画外音|旁白)[）)]：([^\n]+)\n\s*\[原片 ([^\]]+)\]/gm)]
    .map(m => ({ index: Number(m[1]), speaker: m[2], kind: m[3], text: m[4], ...timeRange(m[5]) }));
}

function timeRange(text) {
  const m = text.match(rangeRE);
  return m ? { start: Number(m[1]), end: Number(m[2]) } : { start: NaN, end: NaN };
}

export function checkOrganization(text, raw) {
  const problems = [], { headings, sections } = checklistSections(text);
  if (text.slice(0, text.indexOf('## ')).trim()) problems.push('清单标题之前有额外正文');
  if (headings.some((h, i) => !sectionNames.includes(h) || headings.indexOf(h) !== i
    || i && sectionNames.indexOf(h) <= sectionNames.indexOf(headings[i - 1]))) problems.push('七部分标题或顺序不符');
  for (const name of ['人物','原声文案','故事事实']) if (!sections[name]) problems.push(`缺少「${name}」`);
  for (const name of ['人物','待核实']) if (sections[name] && sections[name].split('\n').some(line => line.trim() && !/^- .+/.test(line))) problems.push(`「${name}」条目格式不符`);
  const lines = checklistLines(text), numbered = content => [...(content || '').matchAll(/^\d+\. .+$/gm)].map(m => m[0]);
  if (lines.length !== numbered(sections['原声文案']).length) problems.push('原声文案格式不符：每句须有说话人、声音类别及一位小数原片时间');
  if (lines.some((line, i) => line.index !== i + 1 || i > 0 && line.start < lines[i - 1].start)) problems.push('原声文案序号或时间顺序不符');
  if (sections['原声文案']?.split('\n').some(line => line.trim() && !/^\d+\. .+$|^\s+\[原片 [^\]]+\]$|^\s+\[待核实：.+\]$/.test(line))) problems.push('原声文案含不符合条目格式的额外内容');
  const songs = numbered(sections['背景歌曲']).map(line => ({ ...timeRange(line), text: line.match(/秒：(.+)$/)?.[1] || '' }));
  const captions = numbered(sections['画面旁白字']);
  for (const [name, rows] of [['背景歌曲', numbered(sections['背景歌曲'])], ['画面旁白字', captions]]) {
    if (rows.some(row => !new RegExp('^\\d+\\. ' + range + '：.+$').test(row))) problems.push(`「${name}」格式不符`);
  }
  if (sections['故事事实']?.split('\n').some(line => line.trim() && !/^\d+\. .+/.test(line))) problems.push('故事事实条目格式不符');
  const shots = numbered(sections['原片镜头']);
  if (shots.length !== raw.shots.length) problems.push(`镜头数量：应有 ${raw.shots.length}，返回 ${shots.length}`);
  raw.shots.forEach((shot, i) => {
    const line = shots[i] || '', time = timeRange(line);
    if (!new RegExp('^' + (i + 1) + '\\. ' + range + '｜[^｜]+｜入画 .+：【[^】]+】.+$').test(line)
      || Math.abs(time.start - shot.start) > 0.051 || Math.abs(time.end - shot.end) > 0.051) problems.push(`镜头 ${i + 1} 格式或起止时间与实测不符`);
  });
  const spoken = [...lines, ...songs].sort((a, b) => a.start - b.start);
  for (const line of spoken) if (!(line.start >= 0 && line.end >= line.start && line.end <= raw.duration + 0.1)) problems.push(`声音时间无效：${line.text}`);
  // Check once across the whole source, retaining multiplicity and order. No phrase-matching filter deletes text.
  const target = spoken.map(a => normalizeSpeechText(a.text)).join('');
  const omittedAtBoundaries = boundaryDuplicates(raw.audio, sections['待核实'] || '', target);
  const source = raw.audio.map((a, i) => normalizeSpeechText(a.text).slice(omittedAtBoundaries.get(i)?.length || 0)).join('');
  const missing = missingCharacters(source, target);
  let offset = 0;
  for (const [i, span] of raw.audio.entries()) {
    const length = normalizeSpeechText(span.text).length - (omittedAtBoundaries.get(i)?.length || 0);
    const lost = missing.filter(m => m.index >= offset && m.index < offset + length).map(m => m.char).join('');
    if (lost) problems.push(`语音段 ${span.index}（${span.start.toFixed(1)}—${span.end.toFixed(1)} 秒）缺字：${lost}`);
    offset += length;
  }
  const rawCaptions = raw.shots.flatMap(s => s.narrativeText.map(t => t.text)).filter(t => t && !/看不清/.test(t));
  for (const caption of new Set(rawCaptions)) if (!normalizeSpeechText(captions.join('')).includes(normalizeSpeechText(caption))) problems.push(`画面旁白字缺失：${caption}`);
  return { passed: problems.length === 0, problems, utterances: lines.length, shots: shots.length, songs: songs.length,
    boundaryDuplicates: [...omittedAtBoundaries].map(([i, text]) => ({ audioSegment: raw.audio[i].index, text })),
    uncertainLines: (sections['原声文案'] || '').split(/\n(?=\d+\. )/).filter(item => item.includes('[待核实：')) };
}

// The rule permits one specific omission: a quoted sentence duplicated at an adjacent ASR boundary,
// explicitly explained in the uncertainty section. This affects checking only, never the archived text.
function boundaryDuplicates(audio, notes, target) {
  const candidates = notes.split('\n').filter(line => /重复/.test(line) && /交界|分段|前后|相邻/.test(line))
    .flatMap(line => [...line.matchAll(/[“「"]([^”」"]+)[”」"]/g)].map(m => normalizeSpeechText(m[1]))).filter(t => t.length >= 2);
  const omitted = new Map();
  for (let i = 1; i < audio.length; i++) {
    if (Math.abs(audio[i].start - audio[i - 1].end) > 0.1) continue;
    const before = normalizeSpeechText(audio[i - 1].text), current = normalizeSpeechText(audio[i].text);
    const phrase = candidates.filter(t => before.endsWith(t) && current.startsWith(t) && target.includes(t))
      .sort((a, b) => b.length - a.length)[0];
    if (phrase) omitted.set(i, phrase);
  }
  return omitted;
}

// LCS identifies omitted text without pretending a paraphrase is a verbatim match.
export function missingCharacters(source, target) {
  const width = target.length + 1, rows = Array.from({ length: source.length + 1 }, () => new Uint32Array(width));
  for (let i = source.length - 1; i >= 0; i--) for (let j = target.length - 1; j >= 0; j--) {
    rows[i][j] = source[i] === target[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
  }
  const missing = [];
  let i = 0, j = 0;
  while (i < source.length) {
    if (j < target.length && source[i] === target[j]) { i++; j++; }
    else if (j < target.length && rows[i][j + 1] > rows[i + 1][j]) j++;
    else { missing.push({ index: i, char: source[i] }); i++; }
  }
  return missing;
}

export function checkNovel(text, checklist) {
  const lines = speechEntries(checklist);
  // Only quoted words count. A checklist line may span speakers/quotes, and extra quoted words are allowed.
  const quotes = [...text.matchAll(/“([^”]*)”|「([^」]*)」|『([^』]*)』|‘([^’]*)’|"([^"]*)"|'([^']*)'/gs)]
    .map(m => m.slice(1).find(part => part !== undefined)).join('');
  const missing = missingCharacters(lines.map(line => line.normalized).join(''), normalizeSpeechText(quotes));
  const problems = [], omissions = [];
  for (const line of lines) {
    const lost = missing.filter(m => m.index >= line.start && m.index < line.end);
    if (!lost.length) continue;
    const missingText = lost.map(m => m.char).join('');
    omissions.push({ line: line.index, text: line.text, missingText, characterPositions: lost.map(m => m.index - line.start + 1) });
    problems.push(`第 ${line.index} 句缺字、改字或顺序改变：${missingText}（原句：${line.text}）`);
  }
  return { passed: problems.length === 0, problems, omissions, utterances: lines.length, characters: [...text].length };
}

function speechEntries(checklist) {
  let offset = 0;
  return checklistLines(checklist).map(line => {
    const normalized = normalizeSpeechText(line.text), start = offset;
    offset += normalized.length;
    return { ...line, normalized, start, end: offset };
  });
}

// Run-to-run acceptance compares words/order only. Structural and song differences remain observations.
export function compareChecklists(first, second) {
  const a = speechEntries(first), b = speechEntries(second);
  const firstText = a.map(line => line.normalized).join(''), secondText = b.map(line => line.normalized).join('');
  const passed = firstText === secondText;
  const boundaries = lines => new Map(lines.slice(0, -1).map(line => [line.end, line.index]));
  const aEnds = boundaries(a), bEnds = boundaries(b);
  const segmentation = passed ? [...new Set([...aEnds.keys(), ...bEnds.keys()])].sort((x, y) => x - y)
    .filter(position => aEnds.has(position) !== bEnds.has(position))
    .map(position => ({ afterCharacter: position, firstAfterLine: aEnds.get(position) ?? null, secondAfterLine: bEnds.get(position) ?? null })) : [];
  const speakers = [];
  if (passed) for (const left of a) for (const right of b) {
    const start = Math.max(left.start, right.start), end = Math.min(left.end, right.end);
    if (end <= start || left.speaker === right.speaker) continue;
    speakers.push({ firstLine: left.index, secondLine: right.index, text: firstText.slice(start, end),
      firstSpeaker: left.speaker, secondSpeaker: right.speaker });
  }
  const firstSongs = checklistSections(first).sections['背景歌曲'] || '', secondSongs = checklistSections(second).sections['背景歌曲'] || '';
  return { passed, firstCharacters: firstText.length, secondCharacters: secondText.length,
    firstUtterances: a.length, secondUtterances: b.length, segmentation, speakers,
    songs: { same: firstSongs === secondSongs, first: firstSongs, second: secondSongs } };
}
