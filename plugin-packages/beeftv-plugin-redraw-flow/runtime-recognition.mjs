import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { importFile } from './shared.mjs';
import { inputsOf, workflowBinding } from './model.mjs';

export const recognitionNode = binding => binding.stages.recognition || binding.controller;

export function recognitionOutputFolder(doc, controller) {
  const ids = new Set(doc.connections.filter(edge => edge.fromNodeId === controller.id).map(edge => edge.toNodeId));
  const folders = doc.nodes.filter(node => node.type === 'frame' && ids.has(node.id));
  if (folders.length > 1) throw new Error('识别节点连接了多个结果文件夹，请保留唯一的结果文件夹连线');
  return folders[0];
}

export async function recognizeSource(runtime, doc, binding, intent = {}) {
  const node = recognitionNode(binding);
  const sources = inputsOf(doc, node).filter(n => n.type === 'video');
  if (sources.length !== 1) throw new Error('识别节点必须对应一个当前原视频');
  const sourceResourceId = sources[0].metadata?.storageKey?.match(/^resource:(.+)$/)?.[1];
  if (!sourceResourceId) throw new Error('当前原视频尚未保存到工作区');
  const folder = recognitionOutputFolder(doc, node);
  if (node.id !== binding.controller.id && !folder) throw Object.assign(new Error('请将切分识别节点连接到结果文件夹'), { retryable: false });
  const root = runtime.boot.skills['ability-shot-analysis'];
  const { executeCapability } = await importFile(join(root, 'scripts/capability.mjs'));
  const prompt = await readFile(join(root, 'references/recognition-rules.md'), 'utf8');
  let result;
  try { result = await executeCapability({ action: 'run', canvasId: doc.id, sourceNodeId: sources[0].id,
    ruleNodeId: node.id, outputFolderId: folder?.id,
    outputDirectory: runtime.task.directory, retryFailed: intent.attempt > 1 }, runtime.config, runtime.client, prompt, { signal: runtime.signal }); }
  catch (error) { runtime.checkStopped?.(); throw error; }
  runtime.checkStopped?.();
  if (result.stage !== 'completed' || result.publishError) {
    const error = new Error(result.publishError || result.error
      || `原片识别未完整交付：已完成${result.completed || 0}/${result.total || 0}批，失败${result.failed || 0}批、待确认${result.uncertain || 0}批；原响应和任务记录已保留。`);
    if (result.uncertain > 0) Object.assign(error, { retryable: false, flowCode: 'recognition-uncertain' });
    throw error;
  }
  const text = await readFile(result.resultPath, 'utf8');
  return publishRecognition(runtime, doc, binding, result, text);
}

export async function publishRecognition(runtime, doc, binding, result, fullText) {
  const rule = recognitionNode(binding);
  const sources = inputsOf(doc, rule).filter(n => n.type === 'video');
  if (sources.length !== 1 || !sources[0].metadata?.storageKey?.startsWith('resource:')) throw new Error('识别原片身份不完整');
  const sourceResourceId = sources[0].metadata.storageKey.slice('resource:'.length);
  const fresh = await runtime.read(), live = workflowBinding(fresh), current = live.controller, currentRule = recognitionNode(live);
  const latest = inputsOf(fresh, currentRule).filter(n => n.type === 'video');
  if (latest.length !== 1 || latest[0].id !== sources[0].id || latest[0].metadata?.storageKey !== 'resource:' + sourceResourceId) {
    throw Object.assign(new Error('识别期间原片已变化，保留原执行记录，不向当前流程回填'), { retryable: false });
  }
  const rules = item => (item.metadata?.composerContent ?? item.metadata?.prompt ?? '').trim();
  if (currentRule.id !== rule.id || rules(currentRule) !== rules(rule) || currentRule.metadata?.model !== rule.metadata?.model) {
    throw Object.assign(new Error('识别规则或模型已变化，保留原执行记录，不覆盖当前流程'), { retryable: false });
  }
  const text = fullText.replace('## 完整原声逐句清单', '## 完整原声记录 · 逐句清单');
  if (!text.includes('## 完整原声记录')) throw new Error('识别结果缺少完整原声记录');
  const own = fresh.nodes.filter(n => n.parentId === result.output.folderId && n.metadata?.shotAnalysisExecutionId === result.executionId && n.metadata?.shot?.index);
  const shots = own.filter(n => n.type === 'text').sort((a,b) => a.metadata.shot.index - b.metadata.shot.index);
  if (shots.length !== result.shotCount) throw new Error('识别镜头数量与回填数量不一致');
  const clips = own.filter(n => n.type === 'video');
  if (clips.length !== result.shotCount) throw new Error('识别镜头视频数量与回填数量不一致');
  const folder = recognitionOutputFolder(fresh, currentRule);
  if (folder && folder.id !== result.output.folderId) throw new Error('识别结果没有回到当前连线的文件夹，请先修复结果归属');
  const executionId = currentRule.id === current.id ? result.executionId : current.metadata.redrawWorkflow.executionId;
  if (!executionId) throw new Error('识别缺少当前视频的流程身份，请重新开始当前视频');
  const changed = [...shots, ...clips].map(n => ({ ...n, metadata: { ...n.metadata, executionId, sourceResourceId,
    redrawOutput: { controllerNodeId: current.id, executionId, stage: 'recognition' } } }));
  const output = fresh.nodes.find(n => n.id === result.output.folderId);
  if (output) changed.push({ ...output, title: `原片识别结果 · ${result.shotCount} 镜`,
    metadata: { ...output.metadata, shotAnalysisExecutionId: result.executionId } });
  const metadata = { ...currentRule.metadata, content: text, status: 'idle',
    shotAnalysisInput: { complete: true, executionId: result.executionId, sourceResourceId, shotCount: result.shotCount, sourceNodeIds: shots.map(n => n.id) },
    shotAnalysisState: { ...currentRule.metadata.shotAnalysisState, stage: 'completed', executionId: result.executionId, sourceResourceId, sourceNodeId: sources[0].id, running: false },
  };
  if (currentRule.id === current.id) metadata.redrawWorkflow = { ...current.metadata.redrawWorkflow, executionId, sourceResourceId };
  delete metadata.generationPreflightError;
  changed.push({ ...currentRule, metadata });
  await runtime.patch(fresh, changed);
  return { executionId: result.executionId, shotCount: result.shotCount };
}
