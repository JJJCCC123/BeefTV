import { readFileSync } from 'node:fs';
import { inputsOf } from './model.mjs';
import { flowFault } from './faults.mjs';
import { rewriteMode, rewriteModes, storyInputStage } from './story-routing.mjs';
import { checkDialogueFit, checkSegments, dialogueChars, dialogueLimits, parseSegments, resolveSegmentLength,
  segmentDialogue, segmentLengthPresets, splitNames, transcriptDialogue, transcriptLines } from './segment-script.mjs';
import { checkDirection, checkKeyframes, parseDirection } from './director.mjs';

export const storyStages = ['rewrite', 'script', 'keyframePrompts', 'director'];
// Text steps that write one plan per segment of this round, checked against the script.
const segmentPlans = { keyframePrompts: checkKeyframes, director: checkDirection };
const recognitionOf = binding => binding.stages.recognition || binding.controller;
// Writing rules per rewrite mode, appended to the rewrite instruction. 激进改写 has none yet: list its file here once decided.
const rewriteRules = Object.fromEntries(Object.entries({ light: 'rewrite-rules-light.txt' })
  .map(([mode, file]) => [mode, readFileSync(new URL(`./assets/${file}`, import.meta.url), 'utf8').trim()]));

export function sourceSeconds(doc, binding) {
  const recognition = recognitionOf(binding);
  const recorded = recognition.metadata?.shotAnalysisInput?.durationSeconds;
  if (recorded > 0) return recorded;
  const ms = inputsOf(doc, recognition).find(node => node.type === 'video')?.metadata?.durationMs;
  if (ms > 0) return Number((ms / 1000).toFixed(2));
  throw flowFault('source-duration', '读取不到原片时长，请重新执行原片识别');
}

// Everything the program decides for this step; the node's authored prompt stays untouched.
export function storyPlan(doc, binding, stage, { videoMaxSeconds } = {}) {
  if (segmentPlans[stage]) return segmentPlan(binding, stage);
  const seconds = sourceSeconds(doc, binding), settings = binding.settings || {};
  if (stage === 'rewrite') {
    const source = transcriptLines(recognitionOf(binding).metadata?.content || '');
    const limits = dialogueLimits(seconds), mode = rewriteMode(binding.controller);
    return { check: { sourceSeconds: seconds },
      instruction: `本次改写方式：${rewriteModes[mode]}。原片时长 ${seconds} 秒，原声 ${source.length} 句、${dialogueChars(source)} 字。`
        + `改写稿全部台词（含内心OS、电话、画外）不超过 ${limits.lines} 句、${limits.chars} 字，按每秒约 4 字的语速才能拍进和原片相近的时长。`
        + (rewriteRules[mode] ? `\n\n${rewriteRules[mode]}` : '') };
  }
  const length = resolveSegmentLength(settings.segmentLength, videoMaxSeconds);
  const upstream = transcriptLines(storyUpstream(binding)?.metadata?.content || '');
  const low = (seconds * 0.8).toFixed(1), high = (seconds * 1.2).toFixed(1);
  // Without a rewrite the original lines are used verbatim; at the video model's speaking rate they take
  // what they take, so only the rewrite can hold the film near the source length.
  const verbatim = storyInputStage(binding.controller, binding.stages) !== 'rewrite';
  return { check: { sourceSeconds: seconds, minSegmentSeconds: length.min, maxSegmentSeconds: length.max, ...(verbatim ? { verbatimSource: true } : {}) },
    instruction: (verbatim ? `原片时长 ${seconds} 秒。本次不改写，原片台词逐字照用，总时长按台词需要来，不受原片时长限制；`
      : `原片时长 ${seconds} 秒。分段剧本总时长以 ${seconds} 秒为目标，不超过 ${high} 秒、不少于 ${low} 秒；`)
      + `每段 ${length.min}—${length.max} 秒${length.note ? `（${length.note}）` : ''}；台词每秒不超过 4 个字。`
      + `上游原声文案共 ${upstream.length} 句，全部逐字使用、顺序不变；一句台词长到一段放不下时，在句号、问号、感叹号处拆成几行，可以分在相邻两段。`
      // V7: the director takes the acting and the inner thought from this cell, so it must be there to take.
      + '「表情 · 语气 · 内心」栏：说台词的行和人物有反应的行，写完看得见的表情和听得见的语气后，接一句此刻的内心（在想什么、怕什么），'
      + '例如「眉头拧紧，嗓门拔高……怕一年的收成打了水漂」；只有动作声、环境声的行写清声音即可。'
      + '视频模型会把描述里与台词相同的字念出来：时间地点、关键帧、画面、表情、段尾里不出现同段任何一句台词里连续三个字（人名除外），也不用引号。'
      // V7 wrote the script from the source's own shots; recognition lists them with times when it has them.
      // A model read "the segment the source time falls in" as one segment per source shot.
      + '画面照原片：上游的「## 原片镜头」和每句台词标的原片秒数是原片怎么拍的，只用来安排每一行的画面：人物入画、开门、进门、离开这类动作，写在原片里它前后说的那句台词旁边的那一行，原片里没有的动作镜头不加。'
      + '分段仍按「怎么分段」：同一地点、同一时间连续的戏放进同一段，不按原片镜头一镜一段。'
      // The keyframe image paints every person the frame names, and a video model cannot open onto a space the
      // first frame never showed: someone behind a shut door ends up standing in the room.
      + '关键帧是本段第一秒的画面，只写镜头里看得见的人和物；本段当面说话的人（内心OS、电话、旁白、画外除外）开场就要在关键帧里，用出场名单里的称呼写明。'
      + '要隔着门出场的人，让门在上一段结尾打开，这一段从人已经在画面里开始；关着的门外、画外、电话那头的人不写进关键帧。' };
}

const label = index => `第${String(index).padStart(2, '0')}段`;

const formats = {
  keyframePrompts: ['## 第NN段｜段名', '### 关键帧', '入画：这一帧画面里看得见的人，用出场名单里的称呼，顿号分隔；没有人写「无」',
    '场景：…', '镜头：…', '画面瞬间：…', '光线：…'],
  director: ['## 第NN段｜段名', '### 概要', '…', '### 声线', '称呼：中文声线', '### 动作线', '称呼：动作 → 动作 → 动作',
    '### 镜头', '镜头1：机位：…。站位与朝向：…。开口前：无。说话时：…。听的人：…。', '镜头2：机位：…。站位与朝向：…。动作：…。（剧本这一行没有台词时）',
    '### 声音', '…', '### 改动', '…'],
};
const rules = {
  keyframePrompts: '关键帧就是镜头1的第一帧：机位、景别和剧本第1行的画面一致。入画只写此刻镜头里看得见的人，关着的门外、画外、电话那头的人不写；'
    + '关键帧各项里不要提不在画面里的人。',
  // H3's prompt polish rewrites every video prompt into its own layout; a plan already written that way passes
  // through it nearly word for word, so the director writes what the polish would.
  director: '关键帧提示词已经定稿，关键帧图按它出好了。你写的东西由程序按 H3 提示词润色后的格式拼成视频提示词，台词由程序照剧本放进去，你不写台词。'
    + '概要用一两句写这段谁在哪里做了什么、结果怎样、摄影机在谁这一侧，不引用台词。'
    + '声线的称呼和剧本台词里的说话人一字不差，同一个角色每段用同一句。'
    + '动作线每个出场人物一行，用箭头连起这段里看得见的几个动作。'
    + '镜头按剧本表格逐行对应，不增不减。机位写景别、摄影机在谁哪一侧、距离和怎么动；镜头1的机位和站位与关键帧一致，之后的镜头写清是切到新机位还是同一机位。'
    + '站位与朝向写此刻画面里每个人在画左、画右还是纵深，面朝哪边，手里拿着什么。'
    + '不穿帮：镜头之间每个人的位置、朝向、手里的东西和服装前后接得上，换机位只换景别和角度，不让人突然换位置、凭空出现或消失。'
    + '有台词的行：说话时写说话人边说边做的小动作和看得见的表情，把剧本表情栏里的情绪和内心变成手、眼、身体的动作；听的人写画面里其他人此刻的反应，没有写「无」。'
    + '开口前默认写「无」：台词在镜头一开始就说；只有剧本这一行的画面写明说话前先做的动作时，才在开口前写这个动作，一个动作，不超过一秒。'
    + '没有台词的行：动作写这一镜里谁按先后做了什么。'
    + '声音用中文写这个地方此刻的环境声和动作声，具体到声音来源。'
    + '剧本原文你觉得要改的，写在「改动」里交给人改剧本，程序不会替你改。',
};

// The segments this round shoots: the trial segments when chosen, otherwise all.
function wantedSegments(binding) {
  const segments = parseSegments(binding.stages.script?.metadata?.content || ''), trial = binding.settings?.trialSegments || [];
  if (!segments.length) throw flowFault('step-input', '请先完成：分段剧本');
  const outside = trial.filter(index => !segments.some(segment => segment.index === index));
  if (outside.length) throw flowFault('trial-segments', `试拍分段 ${outside.join('、')} 超出了分段剧本的 ${segments.length} 段，请重新选择`);
  return trial.length ? segments.filter(segment => trial.includes(segment.index)) : segments;
}

// The keyframe prompts and the director plan cover only this round's segments, in the format the program assembles from.
function segmentPlan(binding, stage) {
  const wanted = wantedSegments(binding);
  const roster = wanted.map(segment => {
    const cast = `- ${label(segment.index)}：出场 ${splitNames(segment.cast).join('、')}`;
    if (stage === 'keyframePrompts') return cast;
    const speakers = [...new Set(segment.rows.filter(row => row.line).map(row => row.speaker))];
    return `${cast}；剧本 ${segment.rows.length} 行，写 ${segment.rows.length} 个镜头；` + (speakers.length ? `声线写 ${speakers.join('、')}` : '没有人说话，声线写「无」');
  }).join('\n');
  return { check: { segments: wanted.map(segment => segment.index) },
    instruction: `本次只写 ${wanted.length} 段：\n${roster}\n\n`
      + `每段严格按下面的格式输出，标题和字段名一字不改，程序按它拼提示词：\n${formats[stage].join('\n')}\n\n`
      + rules[stage] + '你写的所有中文描述里不出现同段任何一句台词里连续三个字（人名除外），也不用引号。' };
}

export function storyUpstream(binding) {
  return storyInputStage(binding.controller, binding.stages) === 'rewrite' ? binding.stages.rewrite : recognitionOf(binding);
}

// A failed check is handed back once per attempt: the problems and the rejected draft. The rewrite writes its
// own lines, so only there may the repair reword them; later steps keep the upstream lines word for word.
export function repairInstruction(instruction, record, stage) {
  if (!record?.problems?.length) return instruction;
  return `${instruction}\n\n上一稿没有通过程序检查，问题如下：\n${record.problems.map(item => '- ' + item).join('\n')}\n`
    + `请在上一稿基础上修正这些问题，交付完整的新稿。${stage === 'rewrite' ? '只改有问题的地方，其他内容不动。' : '台词仍然一字不改。'}\n\n【上一稿】\n${record.content}`;
}

export function storyProblems(doc, binding, stage) {
  const node = binding.stages[stage], text = node?.metadata?.content || '', check = node?.metadata?.storyCheck;
  if (segmentPlans[stage]) {
    if (!check?.segments?.length) return ['缺少本次执行要求，请重新执行本步'];
    return segmentPlans[stage](parseDirection(text), parseSegments(binding.stages.script?.metadata?.content || ''), check.segments);
  }
  if (!check?.sourceSeconds) return ['缺少本次执行要求，请重新执行本步'];
  if (stage === 'rewrite') return checkDialogueFit(transcriptLines(text), check.sourceSeconds);
  const segments = parseSegments(text);
  const { problems } = checkSegments(segments, check);
  if (segmentDialogue(segments) !== transcriptDialogue(transcriptLines(storyUpstream(binding)?.metadata?.content || ''))) {
    problems.push('台词与上游原声文案不一致（增删、换字或顺序变化）');
  }
  return problems;
}

export function segmentLengthLabel(setting) {
  if (setting?.preset === 'custom') return `自定义 ${setting.min}—${setting.max} 秒`;
  const preset = segmentLengthPresets[setting?.preset] || segmentLengthPresets.perSecond;
  return `${preset.label} ${preset.min}—${preset.max} 秒`;
}
