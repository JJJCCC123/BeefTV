import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { labels, workflowBinding, settingsPatch } from './model.mjs';
import { configureStoryRewrite, storyConsumers } from './story-routing.mjs';
import { applyScriptInstruction, applyStoryboardInstruction } from './text-task.mjs';

// Only node identities are mapped. Existing node content, configuration and outputs win.
export async function loadTemplate(canvas, skillDirectory) {
  const blueprint = JSON.parse(await readFile(join(skillDirectory, 'assets/blueprint.json'), 'utf8'));
  return applyTemplate(canvas, blueprint);
}

export function applyTemplate(canvas, blueprint) {
  const existing = workflowBinding(canvas), control = blueprint.nodes.find(n => n.metadata?.redrawWorkflow);
  if (!control) throw new Error('初始画布技能缺少流程模板');
  const allowed = new Set(Object.keys(labels));
  const nodesById = new Map(canvas.nodes.map(n => [n.id, n]));
  const wanted = control.metadata.redrawWorkflow.steps.filter(s => allowed.has(s.stage));
  const selected = new Set([control.id, ...wanted.filter(s => s.stage !== 'delivery').map(s => s.nodeId),
    ...(control.metadata.redrawWorkflow.preservedNodeIds || []).filter(id => blueprint.nodes.some(n => n.id === id))]);
  const source = blueprint.nodes.find(n => n.type === 'video' && blueprint.connections.some(e => e.fromNodeId === n.id && e.toNodeId === control.id));
  if (!source) throw new Error('初始画布缺少原视频节点');
  selected.add(source.id);
  // The old delivery Markdown depended on removed review placeholders. The editor is the shared sink.
  const delivery = wanted.find(s => s.stage === 'delivery');
  if (delivery) selected.delete(delivery.nodeId);
  const mapping = new Map();
  if (existing) {
    mapping.set(control.id, existing.controller.id);
    for (const step of wanted) if (existing.stages[step.stage]) mapping.set(step.nodeId, existing.stages[step.stage].id);
    const videos = canvas.nodes.filter(n => n.type === 'video' && canvas.connections.some(e => e.fromNodeId === n.id && e.toNodeId === existing.controller.id));
    if (videos.length > 1) throw new Error('识别节点连接了多个原片，请明确保留一个');
    if (videos[0]) mapping.set(source.id, videos[0].id);
    const oldFrames = (existing.controller.metadata.redrawWorkflow.preservedNodeIds || [])
      .map(id => nodesById.get(id)).filter(n => n?.type === 'frame');
    for (const id of selected) {
      const spec = blueprint.nodes.find(n => n.id === id);
      if (spec?.type !== 'frame') continue;
      const settings = Boolean(spec.metadata?.pluginData?.redrawTemplateSettings);
      const candidates = oldFrames.filter(n => Boolean(n.metadata?.pluginData?.redrawTemplateSettings) === settings);
      if (candidates.length === 1) mapping.set(id, candidates[0].id);
    }
  }
  for (const id of selected) if (!mapping.has(id)) {
    let target = id;
    if (nodesById.has(target)) target += '-' + crypto.randomUUID().slice(0, 8);
    mapping.set(id, target);
  }
  const remap = value => {
    if (typeof value === 'string') {
      if (mapping.has(value)) return mapping.get(value);
      return value.replace(/@\[node:([^\]]+)\]/g, (full, id) => mapping.has(id) ? `@[node:${mapping.get(id)}]` : full);
    }
    if (Array.isArray(value)) return value.map(remap);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remap(item)]));
    return value;
  };
  const result = structuredClone(canvas);
  const obsolete = new Set((existing?.controller.metadata.redrawWorkflow.steps || [])
    .filter(s => ['review','mediaReview','delivery'].includes(s.stage))
    .map(s => nodesById.get(s.nodeId)).filter(n => n?.type === 'markdown' && !n.metadata?.taskId
      && /规则/.test(n.title || '') && n.metadata?.content === n.metadata?.composerContent).map(n => n.id));
  result.nodes = result.nodes.filter(n => !obsolete.has(n.id));
  result.connections = result.connections.filter(e => !obsolete.has(e.fromNodeId) && !obsolete.has(e.toNodeId));
  for (const node of blueprint.nodes) if (selected.has(node.id) && !nodesById.has(mapping.get(node.id))) result.nodes.push(remap(node));
  const controller = result.nodes.find(n => n.id === mapping.get(control.id));
  const previous = controller.metadata.redrawWorkflow || {};
  const steps = (previous.steps || []).filter(s => allowed.has(s.stage) && s.stage !== 'delivery' && result.nodes.some(n => n.id === s.nodeId));
  for (const entry of wanted.filter(s => s.stage !== 'delivery')) if (!steps.some(s => s.stage === entry.stage && result.nodes.some(n => n.id === s.nodeId))) {
    const index = steps.findIndex(s => s.stage === entry.stage);
    if (index >= 0) steps.splice(index, 1);
    steps.push(remap(entry));
  }
  controller.metadata.redrawWorkflow = { ...previous, version: 1, flowRevision: 4, steps,
    preservedNodeIds: [...new Set([...(previous.preservedNodeIds || []), ...[...selected].filter(id => id === source.id || blueprint.nodes.find(n => n.id === id)?.type === 'frame').map(id => mapping.get(id))])]
      .filter(id => result.nodes.some(n => n.id === id)) };
  const settingsFolders = new Set(result.nodes.filter(n => n.type === 'frame'
    && n.metadata?.pluginData?.redrawTemplateSettings
    && controller.metadata.redrawWorkflow.preservedNodeIds.includes(n.id)).map(n => n.id));
  for (const spec of blueprint.nodes) {
    const node = result.nodes.find(n => n.id === mapping.get(spec.id));
    if (!node) continue;
    if (settingsFolders.has(node.parentId)) {
      delete node.parentId;
      node.position = structuredClone(spec.position);
      if (node.metadata?.redrawTemplate && spec.metadata?.redrawTemplate) {
        node.metadata.redrawTemplate.baseTitle = spec.metadata.redrawTemplate.baseTitle || spec.title;
      }
      if (node.metadata?.redrawTemplate && !node.metadata?.taskId && !node.metadata?.storageKey) node.title = spec.title;
    }
    if (spec.parentId && !node.parentId) node.parentId = mapping.get(spec.parentId);
    if (node.metadata?.redrawTemplate && /流程模板/.test(node.title || '')) node.title = spec.title;
  }
  for (const node of result.nodes) if (settingsFolders.has(node.parentId)) delete node.parentId;
  result.nodes = result.nodes.filter(n => !settingsFolders.has(n.id));
  result.connections = result.connections.filter(e => !settingsFolders.has(e.fromNodeId) && !settingsFolders.has(e.toNodeId));
  controller.metadata.redrawWorkflow.preservedNodeIds = controller.metadata.redrawWorkflow.preservedNodeIds.filter(id => !settingsFolders.has(id));
  const newIds = new Set(result.nodes.filter(n => !nodesById.has(n.id)).map(n => n.id));
  const binding = workflowBinding(result);
  for (const [stage, apply] of [['script', applyScriptInstruction], ['storyboard', applyStoryboardInstruction]]) {
    const spec = blueprint.nodes.find(n => n.id === wanted.find(s => s.stage === stage)?.nodeId);
    if (spec?.metadata?.generationInstruction) apply(binding.stages[stage], spec.metadata.composerContent ?? spec.metadata.prompt);
  }
  const addingRewrite = binding.stages.rewrite && newIds.has(binding.stages.rewrite.id);
  const targets = addingRewrite ? storyConsumers.filter(stage => {
    const old = existing?.stages[stage];
    return !old || inputsFromExisting(old, existing.stages.restoration?.id);
  }) : storyConsumers.filter(stage => newIds.has(binding.stages[stage]?.id));
  if (addingRewrite && existing?.stages.restoration) {
    const node = binding.stages.rewrite, source = existing.stages.restoration;
    node.position = { x: source.position.x, y: source.position.y - (node.height || 640) - 160 };
  }
  const edges = [...blueprint.connections];
  const video = wanted.find(s => s.stage === 'video'), matching = wanted.find(s => s.stage === 'matching');
  if (video && matching) edges.push({ fromNodeId: matching.nodeId, toNodeId: video.nodeId });
  for (const edge of edges) if (selected.has(edge.fromNodeId) && selected.has(edge.toNodeId)) {
    const next = remap(edge);
    if (addingRewrite && next.fromNodeId === binding.stages.rewrite.id
      && storyConsumers.some(stage => binding.stages[stage]?.id === next.toNodeId && !targets.includes(stage))) continue;
    // Loading a mode must not restore an edge the user deliberately disconnected.
    if ((newIds.has(next.fromNodeId) || newIds.has(next.toNodeId)) && !result.connections.some(e => e.fromNodeId === next.fromNodeId && e.toNodeId === next.toNodeId)) result.connections.push({ ...next, id: 'redraw-mode-edge-' + crypto.randomUUID() });
  }
  const index = result.nodes.indexOf(controller);
  result.nodes[index] = settingsPatch(controller, { enabled: true });
  if (binding.stages.rewrite) {
    // Upgrade the standard story input once; repeated loading preserves deliberate disconnections.
    if (targets.length || newIds.has(binding.stages.rewrite.id)) {
      return configureStoryRewrite(result, workflowBinding(result), binding.settings.rewriteEnabled !== false, targets);
    }
  }
  return result;

  function inputsFromExisting(node, id) {
    return id && (canvas.connections.some(edge => edge.fromNodeId === id && edge.toNodeId === node.id)
      || node.metadata?.referenceNodeIds?.includes(id)
      || (node.metadata?.composerContent || node.metadata?.prompt || '').includes(`@[node:${id}]`));
  }
}
