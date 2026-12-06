import { videoReviewProblem } from './video-review.mjs';
import { profileOf, activeStages } from '../beeftv-plugin-laoli-flow/profile.mjs';
import { storyInputStage } from './story-routing.mjs';

// This is a projection of the canvas. It never stores models, prompts or edges.
export const assetBranches = [
  { kind: 'character', label: '人物', stages: ['characters', 'characterPlan', 'characterImages'] },
  { kind: 'scene', label: '场景', stages: ['scenes', 'scenePlan', 'sceneImages'] },
  { kind: 'prop', label: '道具', stages: ['props', 'propPlan', 'propImages'] },
];
export const labels = {
  recognition: '原片识别', restoration: '内容还原', rewrite: '故事改写', script: '剧本整理', action: '动作可视化',
  characters: '人物提取', characterPlan: '人物方案', characterImages: '人物出图',
  scenes: '场景提取', scenePlan: '场景方案', sceneImages: '场景出图',
  props: '道具提取', propPlan: '道具方案', propImages: '道具出图',
  storyboard: 'V8分镜', matching: '逐镜资产匹配', video: '分镜视频', delivery: '剪辑台',
};

export function workflowBinding(canvas) {
  const controllers = canvas.nodes.filter(n => n.metadata?.redrawWorkflow);
  if (controllers.length > 1) throw new Error('本画布有多个流程，请先保留一套明确的流程绑定');
  const controller = controllers[0];
  if (!controller) return null;
  const steps = controller.metadata.redrawWorkflow.steps || [];
  const ids = new Map(canvas.nodes.map(n => [n.id, n]));
  const stages = { [controller.metadata.redrawWorkflow.controllerStage || 'recognition']: controller };
  for (const step of steps) if (ids.has(step.nodeId)) stages[step.stage] = ids.get(step.nodeId);
  // Video batches are real nodes; a historical missing template binding is not a node.
  if (!stages.video) {
    const templates = canvas.nodes.filter(n => n.metadata?.redrawTemplate?.controllerNodeId === controller.id
      && n.metadata.redrawTemplate.stage === 'video');
    if (templates.length === 1) stages.video = templates[0];
  }
  return { controller, stages, settings: controller.metadata.pluginData?.redrawMode || {} };
}

export function inputsOf(canvas, node) {
  if (!node) return [];
  const ids = new Set([
    ...canvas.connections.filter(e => e.toNodeId === node.id).map(e => e.fromNodeId),
    ...(node.metadata?.referenceNodeIds || []),
    ...[...(node.metadata?.composerContent || node.metadata?.prompt || '').matchAll(/@\[node:([^\]]+)\]/g)].map(m => m[1]),
  ]);
  return canvas.nodes.filter(n => ids.has(n.id));
}

// Result fields never become a second set of execution settings. All remaining
// metadata, including plugin parameters, comes from the actual node each time.
const resultFields = new Set(['content', 'previewContent', 'storageKey', 'taskId', 'taskOutcome', 'taskStatus', 'status',
  'error', 'taskError', 'progress', 'generationPreflightError', 'generationEffectKeys', 'outputParameterWarning', 'redrawWorkflow', 'shotAnalysisInput', 'shotAnalysisState',
  'redrawAssetHandoff', 'redrawMatchingAssets', 'redrawOutput', 'redrawAssetItem', 'pluginData',
  'assetId', 'resultOrigin', 'mimeType', 'width', 'height', 'durationMs', 'appH3Receipt', 'redrawSourceTaskId', 'redrawRunId', 'redrawTemplateApplied', 'redrawVideoReview', 'laoliStageReceipt']);
export function nodeConfiguration(node) {
  const config = Object.fromEntries(Object.entries(node?.metadata || {}).filter(([key]) => !resultFields.has(key) && !/^task[A-Z]|^generationSubmission|^generationError/.test(key)));
  const pluginData = Object.fromEntries(Object.entries(node?.metadata?.pluginData || {}).filter(([key]) => !['redrawMode','redrawRun','redrawDelivery','laoliApprovals'].includes(key)));
  if (Object.keys(pluginData).length) config.pluginData = pluginData;
  return config;
}

export function actionEnabled(canvas, binding = workflowBinding(canvas)) {
  const action = binding?.stages.action;
  return Boolean(action && inputsOf(canvas, binding.stages.storyboard).some(n => n.id === action.id));
}

export function executionOrder(canvas, { only, lane } = {}) {
  const binding = workflowBinding(canvas);
  if (!binding) throw new Error('请先加载模式');
  const { stages } = binding;
  const profile = profileOf(canvas);
  if (profile) {
    if (lane) throw new Error('请选择老李模式的单步或一键开始');
    const active = activeStages(canvas, profile);
    const selected = only ? active.filter(item => item.key === only) : active;
    if (!selected.length) throw new Error('该步骤不属于当前模式');
    const missing = selected.filter(item => !stages[item.key]);
    if (missing.length) throw new Error('流程缺少节点：' + missing.map(s => s.label).join('、'));
    // Graph order remains authoritative. Explicit profile edges are checked in
    // the adapter, so disconnecting a required input cannot silently skip it.
    const owner = new Map(active.map(s => [stages[s.key]?.id, s.key]));
    const result = [], visiting = new Set();
    const visit = key => {
      if (visiting.has(key)) throw new Error('当前流程连线形成循环');
      if (result.includes(key)) return;
      visiting.add(key);
      if (!only) for (const input of inputsOf(canvas, stages[key])) {
        const dependency = owner.get(input.id);
        if (dependency) visit(dependency);
      }
      visiting.delete(key); result.push(key);
    };
    selected.forEach(item => visit(item.key));
    return result;
  }
  if (lane && lane !== 'assets') throw new Error('未知执行线路');
  if (lane && only) throw new Error('请分别选择执行本步或执行资产线');
  if (only) {
    if (!labels[only] || (!stages[only] && only !== 'delivery')) throw new Error('该步骤尚未绑定真实节点');
    if (only === 'rewrite' && storyInputStage(binding.controller, stages) !== 'rewrite') throw new Error('请先启用故事改写');
    return [only];
  }
  const assetStages = assetBranches.flatMap(branch => branch.stages);
  const required = lane ? assetStages : ['recognition', 'restoration', 'script', 'storyboard', 'matching', 'video', ...assetStages];
  if (!lane && binding.settings.rewriteEnabled === true) required.push('rewrite');
  const missing = required.filter(s => !stages[s]);
  if (missing.length) throw new Error('流程缺少节点：' + missing.map(s => labels[s]).join('、'));
  const active = Object.keys(labels).filter(s => stages[s] && s !== 'delivery'
    && (!lane || assetStages.includes(s)) && (s !== 'action' || actionEnabled(canvas, binding))
    && (s !== 'rewrite' || storyInputStage(binding.controller, stages) === 'rewrite'));
  const owner = new Map(active.map(s => [stages[s].id, s]));
  for (const node of canvas.nodes) {
    const output = node.metadata?.redrawOutput;
    if (output?.controllerNodeId === binding.controller.id && active.includes(output.stage)) owner.set(node.id, output.stage);
  }
  const dependencies = new Map(active.map(s => [s, inputsOf(canvas, stages[s]).map(n => owner.get(n.id)).filter(Boolean)]));
  const result = [], visiting = new Set(), visited = new Set();
  const visit = stage => {
    if (visiting.has(stage)) throw new Error('当前流程连线形成循环：' + labels[stage]);
    if (visited.has(stage)) return;
    visiting.add(stage);
    for (const dep of dependencies.get(stage)) visit(dep);
    visiting.delete(stage); visited.add(stage); result.push(stage);
  };
  active.forEach(visit);
  // A video result needs both branches, regardless of their visual positions.
  if (!lane) result.push('delivery');
  return result;
}

export function stageState(canvas, stage, run) {
  const binding = workflowBinding(canvas);
  const node = binding?.stages[stage];
  const progress = run?.steps?.[stage];
  if (stage === 'rewrite' && binding && storyInputStage(binding.controller, binding.stages) !== 'rewrite') return { status: 'skipped', detail: '已关闭，使用还原稿' };
  const images = stage.endsWith('Images') ? imageStageState(canvas, binding, stage) : null;
  if (images?.status === 'succeeded' && !['running', 'retrying'].includes(progress?.status)) return images;
  if (['running', 'retrying', 'failed'].includes(progress?.status)) return { ...progress,
    status: progress.status === 'retrying' ? 'running' : progress.status,
    retryCount: Math.max(progress.retryCount || 0, ...Object.values(progress.items || {}).filter(item => item.status !== 'succeeded').map(item => item.retryCount || 0)) };
  if (stage === 'action' && !actionEnabled(canvas, binding)) return { status: 'skipped', detail: '未启用' };
  if (stage === 'delivery') return progress || { status: 'pending', detail: '沿用画布剪辑设置' };
  if (!node) return { status: 'missing', detail: '未绑定节点' };
  const m = node.metadata || {};
  if (m.status === 'loading' || ['running', 'queued', 'pending'].includes(m.taskStatus)) return { status: 'running' };
  if (m.status === 'error' || m.taskOutcome?.phase === 'failed') return { status: 'failed', detail: m.error || m.taskError };
  if (images) return images;
  if (stage === 'video') {
    const outputs = canvas.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === binding.controller.id
      && n.metadata.redrawOutput.executionId === binding.controller.metadata.redrawWorkflow.executionId && n.metadata.redrawOutput.stage === 'video');
    for (const output of outputs) {
      const problem = videoReviewProblem(output);
      if (problem) return { status: 'failed', detail: output.title + '：' + problem };
    }
    const ready = outputs.filter(n => n.metadata?.storageKey && (!n.metadata.taskId || n.metadata.taskOutcome?.phase === 'ready')).length;
    return { status: outputs.length && ready === outputs.length ? 'succeeded' : 'pending', detail: `${ready}/${outputs.length}` };
  }
  if (stage === 'recognition') return { status: m.shotAnalysisInput?.complete && m.shotAnalysisState?.stage === 'completed' ? 'succeeded' : 'pending' };
  if (progress?.status === 'succeeded') return progress;
  if (m.content && m.taskOutcome?.phase === 'ready') return { status: 'succeeded' };
  return { status: 'pending' };
}

function imageStageState(canvas, binding, stage) {
  const branch = assetBranches.find(b => b.stages[2] === stage);
  const handoff = binding?.stages[branch?.stages[1]]?.metadata?.redrawAssetHandoff;
  if (!handoff || handoff.executionId !== binding.controller.metadata.redrawWorkflow.executionId) return { status: 'pending' };
  const real = new Map(canvas.nodes.map(n => [n.id, n]));
  const ready = (handoff.nodeIds || []).filter(id => {
    const m = real.get(id)?.metadata;
    return m?.storageKey?.startsWith('resource:') && (!m.taskId || m.taskOutcome?.phase === 'ready');
  }).length;
  return { status: ready === handoff.count ? 'succeeded' : 'pending', detail: `${ready}/${handoff.count}` };
}

export function reconcileRun(run, host) {
  if (!run || run.status !== 'running' || host.running !== false) return run;
  const error = host.error || '';
  return { ...run, status: error ? 'failed' : 'stopped', error,
    steps: Object.fromEntries(Object.entries(run.steps || {}).map(([key, step]) => [key,
      ['running', 'retrying'].includes(step.status) ? { ...step, status: error ? 'failed' : 'pending', error } : step])) };
}

export function settingsPatch(controller, patch) {
  return { ...controller, metadata: { ...controller.metadata, pluginData: {
    ...controller.metadata?.pluginData,
    redrawMode: { ...controller.metadata?.pluginData?.redrawMode, ...patch },
  } } };
}

export function missingStepInputs(canvas, stage) {
  const binding = workflowBinding(canvas), run = binding?.controller.metadata?.pluginData?.redrawRun;
  const dependencies = stage === 'delivery' ? ['video'] : inputsOf(canvas, binding?.stages[stage])
    .map(node => Object.keys(binding.stages).find(key => binding.stages[key].id === node.id)).filter(Boolean);
  return dependencies.filter(key => stageState(canvas, key, run).status !== 'succeeded');
}
