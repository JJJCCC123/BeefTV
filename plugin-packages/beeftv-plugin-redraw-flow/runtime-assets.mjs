import { assetBranches, workflowBinding, nodeConfiguration, inputsOf } from './model.mjs';
import { hash } from './shared.mjs';
import * as defaultAssetRules from './asset-prompts.mjs';
import { referenceNodes, referencesForRole } from './references.mjs';
import { syncAssetOutputLinks } from './asset-output-links.mjs';
import { retryOperation } from './retry.mjs';
import { generateImage } from './runtime-generation.mjs';
import { assetOutputPosition, repairAssetOutputLayout } from './asset-layout.mjs';
import { parseSegments, splitNames } from './segment-script.mjs';

export async function assetExecutor(runtime, stage, doc, binding, intent = {}) {
  const branch = assetBranches.find(b => b.stages.includes(stage));
  const assetRules = runtime.assetRules || defaultAssetRules;
  const executionId = binding.controller.metadata.redrawWorkflow.executionId;
  const handoff = await runtime.exclusive(async () => {
    runtime.checkStopped?.();
    const current = await runtime.read(), latest = workflowBinding(current);
    if (latest?.controller.id !== binding.controller.id || latest.controller.metadata.redrawWorkflow.executionId !== executionId) {
      throw new Error('原片已变化，停止旧资产方案，保留原任务');
    }
    return prepareAssetNodes(runtime, branch, current, latest, assetRules);
  });
  if (stage === branch.stages[1]) return { count: handoff.count, nodeIds: handoff.nodeIds };
  // New images join the run's steady stream (shared by every category and the keyframes); the backend queue keeps
  // the channel cap. Waiting for one model never blocks another branch.
  const retryItem = intent.retryItem || ((_, operation) => retryOperation(operation, { delay: ms => runtime.delay(ms) }));
  const results = await Promise.allSettled(handoff.nodeIds.map(id => {
    const confirmedTaskId = intent.request?.stage === stage
      ? intent.request.value?.retryTasks?.find(item => item.nodeId === id)?.taskId : undefined;
    return generateImage(runtime, retryItem, id, confirmedTaskId, () => syncImageTemplate(runtime, id, branch.stages[2]));
  }));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  return { count: handoff.count, nodeIds: handoff.nodeIds };
}

// A person the extraction describes but no segment shows (a hand, a name on a grave) gets no image.
function appears(binding, asset) {
  const cast = new Set(parseSegments(binding.stages.script?.metadata?.content || '').flatMap(segment => splitNames(segment.cast)));
  if (!cast.size) return true;
  return [...cast].some(name => name === asset.name || asset.aliases?.includes(name) || name.includes(asset.name));
}

async function prepareAssetNodes(runtime, branch, doc, binding, assetRules) {
  const [extractStage, planStage, imageStage] = branch.stages;
  const extraction = binding.stages[extractStage], plan = binding.stages[planStage], template = binding.stages[imageStage];
  const { parseAssets, planRules, composeAssets, parseAuthoredPlan } = assetRules;
  const assets = parseAssets(branch.kind, extraction.metadata?.content).filter(asset => branch.kind !== 'character' || appears(binding, asset));
  const rules = planRules(plan), executionId = binding.controller.metadata.redrawWorkflow.executionId;
  if (!executionId) throw new Error('本轮原片尚未完成识别');
  const basis = hash([extraction.id, extraction.metadata.content, rules, assets.map(asset => asset.name)]);
  const previous = plan.metadata?.redrawAssetHandoff;
  const planned = previous?.executionId !== executionId || previous.inputHash !== basis;
  const next = structuredClone(doc);
  if (planned) {
    const authored = previous?.executionId === executionId ? parseAuthoredPlan(plan.metadata.content, assets) : null;
    const prompts = authored || composeAssets(branch.kind, assets, rules);
    const ids = [];
    const previousNodes = next.nodes.filter(n => (previous?.nodeIds || []).includes(n.id));
    const generated = n => n.metadata?.taskId || n.metadata?.storageKey || n.metadata?.status === 'loading';
    // An earlier round's images are that round's results: they stay on the canvas, moved below this round's
    // column. Within one round, changed rules never discard what was already generated.
    const earlierRound = previous && previous.executionId !== executionId;
    if (!earlierRound && previousNodes.some(generated)) throw new Error('资产规则已变化，已有生成结果保留，请先处理旧结果后重建方案');
    const kept = earlierRound ? previousNodes.filter(generated) : [];
    if (kept.length) moveBelowColumn(next, binding, imageStage, kept, prompts.length);
    const removed = new Set(previousNodes.filter(n => !kept.includes(n)).map(n => n.id));
    next.nodes = next.nodes.filter(n => !removed.has(n.id));
    next.connections = next.connections.filter(e => !removed.has(e.fromNodeId) && !removed.has(e.toNodeId));
    for (const [index, item] of prompts.entries()) {
      const id = 'redraw-image-' + hash([doc.id, executionId, imageStage, index]).slice(0, 24);
      const asset = assets[index];
      const refs = branch.kind === 'character' ? referencesForRole(doc, 'characters', item.name, binding, asset.aliases) : [];
      if (branch.kind === 'character' && asset.subjectType !== 'creature' && referenceNodes(doc, 'characters', binding).length && !refs.length) throw new Error('人物“' + item.name + '”尚未对应固定人物，请将参考节点重命名为角色名，多个别名用逗号分隔');
      const referenceIds = [...new Set([...inputsOf(doc, template).filter(n => n.type === 'image').map(n => n.id), ...refs.map(r => r.nodeId)])];
      const metadata = { ...nodeConfiguration(template), content: '', status: 'idle', prompt: item.prompt, composerContent: item.prompt,
        redrawAssetItem: { controllerNodeId: binding.controller.id, executionId, stage: imageStage, index, name: item.name,
          aliases: asset.aliases ?? [],
          ...(asset.subjectType ? {subjectType: asset.subjectType} : {}),
          ...(asset.segments?.length ? { segments: asset.segments } : {}),
          prompt: item.prompt },
        redrawOutput: { controllerNodeId: binding.controller.id, executionId, stage: imageStage },
        referenceNodeIds: referenceIds,
      };
      for (const key of ['taskId','taskOutcome','taskStatus','storageKey','previewContent','redrawTemplate']) delete metadata[key];
      next.nodes.push({ ...template, id, title: `${branch.label} ${index + 1} · ${item.name}`, metadata,
        position: assetOutputPosition(binding, imageStage, index) });
      for (const ref of referenceIds) next.connections.push({ id: 'redraw-face-' + id + '-' + ref, fromNodeId: ref, toNodeId: id });
      ids.push(id);
    }
    const target = next.nodes.find(n => n.id === plan.id);
    target.metadata.redrawAssetHandoff = { executionId, count: assets.length, nodeIds: ids, inputHash: basis };
    // The original prefix stays in composerContent. Only the per-item output changes.
    target.metadata.content = prompts.map((p,i) => `## 图片节点 ${i + 1}：${p.name}\n\n${p.prompt}`).join('\n\n');
  }
  const { changed } = syncAssetOutputLinks(next);
  const arranged = repairAssetOutputLayout(next, workflowBinding(next));
  if (planned || changed || arranged) await runtime.commitUnlocked(doc, next);
  return workflowBinding(next).stages[planStage].metadata.redrawAssetHandoff;
}

// Stacks earlier-round images under everything already in this stage's column and under the new round's slots.
function moveBelowColumn(doc, binding, stage, nodes, count) {
  const first = assetOutputPosition(binding, stage, 0), step = assetOutputPosition(binding, stage, 1).y - first.y;
  const moving = new Set(nodes.map(n => n.id));
  const column = doc.nodes.filter(n => !moving.has(n.id) && n.position?.x === first.x);
  let y = Math.max(first.y + count * step, ...column.map(n => n.position.y + step)) + 200;
  for (const node of [...nodes].sort((a, b) => (a.metadata?.redrawAssetItem?.index ?? 0) - (b.metadata?.redrawAssetItem?.index ?? 0))) {
    node.position = { x: first.x, y };
    y += step;
  }
}

export function syncImageTemplate(runtime, id, stage) {
  return runtime.exclusive(() => syncImageTemplateUnlocked(runtime, id, stage));
}

async function syncImageTemplateUnlocked(runtime, id, stage) {
  runtime.checkStopped?.();
  const doc = await runtime.read(), binding = workflowBinding(doc);
  const node = doc.nodes.find(n => n.id === id), template = binding.stages[stage];
  if (!node || !template) throw new Error('资产节点或出图模板已被移除');
  if (node.metadata?.redrawAssetItem?.controllerNodeId !== binding.controller.id
    || node.metadata.redrawAssetItem.executionId !== binding.controller.metadata.redrawWorkflow.executionId) {
    throw new Error('原片已变化，停止旧资产配置，保留原任务');
  }
  // Submitted nodes belong to their original task snapshot.
  if (node.metadata?.taskId || node.metadata?.storageKey || node.metadata?.status === 'loading') return;
  const config = nodeConfiguration(template);
  for (const key of ['prompt', 'composerContent', 'referenceNodeIds', 'redrawTemplate', 'assetBindings', 'references']) delete config[key];
  const metadata = { ...node.metadata, ...config };
  const original = node.metadata.redrawAssetItem.prompt ?? node.metadata.composerContent ?? '';
  const previousPrompt = node.metadata.redrawTemplateApplied?.prompt ?? original;
  const authored = node.metadata.composerContent !== previousPrompt;
  const prefix = template.metadata.composerContent || template.metadata.prompt || '';
  const prompt = authored ? node.metadata.composerContent : [prefix, original].filter(Boolean).join('\n\n');
  metadata.composerContent = prompt; metadata.prompt = prompt;
  metadata.redrawTemplateApplied = { prompt };
  const managed = doc.connections.filter(e => e.toNodeId === id && e.id?.startsWith('redraw-face-'));
  const oldRefs = new Set(managed.map(e => e.fromNodeId));
  const item = node.metadata.redrawAssetItem;
  const refs = stage === 'characterImages' ? referencesForRole(doc, 'characters', item.name, binding, item.aliases) : [];
  if (stage === 'characterImages' && item.subjectType !== 'creature' && referenceNodes(doc, 'characters', binding).length && !refs.length) throw new Error('人物“' + item.name + '”尚未对应固定人物，请核对参考节点名');
  const referenceIds = [...new Set([...inputsOf(doc, template).filter(n => n.type === 'image').map(n => n.id), ...refs.map(r => r.nodeId)])];
  metadata.referenceNodeIds = [...new Set([...(node.metadata.referenceNodeIds || []).filter(ref => !oldRefs.has(ref)), ...referenceIds])];
  const connections = [...doc.connections.filter(e => !managed.includes(e)), ...referenceIds.map(ref => ({ id: 'redraw-face-' + id + '-' + ref, fromNodeId: ref, toNodeId: id }))];
  if (JSON.stringify(metadata) !== JSON.stringify(node.metadata) || JSON.stringify(connections) !== JSON.stringify(doc.connections)) {
    await runtime.commitUnlocked(doc, { ...doc, nodes: doc.nodes.map(n => n.id === id ? { ...n, metadata } : n), connections });
  }
}
