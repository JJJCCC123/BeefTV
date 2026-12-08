import { storyInputStage } from './story-routing.mjs';

// This is a projection of the canvas. It never stores models, prompts or edges.
export const assetBranches = [
  { kind: 'character', label: '人物', stages: ['characters', 'characterPlan', 'characterImages'] },
  { kind: 'scene', label: '场景', stages: ['scenes', 'scenePlan', 'sceneImages'] },
  { kind: 'prop', label: '道具', stages: ['props', 'propPlan', 'propImages'] },
];
export const labels = {
  recognition: '整理还原', extraction: '原片提取', rewrite: '故事改写', script: '分段剧本',
  characters: '人物提取', characterPlan: '人物方案', characterImages: '人物出图',
  scenes: '场景提取', scenePlan: '场景方案', sceneImages: '场景出图',
  props: '道具提取', propPlan: '道具方案', propImages: '道具出图',
  keyframePrompts: '关键帧提示词', keyframes: '关键帧', director: '导演', video: '分镜视频', delivery: '剪辑',
};
// The director writes the video prompts after seeing the finished keyframes; it reads no keyframe node, so the
// order is fixed here rather than by an edge.
export const fixedDependencies = { director: ['keyframes'], delivery: ['video'] };
// One keyframe and one multi-reference video per script segment, created by the program.
export const segmentStages = ['keyframes', 'video'];
// Editing is handed to Codex; until that lands it stays out of runs.
const pendingStages = { delivery: '待接入：交给 Codex 剪辑' };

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
  'assetId', 'resultOrigin', 'mimeType', 'width', 'height', 'durationMs', 'appH3Receipt', 'redrawSourceTaskId', 'redrawRunId', 'redrawTemplateApplied', 'redrawVideoReview',
  // Program-written execution intent; its real inputs (source, settings) are part of the stage basis instead.
  'generationInstruction', 'storyCheck', 'redrawScript', 'redrawSegmentHandoff', 'redrawSegment', 'videoSegmentPlan', 'extractionInput', 'organizationCheck']);
export function nodeConfiguration(node) {
  const config = Object.fromEntries(Object.entries(node?.metadata || {}).filter(([key]) => !resultFields.has(key) && !/^task[A-Z]|^generationSubmission|^generationError/.test(key)));
  const pluginData = Object.fromEntries(Object.entries(node?.metadata?.pluginData || {}).filter(([key]) => !['redrawMode','redrawRun','redrawDelivery'].includes(key)));
  if (Object.keys(pluginData).length) config.pluginData = pluginData;
  return config;
}

export function executionOrder(canvas, { only, lane } = {}) {
  const binding = workflowBinding(canvas);
  if (!binding) throw new Error('请先加载模式');
  const { stages } = binding;
  if (lane && lane !== 'assets') throw new Error('未知执行线路');
  if (lane && only) throw new Error('请分别选择执行本步或执行资产线');
  if (only) {
    if (!labels[only] || pendingStages[only] || !stages[only]) throw new Error(pendingStages[only] || '该步骤尚未绑定真实节点');
    if (only === 'rewrite' && storyInputStage(binding.controller, stages) !== 'rewrite') throw new Error('请先启用故事改写');
    return [only];
  }
  const assetStages = assetBranches.flatMap(branch => branch.stages);
  const required = lane ? assetStages : ['extraction', 'recognition', 'script', ...assetStages, 'keyframePrompts', 'director', ...segmentStages];
  if (!lane && storyInputStage(binding.controller, stages) === 'rewrite') required.push('rewrite');
  const missing = required.filter(s => !stages[s]);
  if (missing.length) throw new Error('流程缺少节点：' + missing.map(s => labels[s]).join('、'));
  const active = Object.keys(labels).filter(s => stages[s] && !pendingStages[s]
    && (!lane || assetStages.includes(s))
    && (s !== 'rewrite' || storyInputStage(binding.controller, stages) === 'rewrite'));
  const owner = new Map(active.map(s => [stages[s].id, s]));
  for (const node of canvas.nodes) {
    const output = node.metadata?.redrawOutput;
    if (output?.controllerNodeId === binding.controller.id && active.includes(output.stage)) owner.set(node.id, output.stage);
  }
  const dependencies = new Map(active.map(s => [s, [...inputsOf(canvas, stages[s]).map(n => owner.get(n.id)).filter(Boolean),
    ...(fixedDependencies[s] || []).filter(dependency => active.includes(dependency))]]));
  const result = [], visiting = new Set(), visited = new Set();
  const visit = stage => {
    if (visiting.has(stage)) throw new Error('当前流程连线形成循环：' + labels[stage]);
    if (visited.has(stage)) return;
    visiting.add(stage);
    for (const dep of dependencies.get(stage)) visit(dep);
    visiting.delete(stage); visited.add(stage); result.push(stage);
  };
  active.forEach(visit);
  return result;
}

export function stageState(canvas, stage, run) {
  const binding = workflowBinding(canvas);
  const node = binding?.stages[stage];
  const progress = run?.steps?.[stage];
  if (stage === 'rewrite' && binding && storyInputStage(binding.controller, binding.stages) !== 'rewrite') return { status: 'skipped', detail: '已关闭，分段剧本直接用识别结果' };
  if (pendingStages[stage]) return { status: 'skipped', detail: pendingStages[stage] };
  const images = stage.endsWith('Images') ? imageStageState(canvas, binding, stage)
    : segmentStages.includes(stage) ? segmentStageState(canvas, binding, stage) : null;
  if (images?.status === 'succeeded' && !['running', 'retrying'].includes(progress?.status)) return images;
  if (['running', 'retrying', 'failed'].includes(progress?.status)) return { ...progress,
    status: progress.status === 'retrying' ? 'running' : progress.status,
    retryCount: Math.max(progress.retryCount || 0, ...Object.values(progress.items || {}).filter(item => item.status !== 'succeeded').map(item => item.retryCount || 0)) };
  if (!node) return { status: 'missing', detail: '未绑定节点' };
  const m = node.metadata || {};
  if (m.status === 'loading' || ['running', 'queued', 'pending'].includes(m.taskStatus)) return { status: 'running' };
  if (m.status === 'error' || m.taskOutcome?.phase === 'failed') return { status: 'failed', detail: m.error || m.taskError };
  if (images) return images;
  // The segmented script is built by the program from the shot table; it belongs to one source film.
  if (stage === 'script') return { status: m.content && m.redrawScript && m.redrawScript.executionId === binding.controller.metadata.redrawWorkflow.executionId ? 'succeeded' : 'pending' };
  if (stage === 'recognition') return { status: m.shotAnalysisInput?.complete && m.shotAnalysisState?.stage === 'completed' ? 'succeeded' : 'pending' };
  if (stage === 'extraction') return { status: m.extractionInput?.complete ? 'succeeded' : 'pending' };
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

// The template records which segment nodes belong to this round; each counts once its media is back.
// A trial round covers only the chosen segments; changing or clearing the choice reopens the stage.
function segmentStageState(canvas, binding, stage) {
  const handoff = binding?.stages[stage]?.metadata?.redrawSegmentHandoff;
  if (!handoff || handoff.executionId !== binding.controller.metadata.redrawWorkflow.executionId) return { status: 'pending' };
  if (JSON.stringify(handoff.trial || []) !== JSON.stringify(binding.settings.trialSegments || [])) return { status: 'pending' };
  const real = new Map(canvas.nodes.map(n => [n.id, n]));
  const ready = (handoff.nodeIds || []).filter(id => {
    const m = real.get(id)?.metadata;
    return m?.storageKey?.startsWith('resource:') && (!m.taskId || m.taskOutcome?.phase === 'ready');
  }).length;
  return { status: ready === handoff.nodeIds.length ? 'succeeded' : 'pending', detail: `${ready}/${handoff.nodeIds.length}` };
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
