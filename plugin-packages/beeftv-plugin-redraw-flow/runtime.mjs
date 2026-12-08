import { readFile, mkdir, realpath } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadTemplate } from './template.mjs';
import { inputsOf, workflowBinding, settingsPatch, labels, nodeConfiguration, stageState, missingStepInputs } from './model.mjs';
import { replaceRun } from './runner-core.mjs';
import { assetExecutor } from './runtime-assets.mjs';
import { extractSource, extractionNode as recognitionNode, extractionRevision } from './extraction.mjs';
import { organizeSource, organizationRevision } from './organization.mjs';
import { hash, importFile, retryingClient, serialExecutor, startPacer } from './shared.mjs';
import { generationExecutor } from './runtime-generation.mjs';
import { executeVideos } from './runtime-videos.mjs';
import { h3Connection } from './runtime-h3.mjs';
import { configureVideo, videoModels, videoModelDefaults } from './video-settings.mjs';
import { releaseVideoMemory } from './runtime-local.mjs';
import { scriptRevision } from './shot-script.mjs';
import { readVideoParameters } from './video-parameters.mjs';
import { executeTextStage } from './runtime-text.mjs';
import { applyInstruction, buildScriptStage, executeStoryStage } from './runtime-story.mjs';
import { extractionInstructions } from './asset-prompts.mjs';
import { storyPlan, storyStages } from './story-instruction.mjs';
import { resolveSegmentLength } from './segment-script.mjs';
import { attachReferences, referenceNodes, validateReferences, validateReferenceConfiguration } from './references.mjs';
import { executeKeyframes } from './runtime-segments.mjs';
import { sourceFiles, archiveSource, archiveDirectory } from './source-directory.mjs';
import { videoLimit } from './source-batch.mjs';
import { uploadSource } from './source-upload.mjs';
import { flowFault } from './faults.mjs';
import { validateTextOutput } from './text-validation.mjs';
import { revisionCheckedClient, updateCurrentDocument } from './canvas-write.mjs';
import { configureStoryRewrite, rewriteMode, storyInputStage } from './story-routing.mjs';

// A self-configured image channel returns each image inside its own request's response; a burst of requests sent
// together was lost together (charged upstream, nothing returned). New images of a run, asset images and keyframes
// together, therefore go out at least this far apart; earlier ones keep running. The backend's channel cap still applies.
const imageInterval = 10_000;

export async function createRuntime(boot, injected, { signal } = {}) {
  const base = boot.skills['manju-hit-redraw'];
  const state = await importFile(join(base, 'scripts/canvas-state.mjs'));
  const directory = join(boot.dataDir, 'workspace-outputs', 'redraw-flow', hash(boot.request.canvasId));
  await mkdir(directory, { recursive: true });
  const task = { canvasId: boot.request.canvasId, directory, skillRoots: [dirname(boot.skills['ability-shot-analysis'])] };
  let config;
  try { config = JSON.parse(await readFile(join(boot.skills['ability-shot-analysis'], 'references/runtime.json'), 'utf8')); }
  catch { throw flowFault('connection-config', '无法读取拉片技能的连接设置，请先修复技能连接。'); }
  const normalize = path => process.platform === 'win32' ? path.toLowerCase() : path;
  if (normalize(await realpath(config.dataDir)) !== normalize(await realpath(boot.dataDir))) throw flowFault('connection-workspace', '拉片技能连接的工作区与当前软件不同，请先更新技能连接。');
  const connection = injected || await state.connection(task);
  const client = retryingClient(revisionCheckedClient(connection), delay);
  const exclusive = serialExecutor(), paceImage = startPacer(imageInterval, ms => runtime.delay(ms));
  const step = await importFile(join(base, 'scripts/canvas-step.mjs'));
  const checkStopped = () => { if (signal?.aborted) throw flowFault('flow-stopped', '已停止执行，已受理任务和结果保留。'); };
  const runtime = {
    boot, task, client, config, exclusive, paceImage, signal, checkStopped,
    videoParameters: (doc, template, catalog) => readVideoParameters(runtime, doc, template, catalog),
    delay: async ms => {
      checkStopped();
      try { await delay(ms, undefined, { signal }); }
      catch (error) { checkStopped(); throw error; }
    },
    close: async () => { if (!injected) await connection.close(); },
    read: async (canvasId = task.canvasId) => {
      const { canvas } = await client.call('canvas.get', { canvasId });
      if (canvas?.id !== task.canvasId) throw new Error('当前画布身份不一致');
      return canvas;
    },
    patch: async (doc, nodes, fields) => {
      const updates = new Map(nodes.map(node => [node.id, node]));
      const ids = new Set(doc.nodes.map(node => node.id));
      return runtime.commit(doc, { ...doc, ...fields, nodes: [
        ...doc.nodes.map(node => updates.get(node.id) || node), ...nodes.filter(node => !ids.has(node.id)),
      ] });
    },
    commit: (doc, next) => exclusive(() => runtime.commitUnlocked(doc, next)),
    commitUnlocked: (doc, next) => client.call('canvas.document.commit', {
      canvasId: doc.id, expectedRevision: doc.revision, document: next, operationId: 'redraw-mode-' + crypto.randomUUID(),
    }),
    updateDocument: build => updateCurrentDocument(runtime, build),
    updateRun: (canvasId, run) => updateCurrentDocument(runtime, doc => {
      if (doc.id !== canvasId) throw new Error('当前画布身份不一致');
      const binding = workflowBinding(doc);
      return { ...doc, nodes: doc.nodes.map(n => n.id === binding.controller.id ? replaceRun(n, run) : n) };
    }),
    load: async doc => {
      const next = await loadTemplate(doc, boot.skills['manju-initial-canvas']);
      await state.atomicJSON(join(directory, 'before-load-' + doc.revision + '.json'), doc);
      return runtime.commit(doc, next);
    },
    configure: async (doc, kind, value) => {
      const binding = workflowBinding(doc);
      if (!binding) throw flowFault('mode-missing', '请先加载模式。');
      if (kind === 'rewrite') {
        const enabled = value?.enabled ?? storyInputStage(binding.controller, binding.stages) === 'rewrite';
        await runtime.commit(doc, configureStoryRewrite(doc, binding, enabled, value?.mode));
        return { enabled, mode: value?.mode, nodeId: binding.stages.rewrite.id };
      }
      if (kind === 'segment-length') {
        const length = { preset: value?.preset, ...(value?.preset === 'custom' ? { min: Number(value.min), max: Number(value.max) } : {}) };
        try { resolveSegmentLength(length); } catch (error) { throw flowFault('segment-length', error.message); }
        await runtime.patch(doc, [settingsPatch(binding.controller, { segmentLength: length })]);
        return length;
      }
      if (kind === 'trial-segments') {
        const segments = [...new Set((value?.segments || []).map(Number))].sort((a, b) => a - b);
        if (segments.some(index => !Number.isInteger(index) || index < 1)) throw flowFault('trial-segments', '试拍分段请填写段号，例如 3、7');
        await runtime.patch(doc, [settingsPatch(binding.controller, { trialSegments: segments })]);
        return { segments };
      }
      if (kind === 'review-stops') {
        const enabled = value?.enabled === true;
        await runtime.patch(doc, [settingsPatch(binding.controller, { reviewStops: enabled })]);
        return { enabled };
      }
      if (kind === 'image-fallback') {
        const model = typeof value?.model === 'string' ? value.model.trim() : '';
        if (model) {
          const [channel, name] = model.split('::'), { channels = [] } = await client.call('model.catalog', {});
          if (!channels.some(c => c.id === channel && (c.models || []).some(m => (m?.modelKey || m?.id || m) === name))) {
            throw flowFault('image-fallback', '备用出图模型不在模型目录里：' + model);
          }
        }
        await runtime.patch(doc, [settingsPatch(binding.controller, { imageFallbackModel: model })]);
        return { model };
      }
      if (kind === 'attach-references') {
        const next = attachReferences(doc, value?.kind, value?.nodeIds);
        await runtime.commit(doc, next);
        return { nodeIds: value.nodeIds };
      }
      if (kind === 'video') {
        return configureVideo(runtime, doc, binding.stages.video, value);
      }
      if (kind === 'release-video-memory') return releaseVideoMemory(runtime, value?.model);
      if (!['directory', 'characters', 'voices'].includes(kind)) throw new Error('未知前置配置');
      if (kind === 'directory') {
        const path = value?.path, completedAction = value?.completedAction;
        if (typeof path !== 'string' || !path.trim()) throw flowFault('directory-required', '请先选择本地视频文件夹。');
        if (!['keep', 'move'].includes(completedAction)) throw flowFault('directory-action', '请选择处理完成后保留或移动原片。');
        const { directory: selected, files } = await sourceFiles(path.trim());
        const limit = videoLimit(Object.hasOwn(value, 'videoLimit') ? value.videoLimit : binding.settings.videoLimit);
        const destination = value.archiveDirectory ?? binding.settings.archiveDirectory ?? '';
        if (typeof destination !== 'string') throw flowFault('archive-type', '请填写完成后移至的文件夹路径。');
        const archive = await archiveDirectory(selected, destination);
        await runtime.patch(doc, [settingsPatch(binding.controller, { completedAction, videoLimit: limit,
          archiveDirectory: destination.trim() ? archive : '' })], { sourceDirectory: selected });
        return { directory: selected, count: files.length };
      } else {
        value = validateReferences(doc, kind, value);
      }
      await runtime.patch(doc, [settingsPatch(binding.controller, { [kind]: value })]);
    },
    videoOptions: async () => {
      const models = videoModels(await client.call('model.catalog', { capability: 'video' }));
      const preferences = JSON.parse(await readFile(new URL('./assets/video-defaults.json', import.meta.url), 'utf8'));
      return { models, defaultModels: videoModelDefaults(models, preferences) };
    },
    h3Options: async () => {
      const { call } = await h3Connection(runtime, { autoLaunch: false });
      const result = await call('workflows');
      const preferences = JSON.parse(await readFile(new URL('./assets/video-defaults.json', import.meta.url), 'utf8'));
      const defaultWorkflow = preferences.client?.workflow;
      if (defaultWorkflow && !result.workflows.some(w => w.name === defaultWorkflow)) throw new Error('预设的全能无增强工作流暂不可用，请检查客户端；尚未切换工作流');
      return { defaultWorkflow, workflows: result.workflows
        .map(w => ({ name: w.name, configurableItems: w.configurableItems }))
        .sort((a, b) => Number(b.name === defaultWorkflow) - Number(a.name === defaultWorkflow)) };
    },
    sources: async doc => {
      const path = doc.sourceDirectory;
      if (!path) return [null];
      return (await sourceFiles(path)).files;
    },
    sourceForStep: async (doc, completed) => {
      const sources = inputsOf(doc, recognitionNode(workflowBinding(doc))).filter(n => n.type === 'video');
      if (sources.length !== 1) throw flowFault('source-binding', '请为原片提取连接唯一原视频节点。');
      // A single step always uses the current video. Only an empty source may
      // take the next directory item; downstream clicks never advance the queue.
      if (sources[0].metadata?.storageKey?.startsWith('resource:')) return null;
      if (!doc.sourceDirectory) throw flowFault('source-required', '请先导入原视频，或在「导入目录」选择视频文件夹。');
      const file = (await sourceFiles(doc.sourceDirectory)).files.find(file => !completed.includes(file.identity));
      if (!file) throw flowFault('source-empty', '目录中没有待处理视频，请添加新视频或选择其他目录。');
      return file;
    },
    finishSource: async file => {
      const doc = await runtime.read();
      if (workflowBinding(doc).settings.completedAction !== 'move') return { action: 'keep' };
      return { action: 'move', path: await archiveSource(doc.sourceDirectory, file, workflowBinding(doc).settings.archiveDirectory) };
    },
    importSource: async (doc, file) => {
      const binding = workflowBinding(doc);
      const sources = inputsOf(doc, recognitionNode(binding)).filter(n => n.type === 'video');
      if (sources.length !== 1) throw new Error('请为原片提取连接唯一原视频节点');
      const source = sources[0];
      if (source.metadata?.pluginData?.redrawSourceIdentity === file.identity) return;
      const resource = await uploadSource(client, doc.id, file);
      const next = resetSource(doc, binding, source, resource, file);
      await state.atomicJSON(join(directory, 'before-source-' + doc.revision + '.json'), doc);
      await runtime.commit(doc, next);
    },
    ensureSource: async doc => {
      const binding = workflowBinding(doc), sources = inputsOf(doc, recognitionNode(binding)).filter(n => n.type === 'video');
      if (sources.length !== 1) throw new Error('请连接唯一原视频节点');
      const id = sources[0].metadata?.storageKey?.match(/^resource:(.+)$/)?.[1];
      if (!id) throw new Error('原视频尚未保存到工作区');
      const previous = binding.controller.metadata.redrawWorkflow.sourceResourceId || binding.controller.metadata.shotAnalysisInput?.sourceResourceId;
      if (previous && previous !== id) {
        await state.atomicJSON(join(directory, 'before-source-' + doc.revision + '.json'), doc);
        await runtime.commit(doc, resetSource(doc, binding, sources[0], { id, mimeType: sources[0].metadata.mimeType }, { identity: 'resource:' + id }));
        return true;
      }
      return false;
    },
    basis: async (doc, node, stage) => hash([stage, node?.id, nodeConfiguration(node),
      inputsOf(doc, node).map(n => [n.id, n.metadata?.content, n.metadata?.storageKey, n.metadata?.taskId]),
      inputsOf(doc, workflowBinding(doc).controller).filter(n => n.type === 'video').map(n => n.metadata?.storageKey),
      stage === 'recognition' ? null : workflowBinding(doc).controller.metadata.redrawWorkflow.executionId,
      ['characters', 'voices'].map(kind => referenceNodes(doc, kind).map(ref => [ref.nodeId, ref.role, ref.node.metadata?.storageKey, ref.node.metadata?.content])),
      storySettings(doc, stage)]),
    delivered: async (doc, stage) => {
      if (stage === 'delivery') {
        const controller = workflowBinding(doc).controller, receipt = controller.metadata.pluginData?.redrawDelivery;
        return Boolean(receipt?.status === 'succeeded' && receipt.executionId === controller.metadata.redrawWorkflow.executionId && receipt.savedPath);
      }
      if (stageState(doc, stage).status !== 'succeeded') return false;
      if (storyStages.includes(stage)) {
        try { validateTextOutput(doc, stage); }
        catch (error) { if (['text-incomplete','text-no-artifact'].includes(error.flowCode)) return false; throw error; }
      }
      return true;
    },
    validateStep: (doc, stage) => {
      const missing = missingStepInputs(doc, stage);
      if (missing.length) throw flowFault('step-input', '请先完成：' + missing.map(key => labels[key]).join('、'));
      if (['characterPlan','characterImages'].includes(stage)) validateReferenceConfiguration(doc, 'characters');
      if (stage === 'video') validateReferenceConfiguration(doc, 'voices');
    },
    execute: async (stage, intent) => {
      checkStopped();
      const doc = await runtime.read(), binding = workflowBinding(doc);
      if (stage === 'extraction') return extractSource(runtime, doc, binding, intent);
      if (stage === 'recognition') return organizeSource(runtime, doc, binding, intent);
      if (stage.endsWith('Plan') || stage.endsWith('Images')) return assetExecutor(runtime, stage, doc, binding, intent);
      if (stage === 'keyframes') return executeKeyframes(runtime, intent);
      if (stage === 'video') return executeVideos(runtime, intent?.stopped, intent);
      if (stage === 'delivery') {
        const executionId = binding.controller.metadata.redrawWorkflow.executionId;
        const existing = binding.controller.metadata.pluginData?.redrawDelivery;
        if (existing?.executionId === executionId && existing.status === 'succeeded' && existing.savedPath) return existing;
        await runtime.patch(doc, [settingsPatch(binding.controller, {})].map(n => ({ ...n, metadata: { ...n.metadata, pluginData: { ...n.metadata.pluginData,
          redrawDelivery: { ...(existing?.executionId === executionId ? existing : {}), executionId, status: 'waiting', error: '', sourceName: binding.controller.metadata.pluginData?.redrawRun?.sourceName,
            nodeIds: binding.controller.metadata.pluginData?.redrawRun?.steps?.video?.result?.nodeIds
              || doc.nodes.filter(n => n.metadata?.redrawOutput?.executionId === executionId && n.metadata.redrawOutput.controllerNodeId === binding.controller.id && n.metadata.redrawOutput.stage === 'video').map(n => n.id) } } } })));
        for (;;) {
          const current = workflowBinding(await runtime.read()).controller.metadata.pluginData?.redrawDelivery;
          if (current?.executionId !== executionId) throw new Error('剪辑等待期间原片发生变化');
          if (current.status === 'failed') throw new Error(current.error);
          if (current.status === 'succeeded' && current.savedPath) return current;
          await runtime.delay(2000);
        }
      }
      if (stage === 'script') return buildScriptStage(runtime);
      if (storyStages.includes(stage)) return executeStoryStage(runtime, step, state, directory, stage, intent);
      if (extractionInstructions[stage]) await applyInstruction(runtime, stage, extractionInstructions[stage]);
      return executeTextStage(runtime, step, state, directory, stage, intent);
    },
    bind: async doc => {
      const binding = workflowBinding(doc), files = await state.locations(task);
      const current = { binding: await state.readJSON(files.bindingFile) };
      const allowed = ['recognition','rewrite','script','characters','scenes','props','keyframePrompts','director'];
      const stages = Object.fromEntries(allowed.filter(s => binding.stages[s]).map(s => [s, { nodeId: binding.stages[s].id }]));
      if (JSON.stringify(current.binding?.stages) !== JSON.stringify(stages)) await step.execute({ ...task, op: 'bind', expectedRevision: current.binding?.revision || 0, stages }, client);
    },
    generate: async (id, kind) => runtime.collectGeneration(await runtime.submitGeneration(id, kind)),
  };
  Object.assign(runtime, generationExecutor(runtime, state, directory));
  return runtime;
}

// Settings and the program's own request decide what a recognition or story step must produce: a change to
// either re-runs the step, which an unchanged node and unchanged inputs would otherwise skip.
function storySettings(doc, stage) {
  const binding = workflowBinding(doc);
  if (stage === 'extraction') return [extractionRevision, binding.stages.extraction?.metadata?.model,
    binding.controller.metadata?.pluginData?.extractionSettings || null];
  if (stage === 'recognition') return organizationRevision;
  if (stage === 'script') return [binding.settings.segmentLength || null, binding.stages.video?.metadata?.model || null, scriptRevision];
  if (!storyStages.includes(stage)) return null;
  let rules;
  try { rules = storyPlan(doc, binding, stage).instruction; } catch (error) { rules = error.message; }
  if (stage === 'rewrite') return [rewriteMode(binding.controller), rules];
  return [binding.settings.trialSegments || [], rules];
}

export function resetSource(doc, binding, source, resource, file) {
  const old = binding.controller.metadata.redrawWorkflow.executionId;
  const owned = new Set(doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === binding.controller.id
    || n.metadata?.redrawAssetItem?.controllerNodeId === binding.controller.id
    || n.metadata?.redrawCrop?.controllerNodeId === binding.controller.id
    || (old && n.metadata?.executionId === old) || (old && n.metadata?.shotAnalysisExecutionId === old)).map(n => n.id));
  const fixed = new Set([...Object.values(binding.stages).map(n => n.id),
    ...doc.nodes.filter(n => n.metadata?.redrawPersistent === true).map(n => n.id),
    ...(binding.settings.characters || []).map(r => r.nodeId), ...(binding.settings.voices || []).map(r => r.nodeId),
    ...['characters', 'voices'].flatMap(kind => referenceNodes(doc, kind, binding).map(ref => ref.nodeId)),
    ...(binding.controller.metadata.redrawWorkflow.preservedNodeIds || [])]);
  const preserveContent = new Set(binding.controller.metadata.redrawWorkflow.steps.filter(s => s.preserveContent).map(s => s.nodeId));
  const remove = new Set([...owned].filter(id => !fixed.has(id)));
  for (let changed = true; changed;) {
    changed = false;
    for (const node of doc.nodes) if (!fixed.has(node.id) && !remove.has(node.id) && remove.has(node.parentId)) { remove.add(node.id); changed = true; }
  }
  const next = structuredClone(doc);
  next.nodes = next.nodes.filter(n => !remove.has(n.id));
  next.connections = next.connections.filter(e => !remove.has(e.fromNodeId) && !remove.has(e.toNodeId));
  for (const node of next.nodes) {
    if (node.id === source.id) {
      node.title = file.name || node.title;
      for (const key of ['assetId','previewContent','videoPreview','durationMs','bytes','width','height','naturalWidth','naturalHeight','hasAudio','taskId','taskOutcome','taskStatus']) delete node.metadata[key];
      node.metadata = { ...node.metadata, content: '/api/resources/' + resource.id + '/file', storageKey: 'resource:' + resource.id,
        status: 'success', mimeType: resource.mimeType || 'video/mp4', bytes: resource.size,
        ...(resource.durationMs > 0 ? { durationMs: resource.durationMs } : {}),
        ...(resource.width > 0 && resource.height > 0 ? { naturalWidth: resource.width, naturalHeight: resource.height } : {}),
        pluginData: { ...node.metadata?.pluginData, redrawSourceIdentity: file.identity } };
    }
    if (node.id !== source.id && Object.values(binding.stages).some(n => n.id === node.id)) {
      const m = node.metadata;
      for (const key of ['taskId','taskOutcome','taskStatus','taskClientOperationId','generationSubmissionState','previewContent','storageKey','shotAnalysisInput','shotAnalysisState','extractionInput','organizationCheck','redrawAssetHandoff','redrawMatchingAssets','redrawSourceTaskId','redrawRunId','generationPreflightError','redrawOutput']) delete m[key];
      if (!preserveContent.has(node.id)) delete m.content;
      m.status = 'idle';
      m.referenceNodeIds = (m.referenceNodeIds || []).filter(id => !remove.has(id));
      if (m.storyboardAssetMatchSetup) m.storyboardAssetMatchSetup = { ...m.storyboardAssetMatchSetup, assets: [] };
      if (node.id === binding.controller.id) { delete m.redrawWorkflow.executionId; m.redrawWorkflow.sourceResourceId = resource.id; delete m.pluginData?.redrawDelivery; }
    }
  }
  return next;
}
