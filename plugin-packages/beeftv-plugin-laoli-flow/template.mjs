import { laoliProfile, laoliWorkflowVersion } from './profile.mjs';
import { stagePrompt, topicOutputContract, scriptRevisionContract, feedOutputContract, qcOutputContract } from './prompts.mjs';
import { upgradeMethodDetail, upgradeFeedContract, upgradeRecognitionPrompt, upgradeQcContract, upgradeTruncatedMethodPrompt } from './prompt-upgrade.mjs';
import { laoliPosition, upgradeLaoliPosition } from './layout.mjs';
import { arrangeInactiveSteps } from './inactive-steps.mjs';
import { automaticKeys } from './benchmark-config.mjs';
import { benchmarkContractVersion, benchmarkStageContract, upgradeBenchmarkPrompt, benchmarkRecognitionRule } from './benchmark-prompts.mjs';
import { syncLaoliAssetLinks } from './asset-links.mjs';

// Loading adds missing nodes, never replaces authored node instructions/results.
export function applyLaoliTemplate(canvas, mode, { models = {}, prompts = {} } = {}) {
  const next = structuredClone(canvas);
  const previous = next.nodes.find(n => n.metadata?.redrawWorkflow);
  if (previous?.metadata.redrawWorkflow.profile === 'laoli' && previous.metadata.redrawWorkflow.mode !== mode) throw new Error('不能在同一张画布覆盖另一模式');
  const current = previous?.metadata.redrawWorkflow.profile === 'laoli' ? previous : null;
  const settings = current?.metadata.pluginData?.redrawMode || {};
  const oldSteps = previous ? new Map((previous.metadata.redrawWorkflow.steps || []).map(s => [s.stage, next.nodes.find(n => n.id === s.nodeId)])) : new Map();
  const profile = laoliProfile(mode, settings, oldSteps.get('source')?.metadata?.content || '');
  const keys = profile.stages.map(item => item.key), previousKeys = current?.metadata.redrawWorkflow.steps?.map(item => item.stage) || [];
  const topology = JSON.stringify(profile.stages.map(s => [s.key, s.inputs]));
  const topologyChanged = Boolean(current && current.metadata.redrawWorkflow.topology !== topology);
  const previousInputs = new Map(JSON.parse(current?.metadata.redrawWorkflow.topology || '[]'));
  if (previous && !current) {
    // Wrong historical redraw layouts stay readable, with their prompts/media.
    // Their controller is retired so it cannot compete with this new workflow.
    previous.metadata.laoliPreviousWorkflow = previous.metadata.redrawWorkflow;
    delete previous.metadata.redrawWorkflow;
  }
  const controllerId = current?.id || `laoli-${mode}-setup`;
  const nodes = new Map();
  for (const item of profile.stages) {
    const existing = current && oldSteps.get(item.key);
    const id = item.key === 'setup' ? controllerId : existing?.id || `laoli-${mode}-${item.key}`;
    let node = next.nodes.find(n => n.id === id);
    if (node && !current) throw new Error('模式节点编号已占用，请核对已有内容');
    if (!node) {
      const type = item.kind === 'images' ? 'image' : ['video', 'source-video'].includes(item.kind) ? 'video' : 'text';
      const inherited = oldSteps.get(item.key === 'assetImages' ? 'characterImages' : item.key);
      const prompt = prompts[item.key] || stagePrompt(item.key, mode);
      node = { id, type, title: item.label, width: 360, height: type === 'text' ? 240 : 220,
        position: laoliPosition(mode, item.key, keys),
        metadata: { content: '', status: 'idle', redrawPersistent: true,
          ...(['text', 'recognition'].includes(item.kind) ? { generationMode: 'text', composerContent: prompt, prompt } : {}),
          ...(['text', 'recognition', 'images', 'video'].includes(item.kind) ? { model: inherited?.metadata?.model || (item.kind === 'recognition' ? models.recognition : models[type]) || '' } : {}),
          ...(mode === 'benchmark' && benchmarkStageContract(item.key) ? { laoliBenchmarkContract: benchmarkContractVersion } : {}),
          ...(item.kind === 'video' ? { generationExecutor: { pluginId: 'local-redraw-flow', id: 'h3-video' } } : {}),
          laoliStage: item.key } };
      next.nodes.push(node);
    } else if (current && (topologyChanged || current.metadata.redrawWorkflow.version < laoliWorkflowVersion)) {
      upgradeLaoliPosition(node, mode, item.key, keys, previousKeys, current.metadata.redrawWorkflow.version);
    }
    if (item.kind === 'recognition' && !node.metadata.model && models.recognition) node.metadata.model = models.recognition;
    if (mode === 'benchmark' && item.kind === 'recognition' && !node.metadata.laoliRecognitionStyle) {
      for (const field of ['prompt', 'composerContent']) node.metadata[field] = (node.metadata[field] || '') + '\n\n' + benchmarkRecognitionRule;
      node.metadata.laoliRecognitionStyle = 1;
    }
    if (item.kind === 'recognition' && prompts.recognition) {
      for (const field of ['prompt', 'composerContent']) node.metadata[field] = upgradeRecognitionPrompt(
        node.metadata[field] || '', prompts.recognition, stagePrompt('recognition', mode));
    }
    if (mode === 'benchmark' && benchmarkStageContract(item.key) && node.metadata.laoliBenchmarkContract !== benchmarkContractVersion) {
      for (const field of ['prompt', 'composerContent']) node.metadata[field] = upgradeBenchmarkPrompt(node.metadata[field] || '', item.key);
      node.metadata.laoliBenchmarkContract = benchmarkContractVersion;
    }
    const detail = prompts[item.key]?.match(/【本节点原方法细则】[\s\S]*?【本节点原方法细则结束】/)?.[0];
    if (detail) {
      for (const field of ['prompt', 'composerContent']) {
        const prompt = upgradeTruncatedMethodPrompt(node.metadata[field] || '', prompts[item.key]);
        node.metadata[field] = upgradeMethodDetail(prompt, detail);
      }
      node.metadata.laoliMethodReferences = 2;
    }
    if (item.key === 'feed') for (const field of ['prompt', 'composerContent']) {
      node.metadata[field] = upgradeFeedContract(node.metadata[field] || '', feedOutputContract);
    }
    if (item.key === 'qc') for (const field of ['prompt', 'composerContent']) {
      node.metadata[field] = upgradeQcContract(node.metadata[field] || '', qcOutputContract);
    }
    if (item.key === 'script') for (const field of ['prompt', 'composerContent']) {
      const prompt = node.metadata[field] || '';
      if (!prompt.includes(scriptRevisionContract) && (prompt.includes('【BeefTV节点适配，以下合同优先】') || prompt.includes('【剧本返修交接规则】'))) {
        node.metadata[field] = prompt.replace(/【剧本返修交接规则】[\s\S]*?【剧本返修交接规则结束】/g, '').trimEnd() + '\n\n' + scriptRevisionContract;
      }
    }
    if (mode === 'benchmark' && item.key === 'source' && ['参考资料', '对标要求'].includes(node.title)) node.title = item.label;
    if (mode === 'hotspot' && item.key === 'source' && node.title === '参考资料') node.title = item.label;
    if (mode === 'adaptation' && item.key === 'script' && ['正式剧本', '外来剧本润色'].includes(node.title)) node.title = item.label;
    if (item.key === 'topics' && node.metadata.laoliTopicContract !== 1) {
      for (const field of ['prompt', 'composerContent']) {
        const prompt = node.metadata[field] || prompts.topics || stagePrompt('topics', mode);
        node.metadata[field] = prompt.includes(topicOutputContract) ? prompt : prompt + '\n\n' + topicOutputContract;
      }
      node.metadata.laoliTopicContract = 1;
    }
    if (!['manual', 'source-video'].includes(item.kind) && !(item.kind === 'images' && node.metadata.laoliAsset)
      && (!node.metadata.generationExecutor || node.metadata.generationExecutor.pluginId === 'local-redraw-flow')) {
      node.metadata.generationExecutor = { pluginId: 'local-laoli-flow', id: 'stage' };
    }
    nodes.set(item.key, node);
  }
  const controller = nodes.get('setup');
  controller.metadata.redrawWorkflow = { ...current?.metadata.redrawWorkflow,
    profile: 'laoli', mode, version: laoliWorkflowVersion, controllerStage: 'setup', topology,
    steps: profile.stages.map(s => ({ stage: s.key, nodeId: nodes.get(s.key).id, preserveContent: s.kind === 'manual' })) };
  controller.metadata.pluginData ||= {};
  controller.metadata.pluginData.redrawMode ||= {};
  if (mode === 'benchmark' && !controller.metadata.pluginData.redrawMode.autoFields) {
    controller.metadata.pluginData.redrawMode.autoFields = automaticKeys(settings);
  }
  // Only add required default edges for newly created workflows/nodes. A later
  // deliberate disconnection is reported by validation, never silently repaired.
  const requiredEdges = new Set(profile.stages.flatMap(item => item.inputs.filter(key => nodes.has(key)).map(key => `${nodes.get(key).id}\u0000${nodes.get(item.key).id}`)));
  if (topologyChanged) next.connections = next.connections.filter(e => !e.id?.startsWith('laoli-link-') || requiredEdges.has(`${e.fromNodeId}\u0000${e.toNodeId}`));
  for (const item of profile.stages) for (const input of item.inputs) {
    const from = nodes.get(input), to = nodes.get(item.key);
    if (!from || !to) continue;
    const existed = current && oldSteps.has(item.key) && oldSteps.has(input)
      && (!topologyChanged || previousInputs.get(item.key)?.includes(input));
    if (!existed && !next.connections.some(e => e.fromNodeId === from.id && e.toNodeId === to.id)) {
      next.connections.push({ id: `laoli-link-${from.id}-${to.id}`, fromNodeId: from.id, toNodeId: to.id });
    }
  }
  if (mode === 'benchmark') {
    const id = `laoli-${mode}-recognition-results`;
    const hasFolder = next.nodes.some(n => n.id === id);
    if (!hasFolder) next.nodes.push({ id, type: 'frame', title: '原片切分与识别片段',
      position: { x: 460, y: -1120 }, width: 1000, height: 640,
      metadata: { redrawPersistent: true, laoliRecognitionFolder: { controllerNodeId: controller.id } } });
    const folder = next.nodes.find(n => n.id === id);
    if (folder.metadata?.laoliRecognitionFolder?.controllerNodeId === controller.id && !folder.metadata.folder) {
      // Use the same collapsible media folder as the existing shot-analysis
      // publisher. A bare frame leaves every clip spread across the canvas.
      folder.metadata.folder = { style: 'glass', theme: 'aurora' };
      folder.metadata.frame = { collapsed: true, expandedWidth: 1352, expandedHeight: 640, ...folder.metadata.frame };
      if (folder.metadata.frame.collapsed) { folder.width = 400; folder.height = 280; }
    }
    const fromNodeId = nodes.get('recognition').id;
    if ((!hasFolder || topologyChanged) && !next.connections.some(e => e.fromNodeId === fromNodeId && e.toNodeId === id)) next.connections.push({
      id: `laoli-link-${fromNodeId}-${id}`, fromNodeId, toNodeId: id,
    });
  }
  arrangeInactiveSteps(next, controller, profile, [...oldSteps.values()].filter(Boolean).map(node => node.id));
  syncLaoliAssetLinks(next);
  return next;
}
