import { workflowBinding } from './model.mjs';
import { editingVideoChoices, editingTimeline, reloadEditingTimeline, automaticFilmOperation, editedSubtitleEntries, replaceEditingSubtitles } from '../beeftv-plugin-film-workbench/workspace-model.mjs';
import { filmCoverSource, filmSourceKey, coverFileName } from '../beeftv-plugin-film-workbench/workspace-cover-model.mjs';
import { videoReviewProblem } from './video-review.mjs';
import { prepareFilmPublication, currentFilmPublication, filmCoverRequestKey, publicationCoverPrompt, filmPublicationDelivery, filmPublicationText } from '../beeftv-plugin-film-workbench/workspace-publication.mjs';

export function deliveryVideos(canvas, delivery) {
  const controller = workflowBinding(canvas).controller.id;
  const nodes = editingVideoChoices(canvas).map(v => v.node).filter(n => n.metadata?.redrawOutput?.executionId === delivery.executionId
    && n.metadata.redrawOutput.controllerNodeId === controller);
  const expected = delivery.nodeIds || [];
  if (!nodes.length || !expected.length || nodes.length !== expected.length || expected.some(id => !nodes.some(n => n.id === id))) throw new Error('本轮分镜视频未齐，请先完成缺失片段');
  for (const node of nodes) if (!node.metadata.storageKey?.startsWith('resource:') || (node.metadata.taskId && node.metadata.taskOutcome?.phase !== 'ready')) throw new Error('片段尚未完整取回：' + node.title);
  for (const node of nodes) {
    const problem = videoReviewProblem(node);
    if (problem) throw new Error('片段复核未通过：' + node.title + '，' + problem);
  }
  return nodes;
}

export async function deliverCanvas(canvasId, host) {
  const canvas = await host.read(canvasId);
  if (!canvas) return;
  const binding = workflowBinding(canvas), delivery = binding?.controller.metadata.pluginData?.redrawDelivery;
  if (!delivery || delivery.status !== 'waiting') return;
  const executionId = delivery.executionId, signal = new AbortController().signal;
  try {
    const directory = await host.loadDirectory(canvasId);
    if (!directory.directory) throw new Error('请先在剪辑台为这张画布设置导出位置，然后重试剪辑步骤');
    const nodes = deliveryVideos(canvas, delivery);
    const resources = Object.fromEntries(await Promise.all(nodes.map(async node => {
      const key = host.resourceKey(node); return [key, await host.resource(key)];
    })));
    let timeline = reloadEditingTimeline(canvas.timeline || { tracks: [], clips: [] }, editingTimeline(nodes, resources, [], host.resourceKey));
    if (canvas.timeline?.output?.burnSubtitles) {
      const entries = [];
      for (const clip of timeline.clips.filter(c => c.kind === 'video')) {
        const transcript = await host.transcribe(canvasId, clip, signal);
        if (!Array.isArray(transcript.segments)) throw new Error('字幕任务未交付完整时码');
        entries.push(...editedSubtitleEntries(transcript.segments, clip));
      }
      timeline = replaceEditingSubtitles(timeline, entries);
    }
    await host.saveTimeline(canvas, timeline, executionId);
    const rows = nodes.map(node => ({ nodeId: node.id, storageKey: host.resourceKey(node), durationMs: node.metadata?.durationMs || 0 }));
    const operationId = await automaticFilmOperation(canvasId, rows);
    let preferences = await host.loadPreferences(canvasId);
    const source = filmCoverSource(canvas, timeline, host.resourceKey);
    let publication = preferences.publication;
    if (preferences.automaticCover) {
      if (source.problem || !preferences.coverModel) throw new Error(source.problem || '请先在剪辑台选择封面模型');
      publication = await prepareFilmPublication({ canvasId, source, preference: preferences }, host, signal);
      const latest = await host.assertCurrent(canvasId, executionId);
      if (filmCoverSource(latest, timeline, host.resourceKey).identity !== source.identity) throw new Error('生成发布信息期间剧本或分镜已变化，请重试剪辑步骤');
      preferences = await host.loadPreferences(canvasId);
      if (!currentFilmPublication({ ...preferences, publication }, publication.sourceKey, host.defaultPublicationModel()))
        throw new Error('生成期间话题范围或文本模型已变化，请重试剪辑步骤');
      if (preferences.automaticCover && !preferences.coverModel) throw new Error('请先在剪辑台选择封面模型');
      await host.savePreferences(canvasId, { ...preferences, publication });
    } else publication = currentFilmPublication(preferences, source.identity && await filmSourceKey(source.identity), host.defaultPublicationModel());
    const information = filmPublicationDelivery(preferences, publication, delivery.sourceName?.replace(/\.[^.]+$/, '') || canvas.canvasTitle || canvas.title);
    const fileName = information.fileName;
    await host.saveIntent(canvasId, operationId);
    const task = await host.render(canvasId, timeline, operationId, signal);
    await host.update(canvasId, executionId, { taskId: task.id, operationId });
    const output = await host.renderOutput(task.id, signal);
    await host.assertCurrent(canvasId, executionId);
    const saved = await host.saveToDirectory(canvasId, output.storageKey, fileName + '.mp4', directory.directory);
    if (!saved.savedPath) throw new Error('成片未返回实际保存位置');
    const actualStem = saved.savedPath.split(/[\\/]/).pop().replace(/\.mp4$/i, '');
    if (information.topics.length || information.coverDescription) {
      await host.savePublicationText(canvasId, `${actualStem}.发布信息.txt`, filmPublicationText(information), saved.directory);
    }
    let coverPath;
    if (preferences.automaticCover) {
      const sourceKey = await filmSourceKey(source.identity);
      const coverKey = await filmCoverRequestKey(sourceKey, publication, preferences.coverModel);
      const operationId = 'film-cover-' + coverKey;
      const cover = await host.cover({ canvasId, model: preferences.coverModel, prompt: publicationCoverPrompt(source, publication), size: source.size, sourceKey, operationId, coverKey }, signal);
      await host.assertCurrent(canvasId, executionId);
      const receipt = await host.saveToDirectory(canvasId, cover.storageKey, coverFileName(actualStem, cover.mimeType), saved.directory);
      if (!receipt.savedPath) throw new Error('封面未返回实际保存位置');
      coverPath = receipt.savedPath;
    }
    await host.update(canvasId, executionId, { status: 'succeeded', savedPath: saved.savedPath, coverPath });
  } catch (error) {
    await host.update(canvasId, executionId, { status: 'failed', error: error.message });
  }
}
