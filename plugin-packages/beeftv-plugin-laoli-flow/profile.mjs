import { laoliMode } from './modes.mjs';

export const laoliWorkflowVersion = 7;

const step = (key, label, inputs, kind = 'text') => ({ key, label, inputs, kind });
const script = [
  step('registration', '来源登记', ['source', 'setup']),
  step('ip', 'IP与角色', ['registration']),
  step('bible', '故事圣经', ['registration', 'ip']),
  step('episodes', '分集规划', ['bible', 'ip']),
  step('script', '正式剧本', ['episodes', 'bible', 'ip', 'source']),
  step('roundtable', '圆桌审稿', ['script', 'source', 'bible']),
];
const production = [
  step('assets', '资产提示词', ['script', 'roundtable', 'ip', 'bible', 'episodes', 'setup']),
  step('assetImages', '资产出图', ['assets'], 'images'),
  step('decision', '导演决策', ['script', 'roundtable', 'bible', 'episodes', 'setup']),
  step('storyboard', '导演分镜', ['script', 'decision', 'assets', 'bible', 'episodes', 'setup']),
  step('feed', '投喂组装', ['storyboard', 'script', 'assets', 'setup']),
  step('qc', '出稿质检', ['feed', 'storyboard', 'script', 'assets', 'decision', 'bible', 'episodes']),
  step('matching', '素材挂载', ['feed', 'qc', 'assetImages'], 'matching'),
  step('video', '分镜视频', ['matching'], 'video'),
  step('delivery', '剪辑导出', ['video'], 'delivery'),
];

export function laoliProfile(mode, settings = {}, sourceText = '') {
  if (!laoliMode(mode)) throw new Error('未知老李模式');
  const entry = mode === 'benchmark' ? [step('sourceVideo', '当前视频', [], 'source-video'),
    step('recognition', '切分识别', ['sourceVideo'], 'recognition'), step('recon', '对标情报', ['recognition', 'source', 'setup'])]
    : mode === 'hotspot' ? [step('topics', '选题候选', ['source', 'setup']), step('recon', '选题情报', ['topics', 'source', 'setup'])] : [];
  const writing = mode === 'adaptation' && settings.sourceType === 'script'
    ? [step('script', '外来剧本润色', ['source', 'setup']), step('roundtable', '圆桌审稿', ['script', 'source'])]
    : script.map(item => item.key === 'registration' && entry.length ? { ...item, inputs: [...item.inputs,
      ...(mode === 'hotspot' ? ['topics', ...(settings.topicRoute === 'original' ? [] : ['recon'])] : ['recon'])] } : item);
  const clonedWriting = writing.map(item => ({ ...item, inputs: [...item.inputs] }));
  if (mode === 'benchmark') clonedWriting.find(item => item.key === 'roundtable').inputs.push('ip', 'episodes', 'recon');
  const stages = [step('setup', '开工配置', [], 'manual'), { ...step('source', mode === 'original' ? '创作需求' : mode === 'adaptation' ? '改编原文' : mode === 'benchmark' ? '补充要求（选填）' : '热点资料', [], 'manual'), ...(mode === 'benchmark' ? { optional: true } : {}) },
    ...entry, ...clonedWriting, ...production.map(item => ({ ...item, inputs: item.inputs.filter(key =>
      !['ip', 'bible', 'episodes'].includes(key) || writing.some(s => s.key === key)) }))];
  if (mode === 'benchmark' && !sourceText.trim()) {
    for (const item of stages) item.inputs = item.inputs.filter(key => key !== 'source');
  }
  return { mode, label: laoliMode(mode).label, stages, labels: Object.fromEntries(stages.map(s => [s.key, s.label])) };
}

export function profileOf(canvas) {
  const controller = canvas.nodes.find(n => n.metadata?.redrawWorkflow?.profile === 'laoli');
  if (!controller) return null;
  const sourceId = controller.metadata.redrawWorkflow.steps?.find(item => item.stage === 'source')?.nodeId;
  return laoliProfile(controller.metadata.redrawWorkflow.mode, controller.metadata.pluginData?.redrawMode,
    canvas.nodes.find(node => node.id === sourceId)?.metadata?.content || '');
}

export const setupFields = [
  ['style', '画风'], ['ratio', '画幅'], ['transition', '段缝衔接'],
  ['characterBoard', '人物图板式'], ['sceneLayout', '场景站位方案'], ['interaction', '确认方式'],
];

export function activeStages(canvas, profile = profileOf(canvas)) {
  const controller = canvas.nodes.find(n => n.metadata?.redrawWorkflow?.profile === 'laoli');
  const settings = controller?.metadata.pluginData?.redrawMode || {};
  return profile.stages.filter(s => !(profile.mode === 'hotspot' && s.key === 'recon' && settings.topicRoute === 'original'));
}
