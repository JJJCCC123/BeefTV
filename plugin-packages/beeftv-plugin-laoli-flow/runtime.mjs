import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { workflowBinding } from '../beeftv-plugin-redraw-flow/model.mjs';
import { hash, importFile } from '../beeftv-plugin-redraw-flow/shared.mjs';
import { laoliModeForCanvas } from './modes.mjs';
import { profileOf, setupFields } from './profile.mjs';
import { applyLaoliTemplate } from './template.mjs';
import { methodPrompts } from './method.mjs';
import { stageBasis, approvalStamp, confirmationBefore, validateStageInputs } from './state.mjs';
import { executeImages, assetOutputs } from './images.mjs';
import { prepareLaoliVideos } from './videos.mjs';
import { readAssets, readShots, readFeed, readObject, readTopics } from './contracts.mjs';
import { attachBenchmarkSources } from './benchmark-source.mjs';
import { updateStage } from './stage-write.mjs';
import { restoreImageTemplate } from './asset-template.mjs';
import { configureBenchmark, readAdaptation } from './benchmark-config.mjs';
import { applyBenchmarkAdaptation, clearPreviousAdaptation } from './benchmark-adaptation.mjs';
import { refreshProductionContext } from './production-context.mjs';

function clearTopicSelection(controller) {
  const settings = controller.metadata.pluginData.redrawMode;
  delete settings.topicChoice; delete settings.topicRoute;
  delete controller.metadata.pluginData.laoliApprovals;
  if (controller.metadata.content) controller.metadata.content = JSON.stringify({ mode: 'hotspot', ...settings }, null, 2);
}

export async function runtimeForCanvas(runtime) {
  if (laoliModeForCanvas(runtime.boot.request.canvasId)
    || (await runtime.read()).nodes.some(node => node.metadata?.redrawWorkflow?.profile === 'laoli')) return adaptLaoliRuntime(runtime);
  return runtime;
}

export async function adaptLaoliRuntime(runtime) {
  const native = { execute: runtime.execute, configure: runtime.configure, sources: runtime.sources,
    sourceForStep: runtime.sourceForStep, importSource: runtime.importSource, delivered: runtime.delivered };
  const state = await importFile(join(runtime.boot.skills['manju-hit-redraw'], 'scripts/canvas-state.mjs'));
  runtime.load = async doc => {
    const mode = runtime.boot.request.value?.mode || laoliModeForCanvas(doc.id)?.key || profileOf(doc)?.mode;
    const canvasMode = laoliModeForCanvas(doc.id)?.key;
    if (!mode || canvasMode && mode !== canvasMode) throw new Error('模式与当前画布不一致');
    const prompts = await methodPrompts(mode);
    if (mode === 'benchmark') prompts.recognition = await readFile(join(runtime.boot.skills['ability-shot-analysis'], 'references/recognition-rules.md'), 'utf8');
    const next = applyLaoliTemplate(doc, mode, { models: { recognition: runtime.config.defaultModelKey, ...runtime.boot.request.value?.models }, prompts });
    await state.atomicJSON(join(runtime.task.directory, 'before-laoli-load-' + doc.revision + '.json'), doc);
    return runtime.commit(doc, next);
  };
  runtime.sources = async () => [null];
  runtime.sourceForStep = async () => null;
  runtime.ensureSource = async doc => {
    const binding = workflowBinding(doc), workflow = binding.controller.metadata.redrawWorkflow;
    const identity = hash([binding.stages.source.metadata?.content || '', binding.settings.sourceType]);
    if (workflow.executionId && workflow.sourceIdentity === identity) return false;
    const owned = doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === binding.controller.id);
    if (owned.some(n => n.metadata?.status === 'loading' || ['running', 'queued', 'pending'].includes(n.metadata?.taskStatus))) throw new Error('旧素材还有运行中的任务，请先停止或取回原任务后再换素材');
    await state.atomicJSON(join(runtime.task.directory, 'before-laoli-source-' + doc.revision + '.json'), doc);
    const next = structuredClone(doc), fixed = new Set(Object.values(binding.stages).map(n => n.id));
    const remove = new Set(owned.filter(n => !fixed.has(n.id) && !n.metadata.redrawPersistent).map(n => n.id));
    next.nodes = next.nodes.filter(n => !remove.has(n.id));
    next.connections = next.connections.filter(e => !remove.has(e.fromNodeId) && !remove.has(e.toNodeId));
    for (const node of next.nodes.filter(n => fixed.has(n.id))) {
      if (['setup', 'source'].includes(node.metadata.laoliStage)) continue;
      for (const key of ['content','taskId','taskOutcome','taskStatus','storageKey','previewContent','error','taskError','laoliStageReceipt','redrawOutput','taskClientOperationId','generationSubmissionState']) delete node.metadata[key];
      node.metadata.status = 'idle';
      restoreImageTemplate(node);
    }
    const controller = next.nodes.find(n => n.id === binding.controller.id);
    if (profileOf(doc).mode === 'hotspot') clearTopicSelection(controller);
    controller.metadata.redrawWorkflow = { ...workflow, executionId: crypto.randomUUID(), sourceIdentity: identity,
      sourceText: binding.stages.source.metadata?.content || '' };
    delete controller.metadata.pluginData.laoliApprovals;
    delete controller.metadata.pluginData.redrawDelivery;
    await runtime.commit(doc, applyLaoliTemplate(next, profileOf(doc).mode, { prompts: await methodPrompts(profileOf(doc).mode) })); return true;
  };
  runtime.basis = stageBasis;
  runtime.beforeStage = confirmationBefore;
  runtime.validateStep = validateStageInputs;
  runtime.refreshAssets = async () => {}; // Matching consumes the complete current asset set.
  runtime.prepareVideoDrafts = () => prepareLaoliVideos(runtime);
  runtime.bind = async () => {}; // Creative modes do not use the redraw/recognition binding file.
  runtime.videoParameters = async (doc, template) => ({ size: template.metadata.size || workflowBinding(doc).settings.ratio,
    ...(template.metadata.vquality ? { vquality: template.metadata.vquality } : {}) });
  runtime.configure = async (doc, kind, value) => {
    const binding = workflowBinding(doc);
    if (kind === 'source') {
      if (typeof value?.content !== 'string') throw new Error(`请输入${profileOf(doc).labels.source}`);
      const next = structuredClone(doc), source = next.nodes.find(n => n.id === binding.stages.source.id);
      source.metadata = { ...source.metadata, content: value.content, status: 'success' };
      if (profileOf(doc).mode === 'hotspot' && value.content !== binding.stages.source.metadata.content) {
        const controller = next.nodes.find(n => n.id === binding.controller.id);
        clearTopicSelection(controller);
      }
      return runtime.commit(doc, applyLaoliTemplate(next, profileOf(doc).mode, { prompts: await methodPrompts(profileOf(doc).mode) }));
    }
    if (kind === 'setup') {
      if (profileOf(doc).mode === 'benchmark') {
        const allowed = [...setupFields.map(([key]) => key), 'autoFields'];
        const values = Object.fromEntries(allowed.filter(key => value?.[key] !== undefined).map(key => [key, value[key]]));
        const next = structuredClone(doc), target = workflowBinding(next);
        target.controller.metadata.pluginData.redrawMode = configureBenchmark(binding.settings, values);
        target.controller.metadata.content = JSON.stringify({ mode: 'benchmark', ...target.controller.metadata.pluginData.redrawMode }, null, 2);
        target.controller.metadata.status = 'success';
        return runtime.commit(doc, next);
      }
      const patch = Object.fromEntries([...setupFields.map(([key]) => key), 'sourceType'].filter(key => value?.[key] !== undefined).map(key => [key, value[key]]));
      if (setupFields.some(([key]) => typeof patch[key] !== 'string' || !patch[key].trim())) throw new Error('请完整填写开工配置');
      if (!['full','stepwise'].includes(patch.interaction) || !['16:9','9:16','21:9'].includes(patch.ratio)
        || !['四格','八格'].includes(patch.characterBoard) || !['C+','C++'].includes(patch.sceneLayout)) throw new Error('开工配置选项无效');
      if (profileOf(doc).mode === 'adaptation' && !['novel','script'].includes(patch.sourceType)) throw new Error('请选择小说/大纲或成型剧本');
      const next = structuredClone(doc), controller = next.nodes.find(n => n.id === binding.controller.id);
      controller.metadata.pluginData.redrawMode = { ...binding.settings, ...patch };
      controller.metadata.content = JSON.stringify({ mode: profileOf(doc).mode, ...controller.metadata.pluginData.redrawMode }, null, 2);
      controller.metadata.status = 'success';
      return runtime.commit(doc, applyLaoliTemplate(next, profileOf(doc).mode, { prompts: await methodPrompts(profileOf(doc).mode) }));
    }
    if (kind === 'approve') {
      const target = binding.stages[value?.stage];
      if (!target || value.stamp !== approvalStamp(doc, value.stage)) throw new Error('待确认内容已变化，请重新打开完整结果后确认');
      const next = structuredClone(doc), controller = next.nodes.find(n => n.id === binding.controller.id);
      if (value.stage === 'topics') {
        const candidate = readTopics(target.metadata.content).find(item => item.id === value.choice);
        if (!candidate || !['original','benchmark'].includes(value.route)) throw new Error('请选择当前候选中的编号及原创/对标路径');
        controller.metadata.pluginData.redrawMode = { ...binding.settings, topicChoice: candidate.id, topicRoute: value.route };
        controller.metadata.content = JSON.stringify({ mode: profileOf(doc).mode, ...controller.metadata.pluginData.redrawMode }, null, 2);
      }
      controller.metadata.pluginData.laoliApprovals = { ...controller.metadata.pluginData.laoliApprovals,
        [value.stage]: { stamp: approvalStamp(next, value.stage), acceptedAt: new Date().toISOString() } };
      return runtime.commit(doc, value.stage === 'topics' ? applyLaoliTemplate(next, profileOf(doc).mode, { prompts: await methodPrompts(profileOf(doc).mode) }) : next);
    }
    return native.configure(doc, kind, value);
  };
  runtime.delivered = async (doc, stage) => {
    const binding = workflowBinding(doc), node = binding.stages[stage], type = profileOf(doc).stages.find(s => s.key === stage)?.kind;
    if (type === 'manual') return Boolean(node.metadata.content?.trim());
    if (type === 'source-video') return Boolean(node.metadata.storageKey?.startsWith('resource:'));
    if (type === 'recognition') return native.delivered(doc, stage);
    if (type === 'images') {
      const assets = readAssets(binding.stages.assets.metadata.content), outputs = assetOutputs(doc);
      return assets.every(a => outputs.some(n => n.metadata.laoliAsset?.id === a.id && n.metadata.storageKey && (!n.metadata.taskId || n.metadata.taskOutcome?.phase === 'ready')));
    }
    if (type === 'delivery') return binding.controller.metadata.pluginData?.redrawDelivery?.status === 'succeeded';
    if (type === 'video') {
      const outputs = doc.nodes.filter(n => n.metadata?.redrawOutput?.stage === 'video' && n.metadata.redrawOutput.controllerNodeId === binding.controller.id
        && n.metadata.redrawOutput.executionId === binding.controller.metadata.redrawWorkflow.executionId);
      return outputs.length > 0 && outputs.every(n => n.metadata.storageKey && (!n.metadata.taskId || n.metadata.taskOutcome?.phase === 'ready'));
    }
    if (stage === 'recon' && profileOf(doc).mode === 'benchmark') {
      return Boolean(node.metadata.laoliStageReceipt?.adaptation?.sourceResourceId === binding.stages.sourceVideo.metadata.storageKey?.slice('resource:'.length)
        && node.metadata.laoliStageReceipt.adaptation.reportHash === hash(node.metadata.content)
        && node.metadata.laoliStageReceipt.basis === stageBasis(doc, node, stage) && node.metadata.taskOutcome?.phase === 'ready');
    }
    return Boolean(node.metadata.content?.trim() && (!node.metadata.taskId || node.metadata.taskOutcome?.phase === 'ready'));
  };
  runtime.execute = async (stage, intent) => {
    await refreshProductionContext(runtime, stage);
    const doc = await runtime.read(), binding = workflowBinding(doc), node = binding.stages[stage];
    const type = profileOf(doc).stages.find(s => s.key === stage)?.kind;
    if (type === 'manual') return { completedBasis: stageBasis(doc, node, stage) };
    if (type === 'source-video') return { completedBasis: stageBasis(doc, node, stage) };
    if (type === 'images') return executeImages(runtime, intent);
    if (type === 'matching') return runtime.prepareVideoDrafts();
    if (['recognition', 'video', 'delivery'].includes(type)) return native.execute(stage, intent);
    const basis = stageBasis(doc, node, stage);
    if (stage === 'recon' && profileOf(doc).mode === 'benchmark' && node.metadata.laoliStageReceipt?.basis === basis
      && node.metadata.taskOutcome?.phase === 'ready' && node.metadata.taskId) {
      return applyBenchmarkAdaptation(runtime, basis, node.metadata.taskId);
    }
    if (stage === 'recon' && profileOf(doc).mode === 'benchmark') await clearPreviousAdaptation(runtime);
    if (node.metadata.laoliStageReceipt?.basis === basis && await runtime.delivered(doc, stage)) return { taskIds: [node.metadata.taskId], completedBasis: basis };
    await updateStage(runtime, stage, basis, { redrawOutput: { controllerNodeId: binding.controller.id,
      executionId: binding.controller.metadata.redrawWorkflow.executionId, stage } });
    const receipt = await runtime.submitGeneration(node.id, 'text', { scope: hash([intent.receiptId, basis, intent.attempt]) });
    await runtime.collectGeneration(receipt);
    const latest = await runtime.read(), output = workflowBinding(latest).stages[stage];
    if (basis !== stageBasis(latest, output, stage)) throw Object.assign(new Error('执行期间输入或节点规则已变化，原任务已保留，请核对后重新执行'), { retryable: false });
    try {
      if (!output.metadata.content?.trim()) throw new Error(`「${profileOf(latest).labels[stage]}」文字任务未交付完整正文`);
      if (stage === 'assets') readAssets(output.metadata.content);
      if (stage === 'recon' && profileOf(latest).mode === 'benchmark') readAdaptation(output.metadata.content);
      if (stage === 'topics') readTopics(output.metadata.content);
      if (stage === 'storyboard') readShots(output.metadata.content);
      if (stage === 'feed') readFeed(output.metadata.content, workflowBinding(latest).stages.storyboard.metadata.content, workflowBinding(latest).stages.assets.metadata.content);
      if (stage === 'qc') {
        const check = readObject(output.metadata.content, '出稿质检');
        if (check.passed !== true || !Array.isArray(check.issues) || check.issues.length) throw Object.assign(new Error('出稿质检发现问题：' + (check.issues || []).join('；')), { retryable: false });
      }
    } catch (error) { error.retryable ??= output.metadata.taskOutcome?.regenerate === 'allowed'; throw error; }
    if (stage === 'recon' && profileOf(latest).mode === 'benchmark') return applyBenchmarkAdaptation(runtime, basis, receipt.taskId);
    await updateStage(runtime, stage, basis, { laoliStageReceipt: { basis, taskId: receipt.taskId } });
    return { taskIds: [receipt.taskId], completedBasis: basis };
  };
  attachBenchmarkSources(runtime, native, state);
  return runtime;
}
