import { join } from 'node:path';
import { workflowBinding } from './model.mjs';
import { hash } from './shared.mjs';
import { executeTextStage } from './runtime-text.mjs';
import { readVideoCapability } from './video-parameters.mjs';
import { h3Capabilities, h3Connection } from './runtime-h3.mjs';
import { repairInstruction, storyPlan } from './story-instruction.mjs';
import { retimeSegments } from './segment-script.mjs';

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
  const initial = workflowBinding(await runtime.read());
  const videoMax = stage === 'script' ? await videoMaxSeconds(runtime, initial.stages.video) : undefined;
  await runtime.exclusive(async () => {
    const doc = await runtime.read(), binding = workflowBinding(doc), node = binding.stages[stage];
    const plan = storyPlan(doc, binding, stage, { videoMaxSeconds: videoMax });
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

// Row seconds are arithmetic: the program replaces the model's estimates before checking.
export async function normalizeStoryOutput(runtime, stage) {
  if (stage !== 'script') return;
  await runtime.exclusive(async () => {
    const doc = await runtime.read(), node = workflowBinding(doc).stages.script, content = node?.metadata?.content;
    if (!content) return;
    const retimed = retimeSegments(content);
    if (retimed === content) return;
    await runtime.commitUnlocked(doc, { ...doc, nodes: doc.nodes.map(item => item.id !== node.id ? item
      : { ...item, metadata: { ...item.metadata, content: retimed } }) });
  });
}
