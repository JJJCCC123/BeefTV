import { workflowBinding, inputsOf } from '../beeftv-plugin-redraw-flow/model.mjs';
import { hash } from '../beeftv-plugin-redraw-flow/shared.mjs';
import { setupFields, profileOf, activeStages } from './profile.mjs';
import { stageBasisInput, approvalStampInput } from './basis.mjs';
import { automaticKeys } from './benchmark-config.mjs';

export function stageBasis(doc, node, stage) {
  return hash(stageBasisInput(doc, node, stage));
}

export function approvalStamp(doc, stage) {
  const binding = workflowBinding(doc), node = binding.stages[stage];
  return hash(approvalStampInput(doc, stage, stageBasis(doc, node, stage)));
}

export function confirmationBefore(doc, stage) {
  const binding = workflowBinding(doc), profile = profileOf(doc), settings = binding.settings;
  const auto = profile.mode === 'benchmark' ? automaticKeys(settings) : [];
  const missing = setupFields.filter(([key]) => !auto.includes(key) && !settings[key]).map(([,label]) => label);
  if (profile.mode === 'adaptation' && !settings.sourceType) missing.push('原文类型');
  if (missing.length) return { kind: 'setup', message: '请完成首次配置：' + missing.join('、') };
  if (profile.mode === 'benchmark') {
    if (!binding.stages.sourceVideo?.metadata?.storageKey?.startsWith('resource:')) return { kind: 'directory', message: '请选择视频目录或给当前视频节点上传原片' };
  } else if (!binding.stages.source.metadata?.content?.trim()) return { kind: 'source', message: `请先填写${profile.labels.source}` };
  const ancestors = new Set();
  const visit = key => {
    if (ancestors.has(key)) return;
    ancestors.add(key);
    inputsOf(doc, binding.stages[key]).forEach(input => {
      const parent = Object.keys(binding.stages).find(s => binding.stages[s].id === input.id);
      if (parent) visit(parent);
    });
  };
  inputsOf(doc, binding.stages[stage]).forEach(input => {
    const parent = Object.keys(binding.stages).find(s => binding.stages[s].id === input.id);
    if (parent) visit(parent);
  });
  const gates = ['topics', 'recon', 'roundtable', 'assets', 'assetImages'];
  if (settings.interaction === 'stepwise') gates.push(...profile.stages.filter(s => s.kind === 'text').map(s => s.key));
  for (const key of new Set(gates)) {
    if (!ancestors.has(key) || !binding.stages[key]) continue;
    if (key === 'recon' && profile.mode === 'hotspot' && settings.topicRoute === 'original') continue;
    const node = binding.stages[key];
    if (key !== 'assetImages' && !node.metadata?.content?.trim()) continue;
    const stamp = approvalStamp(doc, key), approval = binding.controller.metadata.pluginData?.laoliApprovals?.[key];
    if (approval?.stamp !== stamp) return { kind: 'approval', stage: key, stamp,
      message: `请确认「${profile.labels[key]}」的本批完整结果后继续` };
  }
  return null;
}

export function validateStageInputs(doc, stage) {
  const binding = workflowBinding(doc), profile = profileOf(doc), active = activeStages(doc, profile);
  const item = active.find(s => s.key === stage);
  if (!item) throw new Error('步骤不属于当前模式');
  if (profile.mode === 'benchmark' && !['setup', 'source', 'sourceVideo', 'recognition', 'recon'].includes(stage)) {
    const recon = binding.stages.recon;
    if (recon.metadata.laoliStageReceipt?.basis !== stageBasis(doc, recon, 'recon')
      || recon.metadata.laoliStageReceipt?.adaptation?.reportHash !== hash(recon.metadata.content)
      || recon.metadata.laoliStageReceipt?.adaptation?.sourceResourceId !== binding.stages.sourceVideo.metadata.storageKey?.slice('resource:'.length)
      || setupFields.some(([key]) => !binding.settings[key])) {
      throw Object.assign(new Error('请先完成当前原片的对标情报与自动适配'), { retryable: false });
    }
  }
  for (const key of item.inputs) {
    if (!active.some(s => s.key === key)) continue;
    const input = binding.stages[key];
    if (!input || !inputsOf(doc, binding.stages[stage]).some(n => n.id === input.id)) throw new Error(`请连接「${profile.labels[key]}」到「${item.label}」`);
    if (input.metadata?.status === 'loading' || input.metadata?.taskOutcome && input.metadata.taskOutcome.phase !== 'ready') throw new Error(`上游尚未完成：${profile.labels[key]}`);
    const upstream = active.find(s => s.key === key);
    if (upstream.kind === 'source-video' && !input.metadata?.storageKey?.startsWith('resource:')) throw new Error('当前视频尚未保存到工作区');
    if (upstream.kind === 'recognition' && !input.metadata?.shotAnalysisInput?.complete) throw new Error('请先完成当前视频的切分识别');
    if (!upstream.optional && !['images', 'video', 'source-video', 'delivery'].includes(upstream.kind) && !input.metadata?.content?.trim()) throw new Error(`上游缺少完整正文：${profile.labels[key]}`);
  }
}
