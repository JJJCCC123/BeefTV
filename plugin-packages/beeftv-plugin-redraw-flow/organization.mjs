import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { inputsOf, workflowBinding } from './model.mjs';
import { modelConnection, requestModel, readJSON, stop } from './recognition-requests.mjs';
import { saveJson } from './assets/shot-analysis/scripts/pipeline.mjs';
import { checkOrganization, checkNovel } from './organization-checks.mjs';
import { ruleText } from './extraction.mjs';

export const organizationRevision = 'whole-source-two-calls-v1';
export async function organizeSource(runtime, doc, binding, intent = {}) {
  const node = binding.stages.recognition;
  const inputs = inputsOf(doc, node).filter(n => n.metadata?.extractionInput?.complete);
  if (inputs.length !== 1) throw stop('organization-input', '请先完成并连接唯一的原片提取材料');
  const input = inputs[0], raw = JSON.parse(input.metadata.content);
  const prompt = ruleText(node), role = await readFile(new URL('./assets/restoration-role.txt', import.meta.url), 'utf8');
  const restoration = await readFile(new URL('./assets/restoration-prompt.txt', import.meta.url), 'utf8');
  const modelKey = node.metadata.model, connection = await modelConnection(runtime, modelKey);
  const fingerprint = createHash('sha256').update(JSON.stringify({ organizationRevision, source: input.metadata.content, prompt, role, restoration, modelKey })).digest('hex');
  const base = join(runtime.task.directory, 'organization', fingerprint.slice(0, 24));
  await mkdir(base, { recursive: true });
  // Explicitly repeating a content-rejected run starts a new receipt. An HTTP retry or an unknown result
  // keeps the old one, and never causes already successful requests to be sent again.
  const prior = await readJSON(join(base, 'current.json'));
  const runId = prior?.validationFailed && prior.operationId !== intent.request?.operationId
    ? intent.request.operationId : prior?.runId || 'initial';
  const dir = join(base, runId), job = { runtime, dir, retry: intent.attempt > 1 };
  await saveJson(join(base, 'current.json'), { runId, operationId: intent.request?.operationId, validationFailed: false });
  const checklist = await requestModel(job, '01-organization', connection, { model: connection.model, stream: false, max_tokens: 24000,
    messages: [{ role: 'system', content: prompt }, { role: 'user', content: input.metadata.content }] });
  const organized = checkOrganization(checklist, raw);
  await saveJson(join(dir, '01-validation.json'), organized);
  await publish(runtime, node, input, { checklist, raw, check: organized, complete: false });
  if (!organized.passed) {
    await saveJson(join(base, 'current.json'), { runId, operationId: intent.request?.operationId, validationFailed: true });
    throw stop('organization-validation', '整理核对未通过：\n' + organized.problems.join('\n'), organized.problems);
  }
  const novel = await requestModel(job, '02-restoration', connection, { model: connection.model, stream: false, max_tokens: 24000,
    messages: [{ role: 'system', content: role + '\n\n' + restoration }, { role: 'user', content: checklist }] });
  const restored = checkNovel(novel, checklist);
  await saveJson(join(dir, '02-validation.json'), restored);
  await publish(runtime, node, input, { checklist, novel, raw, check: restored, complete: restored.passed });
  if (!restored.passed) {
    await saveJson(join(base, 'current.json'), { runId, operationId: intent.request?.operationId, validationFailed: true });
    throw stop('restoration-validation', '小说核对未通过：\n' + restored.problems.join('\n'), restored.problems);
  }
  return { executionId: raw.executionId, directory: dir, utterances: organized.utterances, shots: raw.shots.length, novelCharacters: restored.characters };
}

async function publish(runtime, original, input, result) {
  const doc = await runtime.read(), binding = workflowBinding(doc), node = binding.stages.recognition;
  const liveInputs = inputsOf(doc, node).filter(n => n.metadata?.extractionInput?.complete);
  if (!node || node.id !== original.id || ruleText(node) !== ruleText(original) || node.metadata.model !== original.metadata.model
    || liveInputs.length !== 1 || liveInputs[0].id !== input.id || liveInputs[0].metadata.content !== input.metadata.content) {
    throw stop('organization-changed', '执行期间材料、规则或模型已变化，原返回保留，不覆盖当前画布');
  }
  const { raw, check, complete } = result;
  const outputId = `redraw-novel-${node.id}`, existing = doc.nodes.find(n => n.id === outputId);
  const updates = [{ ...node, metadata: { ...node.metadata, content: result.checklist, status: complete ? 'idle' : check.passed ? 'loading' : 'error',
    ...(check.passed ? { error: '' } : { error: check.problems.join('\n') }),
    organizationCheck: check, shotAnalysisInput: { complete, method: 'frames-asr-organized', executionId: raw.executionId,
      sourceResourceId: raw.sourceResourceId, durationSeconds: raw.duration },
    shotAnalysisState: { stage: complete ? 'completed' : check.passed ? 'restoring' : 'failed', running: check.passed && !complete,
      executionId: raw.executionId, sourceResourceId: raw.sourceResourceId, sourceNodeId: raw.sourceNodeId } } }];
  if (result.novel !== undefined) updates.push({ ...(existing || { id: outputId, type: 'text', title: '内容还原 · 小说',
    position: { x: node.position.x + (node.width || 760) + 80, y: node.position.y + (node.height || 640) + 80 }, width: 760, height: 640 }),
    metadata: { ...existing?.metadata, content: result.novel, status: complete ? 'idle' : 'error',
      ...(complete ? { error: '' } : { error: check.problems.join('\n') }),
      redrawOutput: { controllerNodeId: binding.controller.id, stage: 'recognition', executionId: raw.executionId },
      organizationCheck: check } });
  const connections = [...doc.connections];
  if (result.novel !== undefined && !connections.some(e => e.fromNodeId === node.id && e.toNodeId === outputId)) {
    connections.push({ id: `redraw-novel-edge-${node.id}`, fromNodeId: node.id, toNodeId: outputId });
  }
  await runtime.patch(doc, updates, { connections });
}
