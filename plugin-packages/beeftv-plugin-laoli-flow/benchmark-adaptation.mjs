import { workflowBinding } from '../beeftv-plugin-redraw-flow/model.mjs';
import { readSourceDimensions } from '../beeftv-plugin-redraw-flow/video-parameters.mjs';
import { automaticKeys, clearAutomaticValues, readAdaptation, sourceRatio } from './benchmark-config.mjs';
import { stageBasis } from './state.mjs';
import { hash } from '../beeftv-plugin-redraw-flow/shared.mjs';

// Auto-filled configuration is a previous result, never evidence for a new report.
export async function clearPreviousAdaptation(runtime) {
  return runtime.exclusive(async () => {
    const doc = await runtime.read(), binding = workflowBinding(doc);
    if (!automaticKeys(binding.settings).some(key => binding.settings[key] !== undefined)) return;
    const next = structuredClone(doc);
    clearAutomaticValues(workflowBinding(next).controller);
    await runtime.commitUnlocked(doc, next);
  });
}

export async function applyBenchmarkAdaptation(runtime, basis, taskId) {
  const original = await runtime.read(), binding = workflowBinding(original);
  const report = readAdaptation(binding.stages.recon.metadata.content);
  const shotCount = binding.stages.recognition.metadata.shotAnalysisInput?.shotCount;
  if (!Number.isInteger(shotCount) || shotCount < 1 || report.evidence.some(item => item.shotIndex > shotCount)) throw new Error('原片适配依据引用了不存在的原镜');
  const source = binding.stages.sourceVideo;
  const resourceId = source.metadata.storageKey?.slice('resource:'.length);
  if (!resourceId || binding.stages.recognition.metadata.shotAnalysisInput?.sourceResourceId !== resourceId) throw new Error('原片适配与当前识别素材不一致');
  const ratio = automaticKeys(binding.settings).includes('ratio') ? sourceRatio(await readSourceDimensions(runtime, source)) : binding.settings.ratio;
  const values = { ...report.adaptation, ratio };
  return runtime.exclusive(async () => {
    for (let attempt = 0; ; attempt++) {
      runtime.checkStopped();
      const doc = await runtime.read(), live = workflowBinding(doc), node = live.stages.recon;
      if (stageBasis(doc, node, 'recon') !== basis || node.metadata.taskId !== taskId
        || node.metadata.content !== binding.stages.recon.metadata.content
        || live.stages.sourceVideo.metadata.storageKey !== source.metadata.storageKey) {
        throw Object.assign(new Error('适配期间原片、规则或手动配置已变化，保留原任务，请重新执行对标情报'), { retryable: false });
      }
      const next = structuredClone(doc), target = workflowBinding(next);
      for (const key of automaticKeys(target.settings)) target.settings[key] = values[key];
      target.controller.metadata.content = JSON.stringify({ mode: 'benchmark', ...target.settings }, null, 2);
      target.stages.recon.metadata.laoliStageReceipt = { basis, taskId, adaptation: { sourceResourceId: resourceId, reportHash: hash(node.metadata.content) } };
      try { await runtime.commitUnlocked(doc, next); return { taskIds: [taskId], completedBasis: basis }; }
      catch (error) { if (error.flowCode !== 'canvas-conflict' || attempt >= 2) throw error; }
    }
  });
}
