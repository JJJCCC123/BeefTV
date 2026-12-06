import { readFile, mkdir, realpath } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadTemplate } from './template.mjs';
import { inputsOf, workflowBinding, settingsPatch, labels, nodeConfiguration, stageState, missingStepInputs } from './model.mjs';
import { replaceRun } from './runner-core.mjs';
import { assetExecutor, refreshAssetHandoff } from './runtime-assets.mjs';
import { recognizeSource, recognitionNode } from './runtime-recognition.mjs';
import { hash, importFile, retryingClient, serialExecutor } from './shared.mjs';
import { generationExecutor } from './runtime-generation.mjs';
import { executeVideos, completeMatching } from './runtime-videos.mjs';
import { h3Connection } from './runtime-h3.mjs';
import { configureVideo, videoModels, videoModelDefaults } from './video-settings.mjs';
import { releaseVideoMemory } from './runtime-local.mjs';
import { readVideoParameters } from './video-parameters.mjs';
import { executeTextStage } from './runtime-text.mjs';
import { attachReferences, referenceNodes, validateReferences, syncVoiceReferences, validateReferenceConfiguration } from './references.mjs';
import { sourceFiles, archiveSource, archiveDirectory } from './source-directory.mjs';
import { videoLimit } from './source-batch.mjs';
import { uploadSource } from './source-upload.mjs';
import { enableAction } from './action.mjs';
import { flowFault } from './faults.mjs';
import { validateTextOutput } from './text-validation.mjs';
import { revisionCheckedClient, updateCurrentDocument } from './canvas-write.mjs';
import { configureStoryRewrite } from './story-routing.mjs';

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
  const exclusive = serialExecutor();
  const step = await importFile(join(base, 'scripts/canvas-step.mjs'));
  let assetSync;
  const checkStopped = () => { if (signal?.aborted) throw flowFault('flow-stopped', '已停止执行，已受理任务和结果保留。'); };
  const runtime = {
    boot, task, client, config, exclusive, signal, checkStopped,
    videoParameters: (doc, template, catalog) => readVideoParameters(runtime, doc, template, catalog),
    fitVideoReferences: async (ids, limit, assets) => {
      const { fitPropReferences } = await importFile(join(base, 'scripts/canvas-videos.mjs'));
      return fitPropReferences(ids, limit, assets);
    },
    delay: async ms => {
      checkStopped();
      try { await delay(ms, undefined, { signal }); }
      catch (error) { checkStopped(); throw error; }
    },
    close: async () => { if (!injected) await connection.close(); },
    refreshAssets: async executionId => refreshAssetHandoff(runtime,
      (await (assetSync ||= importFile(join(base, 'scripts/canvas-assets.mjs')))).refreshMatchingAssets, executionId),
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
        const next = configureStoryRewrite(doc, binding, value?.enabled);
        await runtime.commit(doc, next);
        return { enabled: value.enabled, nodeId: binding.stages.rewrite.id };
      }
      if (kind === 'attach-references') {
        const next = attachReferences(doc, value?.kind, value?.nodeIds);
        await runtime.commit(doc, next);
        return { nodeIds: value.nodeIds };
      }
      if (kind === 'action') {
        const prompt = await readFile(new URL('./assets/action-prompt.txt', import.meta.url), 'utf8');
        const next = enableAction(doc, prompt);
        await runtime.commit(doc, next);
        return { nodeId: workflowBinding(next).stages.action.id };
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
      if (sources.length !== 1) throw flowFault('source-binding', '请为MiMo连接唯一原视频节点。');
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
      if (sources.length !== 1) throw new Error('请为MiMo连接唯一原视频节点');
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
      ['characters', 'voices'].map(kind => referenceNodes(doc, kind).map(ref => [ref.nodeId, ref.role, ref.node.metadata?.storageKey, ref.node.metadata?.content]))]),
    delivered: async (doc, stage) => {
      if (stage === 'delivery') {
        const controller = workflowBinding(doc).controller, receipt = controller.metadata.pluginData?.redrawDelivery;
        return Boolean(receipt?.status === 'succeeded' && receipt.executionId === controller.metadata.redrawWorkflow.executionId && receipt.savedPath);
      }
      if (stageState(doc, stage).status !== 'succeeded') return false;
      if (['script','storyboard','action'].includes(stage)) {
        try { validateTextOutput(doc, stage); }
        catch (error) { if (['text-incomplete','text-no-artifact'].includes(error.flowCode)) return false; throw error; }
      }
      return true;
    },
    validateStep: (doc, stage) => {
      const missing = missingStepInputs(doc, stage);
      if (missing.length) throw flowFault('step-input', '请先完成：' + missing.map(key => labels[key]).join('、'));
      if (stage === 'storyboard') validateTextOutput(doc, 'script');
      if (['characterPlan','characterImages'].includes(stage)) validateReferenceConfiguration(doc, 'characters');
      if (stage === 'video') validateReferenceConfiguration(doc, 'voices');
    },
    execute: async (stage, intent) => {
      checkStopped();
      const doc = await runtime.read(), binding = workflowBinding(doc);
      if (stage === 'recognition') return recognizeSource(runtime, doc, binding, intent);
      if (stage.endsWith('Plan') || stage.endsWith('Images')) return assetExecutor(runtime, stage, doc, binding, intent);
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
      const delivered = await executeTextStage(runtime, step, state, directory, stage, intent);
      return stage === 'matching' ? completeMatching(runtime, delivered) : delivered;
    },
    bind: async doc => {
      const binding = workflowBinding(doc), files = await state.locations(task);
      const current = { binding: await state.readJSON(files.bindingFile) };
      const allowed = ['recognition','restoration','rewrite','script','action','characters','scenes','props','storyboard','matching'];
      const stages = Object.fromEntries(allowed.filter(s => binding.stages[s]).map(s => [s, { nodeId: binding.stages[s].id }]));
      if (JSON.stringify(current.binding?.stages) !== JSON.stringify(stages)) await step.execute({ ...task, op: 'bind', expectedRevision: current.binding?.revision || 0, stages }, client);
    },
    generate: async (id, kind) => runtime.collectGeneration(await runtime.submitGeneration(id, kind)),
    addVoiceReferences: id => exclusive(async () => {
      checkStopped();
      return syncVoiceReferences({ ...runtime, commit: runtime.commitUnlocked }, id);
    }),
  };
  Object.assign(runtime, generationExecutor(runtime, state, directory));
  return runtime;
}

export function resetSource(doc, binding, source, resource, file) {
  const old = binding.controller.metadata.redrawWorkflow.executionId;
  const owned = new Set(doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === binding.controller.id
    || n.metadata?.redrawAssetItem?.controllerNodeId === binding.controller.id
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
      for (const key of ['taskId','taskOutcome','taskStatus','taskClientOperationId','generationSubmissionState','previewContent','storageKey','shotAnalysisInput','shotAnalysisState','redrawAssetHandoff','redrawMatchingAssets','redrawSourceTaskId','redrawRunId','generationPreflightError','laoliStageReceipt','redrawOutput']) delete m[key];
      if (!preserveContent.has(node.id)) delete m.content;
      m.status = 'idle';
      m.referenceNodeIds = (m.referenceNodeIds || []).filter(id => !remove.has(id));
      if (m.storyboardAssetMatchSetup) m.storyboardAssetMatchSetup = { ...m.storyboardAssetMatchSetup, assets: [] };
      if (node.id === binding.controller.id) { delete m.redrawWorkflow.executionId; m.redrawWorkflow.sourceResourceId = resource.id; delete m.pluginData?.redrawDelivery; delete m.pluginData?.laoliApprovals; }
    }
  }
  return next;
}
