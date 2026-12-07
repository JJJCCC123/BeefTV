import { join } from 'node:path';
import { workflowBinding } from './model.mjs';
import { hash } from './shared.mjs';
import { executeTextStage } from './runtime-text.mjs';
import { readVideoCapability } from './video-parameters.mjs';
import { h3Capabilities, h3Connection } from './runtime-h3.mjs';
import { repairInstruction, storyPlan, storyUpstream } from './story-instruction.mjs';
import { resolveSegmentLength, transcriptLines } from './segment-script.mjs';
import { buildScript, parseShotTable } from './shot-script.mjs';
import { flowFault } from './faults.mjs';

export const invalidRecordFile = (directory, stage, receiptId) => join(directory, 'stage-invalid-' + hash([stage, receiptId]) + '.json');

// Unknown means the preset alone limits segments; the video step checks the real maximum again.
export async function videoMaxSeconds(runtime, template) {
  const model = template?.metadata?.model;
  if (!model) return undefined;
  try {
    if (model.startsWith('app-h3::')) {
      const { call } = await h3Connection(runtime, { autoLaunch: false });
      const definition = (await call('workflows')).workflows?.find(item => item.name === model.slice('app-h3::'.length));
      return definition ? h3Capabilities(definition, template.metadata.appH3?.fields || {}).duration.max : undefined;
    }
    return (await readVideoCapability(runtime, template)).duration?.max;
  } catch { return undefined; }
}

export async function executeStoryStage(runtime, step, state, directory, stage, intent) {
  await runtime.exclusive(async () => {
    const doc = await runtime.read(), binding = workflowBinding(doc), node = binding.stages[stage];
    const plan = storyPlan(doc, binding, stage);
    const record = await state.readJSON(invalidRecordFile(directory, stage, intent.receiptId));
    // A draft rejected under other rules or inputs is not worth repairing: the step starts over.
    const repairs = record?.taskId && record.taskId === node.metadata?.taskId && record.basis === intent.basis;
    const instruction = repairs ? repairInstruction(plan.instruction, record, stage) : plan.instruction;
    if (node.metadata.generationInstruction === instruction && JSON.stringify(node.metadata.storyCheck) === JSON.stringify(plan.check)) return;
    await runtime.commitUnlocked(doc, { ...doc, nodes: doc.nodes.map(item => item.id !== node.id ? item
      : { ...item, metadata: { ...item.metadata, generationInstruction: instruction, storyCheck: plan.check } }) });
  });
  return executeTextStage(runtime, step, state, directory, stage, intent);
}

// The program's note for a step goes into generationInstruction before submission; the authored prompt stays untouched.
export async function applyInstruction(runtime, stage, instruction) {
  await runtime.exclusive(async () => {
    const doc = await runtime.read(), node = workflowBinding(doc).stages[stage];
    if (!node || node.metadata.generationInstruction === instruction) return;
    await runtime.commitUnlocked(doc, { ...doc, nodes: doc.nodes.map(item => item.id !== node.id ? item
      : { ...item, metadata: { ...item.metadata, generationInstruction: instruction } }) });
  });
}

// The segmented script costs nothing: the program lays the source's shots and the upstream lines out as segments.
export async function buildScriptStage(runtime) {
  const videoMax = await videoMaxSeconds(runtime, workflowBinding(await runtime.read()).stages.video);
  return runtime.exclusive(async () => {
    const doc = await runtime.read(), binding = workflowBinding(doc), node = binding.stages.script;
    const recognition = binding.stages.recognition || binding.controller;
    let content;
    try {
      content = buildScript({ table: parseShotTable(recognition.metadata?.content), lines: transcriptLines(storyUpstream(binding)?.metadata?.content || ''),
        maxSeconds: resolveSegmentLength(binding.settings.segmentLength, videoMax).max });
    } catch (error) { throw Object.assign(flowFault('script-build', error.message), { retryable: false }); }
    const metadata = { ...node.metadata, content, status: 'idle',
      redrawScript: { executionId: binding.controller.metadata.redrawWorkflow.executionId } };
    for (const key of ['error', 'taskError', 'taskId', 'taskStatus', 'taskOutcome', 'generationInstruction', 'storyCheck', 'generationPreflightError']) delete metadata[key];
    await runtime.commitUnlocked(doc, { ...doc, nodes: doc.nodes.map(item => item.id !== node.id ? item : { ...item, metadata }) });
    return { validation: 'program-built' };
  });
}
