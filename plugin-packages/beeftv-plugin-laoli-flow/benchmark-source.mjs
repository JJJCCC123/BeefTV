import { join } from 'node:path';
import { workflowBinding } from '../beeftv-plugin-redraw-flow/model.mjs';
import { resetSource } from '../beeftv-plugin-redraw-flow/runtime.mjs';
import { profileOf } from './profile.mjs';
import { clearAutomaticValues } from './benchmark-config.mjs';
import { restoreImageTemplate } from './asset-template.mjs';
import { syncLaoliAssetLinks } from './asset-links.mjs';

const isBenchmark = doc => profileOf(doc)?.mode === 'benchmark';

function assertSettled(doc) {
  const binding = workflowBinding(doc);
  const nodes = doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === binding.controller.id
    || n.id === binding.stages.recognition?.id);
  if (nodes.some(n => n.metadata?.status === 'loading' || n.metadata?.shotAnalysisState?.running
    || ['running', 'queued', 'pending'].includes(n.metadata?.taskStatus))) {
    throw Object.assign(new Error('当前视频还有运行中的任务，请先停止或取回原任务后再换片'), { retryable: false });
  }
}

export function attachBenchmarkSources(runtime, native, state) {
  const creativeEnsure = runtime.ensureSource;
  const ensure = async doc => {
    const binding = workflowBinding(doc), source = binding.stages.sourceVideo;
    const id = source?.metadata?.storageKey?.match(/^resource:(.+)$/)?.[1];
    // Missing input belongs to the first-use configuration gate. Do not turn
    // an empty new canvas into a failed generation before that gate can open.
    if (!id) return false;
    const workflow = binding.controller.metadata.redrawWorkflow;
    if (workflow.executionId && workflow.sourceResourceId === id) return false;
    assertSettled(doc);
    await state.atomicJSON(join(runtime.task.directory, 'before-benchmark-source-' + doc.revision + '.json'), doc);
    const next = resetSource(doc, binding, source, { id, mimeType: source.metadata.mimeType,
      size: source.metadata.bytes, durationMs: source.metadata.durationMs,
      width: source.metadata.naturalWidth, height: source.metadata.naturalHeight },
    { identity: source.metadata.pluginData?.redrawSourceIdentity || 'resource:' + id });
    const controller = next.nodes.find(n => n.id === binding.controller.id);
    controller.metadata.redrawWorkflow.executionId = crypto.randomUUID();
    clearAutomaticValues(controller);
    restoreImageTemplate(workflowBinding(next).stages.assetImages);
    syncLaoliAssetLinks(next);
    for (const node of next.nodes) if (node.metadata?.laoliRecognitionFolder?.controllerNodeId === controller.id) delete node.metadata.shotAnalysisExecutionId;
    await runtime.commit(doc, next);
    return true;
  };
  runtime.sources = doc => isBenchmark(doc) ? native.sources(doc) : [null];
  runtime.sourceForStep = (doc, completed) => isBenchmark(doc) ? native.sourceForStep(doc, completed) : null;
  runtime.ensureSource = doc => isBenchmark(doc) ? ensure(doc) : creativeEnsure(doc);
  runtime.importSource = async (doc, file) => {
    if (!isBenchmark(doc)) throw new Error('当前模式不接收视频目录任务');
    const current = workflowBinding(doc).stages.sourceVideo;
    if (current.metadata?.pluginData?.redrawSourceIdentity !== file.identity) assertSettled(doc);
    await native.importSource(doc, file);
    await ensure(await runtime.read());
  };
}
