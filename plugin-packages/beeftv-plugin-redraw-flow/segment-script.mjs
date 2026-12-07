// Parses and checks the segmented screenplay: one segment = one video generation.
export const defaultSegmentRules = Object.freeze({ minSegmentSeconds: 10, maxSegmentSeconds: 15, charsPerSecond: 4, lengthTolerance: 0.2,
  speechShare: 0.9, lineGapSeconds: 0.6, minLineSeconds: 1.5, typicalLineSeconds: 3.5, tailSeconds: 3, holdSeconds: 1 });
// tailSeconds: headroom the script leaves under the video model maximum for acting before a line and the hold.

// How a line is heard: an inner thought or a phone voice, someone off screen, or said in front of the camera.
export const innerVoice = kind => /OS|内心|心声|独白/i.test(kind || '');
export const phoneVoice = kind => /电话|手机|通话/.test(kind || '');
export const offScreen = kind => /画外|旁白/.test(kind || '');
const facesCamera = row => row.line && !innerVoice(row.kind) && !phoneVoice(row.kind) && !offScreen(row.kind);

// Billing decides the segment length: per-second channels favour short stable shots, per-call channels fewer calls.
export const segmentLengthPresets = Object.freeze({
  perSecond: { label: '按秒计费', min: 10, max: 15 },
  perCall: { label: '按次计费', min: 15, max: 30 },
});

// The selected video model's maximum, minus the headroom for acting before a line and the hold, caps every preset.
export function resolveSegmentLength(setting = {}, modelMaxSeconds, rules = defaultSegmentRules) {
  const preset = segmentLengthPresets[setting.preset];
  const wanted = setting.preset === 'custom' ? { min: Number(setting.min), max: Number(setting.max) } : preset || segmentLengthPresets.perSecond;
  if (!(wanted.min > 0) || !(wanted.max >= wanted.min)) throw new Error('自定义分段时长需要填写最短和最长秒数，且最长不小于最短');
  const cap = Number.isFinite(modelMaxSeconds) ? modelMaxSeconds - rules.tailSeconds : Infinity;
  if (cap < 2) throw new Error('所选视频模型的时长上限过短，无法分段');
  const max = Math.min(wanted.max, cap), min = Math.min(wanted.min, max);
  return { min, max, capped: max < wanted.max,
    note: max < wanted.max ? `所选视频模型最长 ${modelMaxSeconds} 秒，扣除 ${rules.tailSeconds} 秒收尾后每段最长 ${max} 秒` : '' };
}

const half = value => Math.ceil(value * 2) / 2;
// One spoken row: its characters at the generator's rate, no spare breath. H3 fills spare time in a spoken
// row by saying the line again, so the row stays tight and any overrun spills into the next shot.
export const lineSeconds = (text, rules = defaultSegmentRules) => Math.max(rules.minLineSeconds, half(spokenChars(text) / rules.charsPerSecond));
export const speechSeconds = (lines, rules = defaultSegmentRules) => lines.reduce((sum, item) => sum + lineSeconds(item.line, rules), 0);

// Spoken lines must fit the longest allowed film, leaving the remainder for silent action.
export function dialogueLimits(sourceSeconds, rules = defaultSegmentRules) {
  const seconds = sourceSeconds * (1 + rules.lengthTolerance) * rules.speechShare;
  const lines = Math.floor(seconds / rules.typicalLineSeconds);
  return { seconds: Number(seconds.toFixed(1)), lines, chars: Math.floor((seconds - lines * (rules.lineGapSeconds + 0.25)) * rules.charsPerSecond) };
}

export function checkDialogueFit(lines, sourceSeconds, rules = defaultSegmentRules) {
  const limits = dialogueLimits(sourceSeconds, rules), needed = speechSeconds(lines, rules);
  if (!lines.length) return ['改写稿没有「## 原声文案」里的编号台词'];
  return needed > limits.seconds ? [`台词 ${lines.length} 句、${dialogueChars(lines)} 字，按语速估算需要 ${needed} 秒，超过可用的 ${limits.seconds} 秒；请删并句子或缩短措辞（约 ${limits.lines} 句、${limits.chars} 字以内）`] : [];
}

export const splitNames = text => String(text || '').split(/[、，,/／;；和及与]/).map(name => name.replace(/[（(][^）)]*[）)]/g, '').trim()).filter(name => name && name !== '无');
const spokenChars = text =>(text.match(/[\p{Script=Han}A-Za-z0-9]/gu) || []).length;
const normalize = text => text.replace(/[\s\p{P}\p{S}]/gu, '');
const field = (block, name) => block.match(new RegExp(`\\*\\*${name}[：:]\\*\\*\\s*(.+)`))?.[1]?.trim() || '';
// The program retimes every row, so any written range will do: "0—3", "0-3秒", "0.0–3.0".
const rowTime = cell => cell.match(/^([\d.]+)\s*(?:秒|s)?\s*[—–\-~～至到]+\s*([\d.]+)\s*(?:秒|s)?$/i);
const tableCells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
const separatorRow = cells => cells.every(cell => /^:?-{2,}:?$/.test(cell));
// A header is the row right above the |---| separator, whatever the model named its columns.
function tableRows(block) {
  const rows = block.split('\n').filter(line => /^\s*\|/.test(line)).map(tableCells);
  return rows.filter((cells, i) => !separatorRow(cells) && !(rows[i + 1] && separatorRow(rows[i + 1])));
}

export function parseSegments(text) {
  const headers = [...text.matchAll(/^##\s*第\s*(\d+)\s*段\s*[｜|]\s*([^｜|\n]*?)\s*[｜|]\s*([\d.]+)\s*秒.*$/gm)];
  return headers.map((header, i) => {
    const block = text.slice(header.index + header[0].length, headers[i + 1]?.index ?? text.length);
    const rows = tableRows(block).filter(cells => cells.length >= 4)
      .map(([seconds, picture, speech, acting]) => {
        const time = rowTime(seconds);
        const said = speech.match(/^\*\*\s*([^*（(：:]+?)\s*(?:[（(]([^）)]+)[）)])?\s*[：:]\s*\*\*\s*(.+)$/);
        return { seconds, start: time ? Number(time[1]) : NaN, end: time ? Number(time[2]) : NaN, picture, acting,
          ...(said ? { speaker: said[1].trim(), kind: said[2]?.trim() || '对白', line: said[3].trim() } : {}), speech };
      });
    return { index: Number(header[1]), title: header[2], declaredSeconds: Number(header[3]),
      place: field(block, '时间地点'), cast: field(block, '出场'), firstFrame: field(block, '关键帧') || field(block, '首帧'), ending: field(block, '段尾'),
      rows, seconds: rows.at(-1)?.end || 0 };
  });
}

// Models round row times up generously; timing is arithmetic, so the program owns it.
// Only the seconds column and segment headings change; picture and dialogue stay verbatim.
export function retimeSegments(text, rules = defaultSegmentRules) {
  const seconds = value => String(Number(value.toFixed(1)));
  const lines = text.split('\n');
  let cursor = 0, headingIndex = -1;
  const finishSegment = () => {
    if (headingIndex >= 0) lines[headingIndex] = lines[headingIndex].replace(/[｜|]\s*[\d.]+\s*秒/, `｜${seconds(cursor)}秒`);
  };
  lines.forEach((line, index) => {
    if (/^##\s*第\s*\d+\s*段/.test(line)) { finishSegment(); headingIndex = index; cursor = 0; return; }
    if (headingIndex < 0 || !/^\s*\|/.test(line)) return;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|');
    const time = rowTime(cells[0]?.trim() || '');
    if (!time || cells.length < 4) return;
    const said = cells[2].trim().match(/^\*\*[^*]+?[：:]\s*\*\*\s*(.+)$/);
    const duration = said ? lineSeconds(said[1], rules)
      : Math.min(3, Math.max(1.5, half(Number(time[2]) - Number(time[1]))));
    cells[0] = ` ${seconds(cursor)}—${seconds(cursor + duration)} `;
    cursor += duration;
    lines[index] = '|' + cells.join('|') + '|';
  });
  finishSegment();
  return lines.join('\n');
}

export const segmentDialogue = segments => normalize(segments.flatMap(s => s.rows.filter(r => r.line).map(r => r.line)).join(''));

// The video model reads aloud description text that repeats dialogue: every description the video prompt
// carries must avoid any three consecutive characters of a line in the same segment, and quotes. Character
// names are how the prompt refers to people, so a run inside a name never counts.
const descriptionFields = segment => [['时间地点', segment.place], ['关键帧', segment.firstFrame], ['段尾', segment.ending],
  ...segment.rows.flatMap(row => [[`${row.seconds} 秒的画面`, row.picture], [`${row.seconds} 秒的表情`, row.acting]])];
export function lineEchoes(segment, fields, names = []) {
  const plain = text => (String(text || '').match(/[\p{Script=Han}A-Za-z0-9]/gu) || []).join('');
  const runs = new Set();
  for (const row of segment.rows) if (row.line) {
    const line = plain(row.line);
    for (let i = 0; i + 3 <= line.length; i++) runs.add(line.slice(i, i + 3));
  }
  const people = [...names, ...segment.rows.map(row => row.speaker)].filter(name => name?.length >= 3);
  for (const run of [...runs]) if (people.some(name => name.includes(run))) runs.delete(run);
  return fields.flatMap(([label, text]) => {
    const found = [...runs].filter(run => plain(text).includes(run));
    return [...(found.length ? [{ label, runs: found }] : []), ...(/[“”"「」『』‘’]/.test(text || '') ? [{ label, quote: true }] : [])];
  });
}
export const echoProblem = (name, echo) => echo.quote ? `${name}：「${echo.label}」用了引号，引号里的字会被视频模型念出来；去掉引号`
  : `${name}：「${echo.label}」出现了台词里的「${echo.runs.join('」「')}」，视频模型会把它念出来；描述换个说法，台词不改`;

// Recognition and rewrite share the "## 原声文案" list: "1. 称呼（类别）：台词".
export function transcriptLines(text) {
  const section = text.match(/^##\s*原声文案\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m)?.[1] || '';
  return [...section.matchAll(/^\s*\d+[.、．]\s*([^（(：:\n]+?)\s*(?:[（(]([^）)\n]+)[）)])?\s*[：:]\s*(.+)$/gm)]
    .map(match => ({ speaker: match[1].trim(), kind: match[2]?.trim() || '对白', line: match[3].trim() }));
}
export const transcriptDialogue = lines => normalize(lines.map(item => item.line).join(''));
export const dialogueChars = lines => lines.reduce((sum, item) => sum + spokenChars(item.line), 0);

export function checkSegments(segments, { sourceSeconds, ...overrides } = {}) {
  const rules = { ...defaultSegmentRules, ...overrides }, problems = [];
  if (!segments.length) return { problems: ['没有找到「## 第01段｜段名｜秒数」格式的分段'], totalSeconds: 0 };
  segments.forEach((segment, i) => {
    const name = `第${String(segment.index).padStart(2, '0')}段`;
    if (segment.index !== i + 1) problems.push(`${name}：段号不连续，应为第${i + 1}段`);
    for (const [key, label] of [['place', '时间地点'], ['cast', '出场'], ['firstFrame', '关键帧']]) if (!segment[key]) problems.push(`${name}：缺少「${label}」`);
    if (!segment.rows.length) { problems.push(`${name}：没有逐行表格`); return; }
    let cursor = 0;
    for (const row of segment.rows) {
      if (!Number.isFinite(row.start) || !(row.end > row.start)) { problems.push(`${name}：秒数「${row.seconds}」无法识别`); continue; }
      if (Math.abs(row.start - cursor) > 0.05) problems.push(`${name}：${row.seconds} 秒与上一行不衔接`);
      cursor = row.end;
      if (row.speech && !/^[—–\-无]*$/.test(row.speech) && !row.line) problems.push(`${name}：${row.seconds} 秒的台词没有写成「**人物：** 台词」`);
      if (row.line) {
        const need = spokenChars(row.line) / rules.charsPerSecond;
        if (need > row.end - row.start + 0.05) problems.push(`${name}：${row.seconds} 秒的台词有 ${spokenChars(row.line)} 字，至少需要 ${need.toFixed(1)} 秒`);
      }
    }
    // A video model cannot bring someone in from a space the first frame never showed (a person behind a shut door
    // ends up standing in the room), so whoever speaks on camera is already in the opening frame.
    const unseen = [...new Set(segment.rows.filter(facesCamera).map(row => row.speaker))].filter(person => !segment.firstFrame.includes(person));
    if (segment.firstFrame && unseen.length) problems.push(`${name}：${unseen.join('、')}在本段当面说话，关键帧里要看得见，并用出场名单里的称呼写明；要隔着门出场的，让门在上一段结尾打开`);
    for (const echo of lineEchoes(segment, descriptionFields(segment), splitNames(segment.cast))) problems.push(echoProblem(name, echo));
    if (segment.seconds > rules.maxSegmentSeconds) problems.push(`${name}：${segment.seconds} 秒，超过单段上限 ${rules.maxSegmentSeconds} 秒`);
    // A short segment is only waste when the next one continues in the same place and both still fit.
    const next = segments[i + 1];
    if (next && segment.seconds < rules.minSegmentSeconds && segment.place === next.place && segment.seconds + next.seconds <= rules.maxSegmentSeconds) {
      problems.push(`${name}：只有 ${segment.seconds} 秒，和下一段在同一地点，合并后 ${segment.seconds + next.seconds} 秒不超过 ${rules.maxSegmentSeconds} 秒，应合成一段`);
    }
  });
  const totalSeconds = segments.reduce((sum, s) => sum + s.seconds, 0);
  if (sourceSeconds > 0 && !rules.verbatimSource) {
    const low = sourceSeconds * (1 - rules.lengthTolerance), high = sourceSeconds * (1 + rules.lengthTolerance);
    if (totalSeconds < low || totalSeconds > high) problems.push(`总时长 ${totalSeconds} 秒，超出原片 ${sourceSeconds} 秒的 ±${rules.lengthTolerance * 100}%（${low.toFixed(1)}—${high.toFixed(1)} 秒）`);
  }
  return { problems, totalSeconds };
}
