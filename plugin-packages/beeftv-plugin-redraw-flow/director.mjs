// Two plans per script segment, written in the friend's V7 order. Before any image: the keyframe prompt (who is in
// frame, scene, camera, the instant, light). After the keyframes: the director's plan in the layout H3's prompt
// polish writes, so the polish keeps it as written: per shot the camera, where everyone stands and faces, what the
// speaker does while talking and how the others react; per person the line of actions; the voices and the sound.
// Dialogue stays the script's own words, placed by the program.
import { echoProblem, lineEchoes, splitNames } from './segment-script.mjs';

const keyframeFields = [['visible', '入画'], ['scene', '场景'], ['camera', '镜头'], ['moment', '画面瞬间'], ['light', '光线']];
const trimEnd = text => String(text || '').trim().replace(/[。；;，,\s]+$/u, '');
const label = index => `第${String(index).padStart(2, '0')}段`;

// "### 名称" sections of one segment block.
const sections = block => Object.fromEntries([...block.matchAll(/^###\s*(.+?)\s*$([\s\S]*?)(?=^###\s|(?![\s\S]))/gm)]
  .map(match => [match[1].trim(), match[2].trim()]));

// "名称：内容" lines; a line without a known name continues the previous field.
function fields(text, names) {
  const result = {};
  let current;
  for (const line of String(text || '').split('\n')) {
    const match = line.match(/^\s*(?:[-*•]\s*)?([^：:]{1,6})[：:]\s*(.*)$/);
    if (match && names.includes(match[1].trim())) { current = match[1].trim(); result[current] = match[2].trim(); }
    else if (current && line.trim()) result[current] += line.trim();
  }
  return result;
}

const visibleNames = text => /^(无|没有|空镜)/.test(String(text || '').trim()) ? [] : splitNames(text);
const none = text => /^(无|没有)?$/.test(String(text || '').trim());

// One shot: camera, where everyone stands and faces, then what happens. A spoken row says what the speaker does
// while talking (and, only when the script shows it, just before) and how the others react; a silent row its action.
// A field name opens the text or follows a sentence end, so 「做解释的动作。」 inside a field is not a field.
const shotLabels = { 机位: 'camera', 站位与朝向: 'positions', 开口前: 'before', 说话时: 'speaking', 听的人: 'listeners', 动作: 'action' };
function shotFields(body) {
  const marks = [...body.matchAll(/(?:^|(?<=[。；;\s]))(机位|站位与朝向|开口前|说话时|听的人|动作)\s*[：:]/g)];
  const value = {};
  marks.forEach((mark, i) => {
    const key = shotLabels[mark[1]];
    if (!(key in value)) value[key] = trimEnd(body.slice(mark.index + mark[0].length, marks[i + 1]?.index ?? body.length));
  });
  return Object.fromEntries(Object.values(shotLabels).map(key => [key, none(value[key]) ? '' : value[key] || '']));
}

// "称呼：内容" lines of a section; the name is the speaker or person as the script calls them.
const named = text => String(text || '').split('\n').map(line => line.trim().replace(/^[-*•]\s*/, ''))
  .map(line => line.match(/^([^：:]{1,12}?)\s*[：:]\s*(.+)$/)).filter(Boolean).map(([, name, value]) => ({ name: name.trim(), value: trimEnd(value) }));

export function parseDirection(text) {
  const headers = [...String(text || '').matchAll(/^##\s*第\s*(\d+)\s*段.*$/gm)], result = new Map();
  headers.forEach((header, i) => {
    const block = text.slice(header.index + header[0].length, headers[i + 1]?.index ?? text.length), parts = sections(block);
    const frame = fields(parts['关键帧'], keyframeFields.map(([, name]) => name));
    const keyframe = Object.fromEntries(keyframeFields.map(([key, name]) => [key, trimEnd(frame[name])]));
    const voices = named(parts['声线']).map(({ name, value }) => ({ name, zh: value }));
    const shotHead = /^镜头\s*\d+[^：:\n]{0,20}[：:]\s*/;
    const shots = String(parts['镜头'] || '').split(/^\s*(?=镜头\s*\d+[^：:\n]{0,20}[：:])/m).map(item => item.trim()).filter(item => shotHead.test(item))
      .map(item => ({ number: Number(item.match(/\d+/)[0]), ...shotFields(item.replace(shotHead, '')) }));
    result.set(Number(header[1]), { keyframe: { ...keyframe, visible: visibleNames(frame['入画']), declared: Boolean(frame['入画']) },
      summary: trimEnd(parts['概要']), voices, actions: named(parts['动作线']), shots,
      soundscape: trimEnd(parts['声音']), changes: String(parts['改动'] || '').trim() });
  });
  return result;
}

function planFor(directions, segments, index, missing, problems) {
  const segment = segments.find(item => item.index === index), plan = directions.get(index);
  if (!segment) problems.push(`${label(index)}：分段剧本里没有这一段`);
  else if (!plan) problems.push(`${label(index)}：${missing}`);
  return segment && plan ? { segment, plan, name: label(index), cast: splitNames(segment.cast) } : null;
}

// What the keyframe image prompt relies on, per wanted segment. Problems go back to the writer as-is.
export function checkKeyframes(directions, segments, wanted) {
  const problems = [];
  for (const index of wanted) {
    const found = planFor(directions, segments, index, '没有写关键帧提示词', problems);
    if (!found) continue;
    const { segment, plan, name, cast } = found;
    for (const [key, field] of keyframeFields) {
      if (key === 'visible' ? !plan.keyframe.declared : !plan.keyframe[key]) problems.push(`${name}：关键帧缺少「${field}」`);
    }
    for (const person of plan.keyframe.visible) if (!cast.includes(person)) problems.push(`${name}：入画的「${person}」不在本段出场名单（${cast.join('、')}）里，用名单里的称呼`);
    const described = keyframeFields.slice(1).map(([key, field]) => [`关键帧${field}`, plan.keyframe[key]]);
    for (const echo of lineEchoes(segment, described, cast)) problems.push(echoProblem(name, echo));
  }
  return problems;
}

// What the video prompt relies on, per wanted segment.
export function checkDirection(directions, segments, wanted) {
  const problems = [], voiceOf = new Map();
  for (const index of wanted) {
    const found = planFor(directions, segments, index, '没有写导演方案', problems);
    if (!found) continue;
    const { segment, plan, name, cast } = found;
    if (!plan.summary) problems.push(`${name}：缺少「概要」`);
    const speakers = [...new Set(segment.rows.filter(row => row.line).map(row => row.speaker))];
    for (const speaker of speakers) {
      const voice = plan.voices.find(item => item.name === speaker);
      if (!voice?.zh) problems.push(`${name}：缺少「${speaker}」的声线，一行写成「${speaker}：中文声线」`);
      else if (voiceOf.has(speaker) && voiceOf.get(speaker).text !== voice.zh) {
        problems.push(`${name}：「${speaker}」的声线和${voiceOf.get(speaker).segment}写得不一样，同一个角色全片用同一句`);
      } else voiceOf.set(speaker, { text: voice.zh, segment: name });
    }
    for (const item of plan.actions) if (!cast.includes(item.name)) problems.push(`${name}：动作线的「${item.name}」不在本段出场名单（${cast.join('、')}）里，用名单里的称呼`);
    if (plan.shots.length !== segment.rows.length) problems.push(`${name}：剧本有 ${segment.rows.length} 行，镜头写了 ${plan.shots.length} 个，应一行一个、按顺序`);
    plan.shots.forEach((shot, i) => {
      const row = segment.rows[i];
      if (!row) return;
      const wanted = [['camera', '机位'], ['positions', '站位与朝向'], ...(row.line ? cast.includes(row.speaker) ? [['speaking', '说话时']] : [] : [['action', '动作']])];
      for (const [key, field] of wanted) if (!shot[key]) problems.push(`${name}：镜头${i + 1}缺少「${field}」`);
    });
    if (!plan.soundscape) problems.push(`${name}：缺少「声音」`);
    // Dialogue is placed by the program inside <d></d>; everything the director wrote is description.
    const described = [['概要', plan.summary], ...plan.voices.map(voice => [`${voice.name}的声线`, voice.zh]),
      ...plan.actions.map(item => [`${item.name}的动作线`, item.value]), ['声音', plan.soundscape],
      ...plan.shots.flatMap((shot, i) => Object.entries(shotLabels).map(([field, key]) => [`镜头${i + 1}的${field}`, shot[key]]))];
    for (const echo of lineEchoes(segment, described, cast)) problems.push(echoProblem(name, echo));
  }
  return problems;
}
