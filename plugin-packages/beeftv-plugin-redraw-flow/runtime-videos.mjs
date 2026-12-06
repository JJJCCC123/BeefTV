import { join } from 'node:path';
import { hash, importFile } from './shared.mjs';
import { nodeConfiguration, workflowBinding } from './model.mjs';
import { createAppH3, h3Connection } from './runtime-h3.mjs';
import { flowFault } from './faults.mjs';
import { videoReviewProblem } from './video-review.mjs';
import { assertVideoDraft } from './video-contract.mjs';
import { retryOperation } from './retry.mjs';
import { runVideoQueue } from './video-queue.mjs';
import { canChangeVideoRoute } from './video-mode.mjs';

export function videoDraftFailure(result) {
  if (result.status === 'storyboardConflict' && result.plan?.blocked?.length) {
    const { maxImages, maxSeconds } = result.plan.limits;
    const shots = result.plan.blocked.map(item => `镜头${item.shotId}：${item.referenceCount}张、${item.duration}秒`).join('；');
    return flowFault('video-shot-over-limit', `当前画布视频模型每段最多${maxImages}张参考图、${maxSeconds}秒。${shots}。超限道具引用已优先移除，仍超限的人物、场景或时长须核对配置；保留原编号与镜头正文，不自动改写镜头。尚未提交视频生成。`);
  }
  return flowFault('video-drafts-incomplete', '视频拆段未完成，请核对完整分镜与资产匹配结果；尚未提交视频生成。');
}

// Draft creation is still the installed skill. This adapter retains accepted
// drafts and receipts, instead of asking its destructive-replan guard to erase them.
export async function prepareVideoDrafts(runtime) {
  if (runtime.prepareVideoDrafts) return runtime.prepareVideoDrafts();
  await runtime.bind(await runtime.read());
  let doc = await runtime.read(), binding = workflowBinding(doc);
  const template = binding.stages.video, executionId = binding.controller.metadata.redrawWorkflow.executionId;
  const draftFile = join(runtime.task.directory, 'video-drafts-' + hash(executionId) + '.json');
  const { readJSON, atomicJSON } = await importFile(join(runtime.boot.skills['manju-hit-redraw'], 'scripts/canvas-state.mjs'));
  const saved = await readJSON(draftFile);
  let ids = saved?.nodeIds;
  const existing = doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === binding.controller.id
    && n.metadata.redrawOutput.executionId === executionId && n.metadata.redrawOutput.stage === 'video');
  // A failed preparation writes intent before it creates any nodes. Corrected
  // inputs may replace that intent; accepted drafts retain their strict guard.
  if (saved && (ids?.length || existing.length) && (saved.matching !== binding.stages.matching.metadata.content || saved.storyboard !== binding.stages.storyboard.metadata.content)) {
    throw new Error('已拆段的上游内容发生变化，保留原视频任务，请先核对分段再继续');
  }
  if (!ids) {
    if (existing.length) {
      if (!saved) throw new Error('已有分镜节点缺少本轮拆段回执，请先核对来源；不会自动接管或重复生成');
      // A previous process may have committed the graph before writing its receipt.
      ids = existing.sort((a,b) => a.metadata.shotIndex - b.metadata.shotIndex).map(n => n.id);
    } else {
      await atomicJSON(draftFile, { matching: binding.stages.matching.metadata.content, storyboard: binding.stages.storyboard.metadata.content });
      const skill = await importFile(join(runtime.boot.skills['manju-hit-redraw'], 'scripts/canvas-videos.mjs'));
      const app = template.metadata.model?.startsWith('app-h3::') ? await createAppH3(runtime, template) : null;
      const client = app ? { call: async (tool, input) => tool === 'model.catalog' ? app.catalog : runtime.client.call(tool, input) } : runtime.client;
      const videoParameters = await runtime.videoParameters(doc, template, app?.catalog);
      const result = await skill.execute({ ...runtime.task, videoTemplateNodeId: template.id, videoParameters }, client);
      if (result.status !== 'video-drafts-ready') throw videoDraftFailure(result);
      ids = result.videoNodeIds;
    }
    if (!ids.length) throw new Error('没有可执行的分镜视频');
    await atomicJSON(draftFile, { nodeIds: ids, matching: binding.stages.matching.metadata.content, storyboard: binding.stages.storyboard.metadata.content });
  }
  return { nodeIds: ids, executionId };
}

// Matching text is already delivered. A capacity conflict belongs to the next
// video step, and must never regenerate that successful matching task.
export async function completeMatching(runtime, delivered) {
  try { return { ...delivered, nodeIds: (await prepareVideoDrafts(runtime)).nodeIds }; }
  catch (error) {
    if (!['video-shot-over-limit', 'video-drafts-incomplete'].includes(error.flowCode)) throw error;
    return { ...delivered, nextStepIssue: { stage: 'video', error: error.message, reason: error.flowCode } };
  }
}

async function syncVideoTemplate(runtime, id, executionId) {
  await runtime.exclusive(async () => {
    runtime.checkStopped?.();
    const doc = await runtime.read(), binding = workflowBinding(doc);
    if (binding.controller.metadata.redrawWorkflow.executionId !== executionId) throw new Error('原片已变化，停止旧视频流程');
    const node = doc.nodes.find(n => n.id === id);
    if (!node || node.metadata.redrawOutput?.executionId !== executionId) throw new Error('分镜节点已被移除或属于其他原片，请核对当前画布');
    const reviewProblem = videoReviewProblem(node);
    if (reviewProblem) throw flowFault('video-review-failed', node.title + '：' + reviewProblem + '。原结果已保留，请修复该分段后继续。');
    if (canChangeVideoRoute(node)) {
      assertVideoDraft(doc, node);
      const config = nodeConfiguration(binding.stages.video);
      for (const key of ['prompt','composerContent','redrawTemplate','referenceNodeIds','videoReferenceOrder','assetBindings','references','seconds','count','size','vquality',
        'generationExecutor','laoliStage','redrawPersistent']) delete config[key];
      const original = node.metadata.autoBatchDraft?.prompt || node.metadata.composerContent || '';
      const prefix = binding.stages.video.metadata.composerContent || binding.stages.video.metadata.prompt || '';
      const prompt = [prefix, original].filter(Boolean).join('\n\n');
      const template = binding.stages.video;
      const app = config.model?.startsWith('app-h3::') ? await createAppH3(runtime, template) : null;
      const parameters = await runtime.videoParameters(doc, template, app?.catalog);
      const seconds = Number(node.metadata.videoSegmentPlan.outputSeconds ?? node.metadata.seconds);
      const updated = { ...node, metadata: { ...node.metadata, ...config, ...parameters, prompt, composerContent: prompt,
        seconds: String(seconds), redrawTemplateApplied: { prompt },
        videoSegmentPlan: { ...node.metadata.videoSegmentPlan, outputSeconds: seconds } } };
      // The full match JSON is provenance, not this segment's generation input.
      const connections = doc.connections.filter(e => !(e.toNodeId === id && e.fromNodeId === binding.stages.matching.id));
      await runtime.commitUnlocked(doc, { ...doc, nodes: doc.nodes.map(n => n.id === id ? updated : n), connections });
    }
  });
  await runtime.addVoiceReferences(id);
  const doc = await runtime.read(), current = doc.nodes.find(n => n.id === id);
  if (workflowBinding(doc).controller.metadata.redrawWorkflow.executionId !== executionId || !current) throw new Error('原片或分镜已变化，停止旧视频提交');
  if ((!current.metadata.taskId && !current.metadata.appH3Receipt && !current.metadata.storageKey)
    || (current.metadata.taskOutcome?.phase === 'failed' && current.metadata.taskOutcome.regenerate === 'allowed')) assertVideoDraft(doc, current);
  return { node: current, clientSelected: workflowBinding(doc).stages.video.metadata.model?.startsWith('app-h3::') === true };
}

export async function executeVideos(runtime, stopped = () => false, intent = {}) {
  const { nodeIds: ids, executionId } = await prepareVideoDrafts(runtime);
  let h3;
  const retryItem = intent.retryItem || ((_, operation) => retryOperation(operation, { delay: ms => runtime.delay(ms), stopped }));
  const selectedId = intent.request?.value?.nodeId;
  if (selectedId && !ids.includes(selectedId)) throw new Error('此视频节点不属于当前流程，尚未提交');
  await runVideoQueue(selectedId ? [selectedId] : ids, { stopped, retryItem,
    submit: async id => {
      const { node: current, clientSelected } = await syncVideoTemplate(runtime, id, executionId);
      if (current.metadata.storageKey && (!current.metadata.taskId || current.metadata.taskOutcome?.phase === 'ready')) return { nodeId: id, done: true };
      if (current.metadata.model?.startsWith('app-h3::')) {
        // Accepted jobs keep their original route. Only the currently selected
        // client route may start its application while those jobs are recovered.
        const connection = await (h3 ||= h3Connection(runtime, { autoLaunch: clientSelected }).catch(error => { h3 = undefined; throw error; }));
        const currentApp = await createAppH3(runtime, current, connection, intent.observeQueue);
        return { ...await currentApp.submitGeneration(id, ids), adapter: currentApp };
      }
      return runtime.submitGeneration(id, 'video');
    },
    collect: receipt => receipt.adapter ? receipt.adapter.collectGeneration(receipt) : runtime.collectGeneration(receipt),
  });
  return { nodeIds: ids };
}
