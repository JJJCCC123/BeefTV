// Program-assembled prompts for one script segment: a keyframe still and the H3 multi-reference video.
// The keyframe prompt frames the still. The video prompt is laid out the way H3's prompt polish writes it, so the
// polish keeps what is written: the director's camera, positions, actions, voices and sound per shot, the script's
// dialogue and timing placed by the program.
import { defaultSegmentRules, innerVoice, offScreen, phoneVoice } from './segment-script.mjs';

const ref = id => `@[node:${id}]`;
const num = value => String(Number(Number(value).toFixed(2)));
const clause = text => `${String(text).trim().replace(/[。；;，,\s]+$/u, '')}。`;
const clock = value => {
  const ms = Math.round(Number(value) * 1000);
  return `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms % 60000 / 1000)).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};

// The planned seconds plus a short hold after the last line, rounded up to the selected model's duration grid.
// Spare time goes into acting before a line rather than to the end, so the hold stays short (the user: the
// performance finished, no more and no less; the line must be said to the end).
export function outputSeconds(seconds, duration = {}, tail = defaultSegmentRules.holdSeconds) {
  const min = duration.min ?? 1, max = duration.max ?? Infinity, step = duration.step ?? 1;
  if (seconds > max + 1e-8) return null;
  const value = Number((min + Math.max(0, Math.ceil((seconds + tail - min) / step - 1e-8)) * step).toFixed(6));
  return Math.min(value, max);
}

const lookOf = (cast, name) => {
  const item = cast.find(entry => entry.name === name);
  return item ? [item.identity, item.look].filter(Boolean).join('；') : '';
};
// Scene extraction names a cut "地点——段名"; the prompt only needs the place.
const sceneName = name => String(name).split(/——|--/)[0].trim();

// match carries only what is in the opening frame (openingRefs): scene first, then the people, then props.
export function keyframePrompt(match, keyframe, cast = []) {
  const lines = [`短剧第${match.index}段「${match.title}」镜头1的第一帧。单张完整的写实剧照，不是拼贴、分格或三视图；画面中不出现任何文字、字幕、标志或水印。`];
  if (match.scenes.length) lines.push(`场景参考：${match.scenes.map(item => ref(item.nodeId)).join(' ')}，只用来保持空间布局、陈设、材质和光线。`);
  if (match.characters.length) lines.push('人物设定图只用来锁定脸、发型和服装，不照搬设定图的姿势、分格和背景：', ...match.characters.map(item => {
    const look = lookOf(cast, item.role);
    return `- ${item.role}：${ref(item.nodeId)}${look ? `，${look}` : ''}`;
  }));
  if (match.props.length) lines.push('道具（外形与参考图一致）：', ...match.props.map(item => `- ${item.name}：${ref(item.nodeId)}`));
  lines.push(`场景：${keyframe.scene}。`, `镜头：${keyframe.camera}。`, `画面瞬间：${keyframe.moment}。`, `光线：${keyframe.light}。`,
    match.characters.length ? `画面里的人物只有${match.characters.map(item => item.role).join('、')}，共 ${match.characters.length} 人，不多画别人。` : '画面里没有人物。');
  return lines.join('\n');
}

// H3 says the line wherever the polished prompt marks it. Inner OS keeps H3's documented off-screen voiceover phrase
// with closed lips; someone not in the clip is only heard.
function spokenLine(row, number, seen, at, speaking) {
  const who = `${row.speaker} (S${number})`, said = `<d>[Chinese] ${row.line}</d>`, doing = speaking ? `，${speaking}` : '';
  if (innerVoice(row.kind)) return `${at} 起，${who} says in an off-screen voiceover: ${said} while the lips of ${row.speaker} remain completely closed.${speaking ? `独白时，${clause(speaking)}` : ''}`;
  if (phoneVoice(row.kind)) return seen ? `${at} 起，${who} 对着电话开口${doing}：${said} 说完嘴唇合上。` : `${at} 起，电话里传来 ${who} 的声音：${said}`;
  if (offScreen(row.kind) || !seen) return `${at} 起，${who} 在画外说：${said}`;
  return `${at} 起，${who} 开口${doing}：${said} 说完嘴唇合上。`;
}

// The polish's own whole-sequence direction, plus the rule the trials needed: business never delays a line.
const actingDirection = 'Acting direction for the whole sequence: nobody stands idle or poses for the camera. Every character is always occupied with some small piece of business — handling an object, finishing a movement, glancing at something off-topic. Small business never delays a line: each line starts at its marked second, and the speaker keeps the business going while talking; the listener carries the reactions, which arrive a beat late. Small involuntary gestures (swallowing, shifting weight, thumb rubbing an edge, a delayed look-up) matter more than polished facial expressions.';
const negative = 'Negative: extra characters, extra dialogue, lip movement during silence, studio backdrop visible, clothing changing between shots, warped hands, cartoon or CG look, text or watermark';
// A short beat the director may give a speaker before the line, inside the row's own time.
const beatSeconds = 0.8;

// H3's official full-reference sections (subject_definitions, summary, retention_analysis, detailed_description,
// overall_soundscape, non_diegetic_music) in the wording its polish produces.
export function videoPrompt(match, plan, cast = [], { keyframeId, seconds, style = '' } = {}) {
  const { segment } = match, rows = segment.rows;
  const speakers = [...new Set(rows.filter(row => row.line).map(row => row.speaker))], spoken = rows.filter(row => row.line).length;
  const number = name => speakers.indexOf(name) + 1, seen = name => match.characters.some(item => item.role === name);
  const voice = name => {
    const item = plan.voices.find(entry => entry.name === name), sample = match.voices.find(entry => entry.speaker === name);
    return `声音：${clause(item.zh)}${sample ? `音色与节奏参照 ${ref(sample.nodeId)}。` : ''}`;
  };
  const first = keyframeId ? ref(keyframeId) : '';
  let count = 0;
  const people = match.characters.map(item => ({ item, tag: `<Subject ${++count}>` }));
  const scenes = match.scenes.map(item => ({ item, tag: `<Subject ${++count}>` }));
  const props = match.props.map(item => ({ item, tag: `<Subject ${++count}>` }));
  const definitions = [
    ...people.map(({ item, tag }) => {
      const look = lookOf(cast, item.role), speaks = speakers.includes(item.role);
      // The face locks the face; the costume, when it has a slot, locks the clothes. A whole sheet locks both.
      const refs = item.face ? `脸型、五官和发型完全参照 ${ref(item.face)}${item.costume ? `，服装完全参照 ${ref(item.costume)}` : ''}；参考图的棚拍背景不得出现在画面里`
        : `外观完全参照人物设定图 ${ref(item.nodeId)}，设定图的分格和背景不得出现在画面里`;
      return `${tag}：${item.role}（${speaks ? `说话人 S${number(item.role)}` : '本段不说话'}）${look ? `，${look}` : ''}，${refs}，外形与服装全段固定。${speaks ? voice(item.role) : ''}`;
    }),
    ...speakers.filter(name => !seen(name)).map(name => `${name}（说话人 S${number(name)}，只闻其声，不出现在画面里）：${voice(name)}`),
    ...scenes.map(({ item, tag }, i) => `${tag}：${sceneName(item.name)}，空间、陈设、光线与材质完全参照 ${ref(item.nodeId)}${first && i === 0 ? `；首帧构图、人物站位与光线以 ${first} 为准` : ''}。`),
    ...props.map(({ item, tag }) => `${tag}：${item.name}，外形与材质完全参照 ${ref(item.nodeId)}。`),
  ];
  const end = rows.at(-1)?.end ?? 0, total = seconds ?? end;
  const summary = `${num(total)} 秒，${rows.length} 个镜头硬切，${clause(segment.place)}${plan.summary ? clause(plan.summary) : ''}`;
  const actionsOf = name => plan.actions.find(item => item.name === name)?.value;
  const retention = [
    ...people.map(({ item, tag }) => `${tag}：fully_preserved 脸型、五官、发型与服装，全段不变。${actionsOf(item.role) ? `动作：${clause(actionsOf(item.role))}` : ''}`),
    ...scenes.map(({ tag }, i) => `${tag}：fully_preserved 空间、陈设、光线与材质，不增减陈设。${first && i === 0 ? `首帧的构图、人物位置与光线状态完全参照 ${first}。` : ''}`),
    ...props.map(({ tag }) => `${tag}：fully_preserved 外形与材质。`),
    ...match.voices.map(sample => `${ref(sample.nodeId)}：reference 只参考${sample.speaker}的音色与节奏，不复制原声。`),
  ];
  const shots = rows.flatMap((row, i) => {
    const shot = plan.shots[i] || {};
    const frame = [shot.camera && clause(shot.camera), shot.positions && `站位与朝向：${clause(shot.positions)}`].filter(Boolean).join('');
    const head = i === 0 ? `[Shot 1] 0–${num(row.end)}s，${first ? `画面从 ${first} 首帧开始。` : ''}${frame}` : `[Shot ${i + 1}] At ${clock(row.start)}，${frame}`;
    if (!row.line) return [head, `→ ${shot.action ? clause(shot.action) : ''}这一镜没有人说话，嘴唇保持闭合，只有动作声和环境声。`];
    const before = shot.before && seen(row.speaker), speakAt = row.start + (before ? beatSeconds : 0);
    return [head,
      ...(before ? [`→ ${num(row.start)}–${num(speakAt)} 秒：${clause(shot.before)}`] : []),
      `→ ${spokenLine(row, number(row.speaker), seen(row.speaker), clock(speakAt), shot.speaking)}`,
      ...(shot.listeners ? [`→ ${row.speaker}说话时，${clause(shot.listeners)}`] : [])];
  });
  // The output runs past the last row; H3 fills unplanned time with speech unless told not to.
  const hold = total > end + 0.25 ? `${num(end)}–${num(total)} 秒：` : '';
  shots.push(`→ ${hold}镜头停住，无人说话，所有人嘴唇保持闭合${segment.ending ? `；${clause(segment.ending)}` : '。'}`);
  const quiet = spoken ? `全片只有这 ${spoken} 句台词，各说一次，句首的称呼只说一次，无其他人声、无低语、无背景交谈。` : '全片没有台词，无人声、无低语、无背景交谈。';
  return [
    'subject_definitions:', ...definitions, '',
    'summary:', summary, '',
    'retention_analysis:', ...retention, '',
    'detailed_description:', actingDirection, ...(style.trim() ? [style.trim()] : []), ...shots, '',
    'overall_soundscape:', `${plan.soundscape ? clause(plan.soundscape) : ''}${quiet}`, '',
    'non_diegetic_music: N/A', '',
    negative,
  ].join('\n');
}
