import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { shotResults, renderShot } from './shot-results.mjs';
import { time, renderResult } from './result.mjs';

export class CapabilityPublisher {
  constructor(mcp, input) { this.mcp = mcp; this.input = input; }

  async upload(shot) {
    if (shot.resource) return;
    const value = await this.mcp.call('business_call', {
      tool: 'business_post_resources', filePath: join(this.input.dir, shot.file),
      body: { kind: 'video', width: shot.media.width, height: shot.media.height, durationMs: Math.round(shot.media.duration * 1000) },
      operationId: 'shot-skill-media-' + shot.hash.slice(0, 32)
    });
    const resource = value.resource ?? value.data?.resource ?? value.data ?? value;
    if (!resource.id) throw new Error('逐镜视频入库未返回资源ID');
    shot.resource = resource;
  }

  async publish(state, manifest, batches, media) {
    const input = this.input;
    if (!input.canvasId) return;
    const result = shotResults(manifest, batches);
    if (result.shots.length !== media.length) throw new Error('逐镜视频与识别结果数量不一致');
    const prefix = 'shot-analysis-' + input.executionId.slice(0, 16);
    const folderId = input.outputFolderId ?? prefix + '-results';
    for (let attempt = 0; attempt < 3; attempt++) {
      const { canvas } = await this.mcp.call('canvas_get', { canvasId: input.canvasId });
      const source = canvas.nodes.find(n => n.id === input.sourceNodeId);
      if (input.sourceNodeId && source?.metadata?.storageKey !== 'resource:' + input.sourceResourceId) throw new Error('原片节点已被修改，结果已保存在本地，请核对后回填');
      const targetRule = canvas.nodes.find(n => n.id === input.ruleNodeId);
      if (targetRule && ((targetRule.metadata?.composerContent ?? targetRule.metadata?.prompt ?? input.prompt).trim() !== input.prompt
        || (targetRule.metadata?.model ?? input.modelKey) !== input.modelKey)) {
        throw new Error('识别规则或模型已变化，原结果已保存在本地，不覆盖当前节点状态');
      }
      let folder = canvas.nodes.find(n => n.id === folderId);
      if (input.outputFolderId && folder?.type !== 'frame') throw new Error('指定结果文件夹已移除，本地结果仍保留');
      if (!folder) {
        folder = { id: folderId, type: 'frame', title: '拉片结果', position: { x: (source?.position.x ?? 0) + (source?.width ?? 640) + 100, y: source?.position.y ?? 0 }, width: 360, height: 280,
          metadata: { folder: { style: 'glass', theme: 'aurora', createdAt: new Date().toISOString() }, frame: { collapsed: true, expandedWidth: 1352, expandedHeight: 60 + result.shots.length * 600 } } };
        canvas.nodes.push(folder);
      }
      folder.metadata ??= {};
      const owned = folder.metadata.shotAnalysisExecutionId === input.executionId || folder.id === prefix + '-results';
      if (owned) {
        folder.title = `拉片结果 · ${result.shots.length} 镜视频与对应文本`;
        folder.metadata.shotAnalysisExecutionId = input.executionId;
      }
      const existing = canvas.nodes.filter(n => n.parentId === folderId && !n.id.startsWith(prefix + '-'));
      const offset = existing.reduce((end, n) => Math.max(end, n.position.y + (n.height ?? 0) - folder.position.y + 40), 60);
      const edge = (from, to) => {
        if (!canvas.connections.some(e => e.fromNodeId === from && e.toNodeId === to)) canvas.connections.push({ id: prefix + '-edge-' + from + '-' + to, fromNodeId: from, toNodeId: to });
      };
      for (const shot of result.shots) {
        const clip = media.find(s => s.index === shot.index);
        if (!clip?.resource?.id) throw new Error('逐镜视频尚未入库');
        const videoId = prefix + '-video-' + shot.index, textId = prefix + '-text-' + shot.index;
        const label = String(shot.index).padStart(3, '0');
        let video = canvas.nodes.find(n => n.id === videoId), text = canvas.nodes.find(n => n.id === textId);
        const y = folder.position.y + offset + (shot.index - 1) * 600;
        if (!video) { video = { id: videoId, type: 'video', title: `${label} · 镜头视频 · ${time(shot.start)}—${time(shot.end)}`, parentId: folderId, position: { x: folder.position.x + 24, y }, width: 640, height: 360, metadata: {} }; canvas.nodes.push(video); }
        if (!text) { text = { id: textId, type: 'text', title: `${label} · 本镜识别`, parentId: folderId, position: { x: folder.position.x + 704, y }, width: 620, height: 560, metadata: { manualSize: true, fontSize: 14 } }; canvas.nodes.push(text); }
        video.metadata = { ...video.metadata, shotAnalysisExecutionId: input.executionId, content: `/api/resources/${clip.resource.id}/file`, storageKey: 'resource:' + clip.resource.id, mimeType: 'video/mp4', naturalWidth: clip.media.width, naturalHeight: clip.media.height,
          durationMs: Math.round(clip.media.duration * 1000), hasAudio: true, status: 'success', nodeRole: 'result', resultOrigin: 'upload', shot: { index: shot.index, start: shot.start, end: shot.end, textNodeId: textId } };
        const generatedContent = renderShot(shot, result);
        const userEdited = typeof text.metadata.content === 'string' && text.metadata.content !== text.metadata.shotAnalysisGeneratedContent;
        text.metadata = { ...text.metadata, shotAnalysisExecutionId: input.executionId, ...(!userEdited ? { content: generatedContent, shotAnalysisGeneratedContent: generatedContent, status: shot.details.length ? 'success' : 'pending' } : {}), shot: { index: shot.index, videoNodeId: videoId, sourceStart: shot.start, sourceEnd: shot.end } };
        if (input.sourceNodeId) edge(input.sourceNodeId, videoId);
        edge(videoId, textId);
      }
      const ruleNode = canvas.nodes.find(n => n.id === input.ruleNodeId);
      if (ruleNode) ruleNode.metadata = { ...ruleNode.metadata,
        content: renderResult(result),
        shotAnalysisInput: { complete: state.stage === 'completed' && result.complete, executionId: input.executionId,
          sourceResourceId: input.sourceResourceId, shotCount: result.shots.length },
        shotAnalysisState: { ...state, taskDirectory: input.dir } };
      folder.metadata ??= {};
      folder.metadata.frame = { ...folder.metadata.frame, expandedWidth: Math.max(folder.metadata.frame?.expandedWidth ?? 0, 1352), expandedHeight: Math.max(folder.metadata.frame?.expandedHeight ?? 0, offset + result.shots.length * 600) };
      try {
        await this.mcp.call('canvas_document_commit', { canvasId: input.canvasId, expectedRevision: canvas.revision, document: canvas, operationId: 'shot-skill-publish-' + randomUUID() });
        return { folderId, videoCount: result.shots.length, textCount: result.shots.length };
      } catch (e) { if (attempt === 2 || !/revision|版本|conflict/i.test(e.message)) throw e; }
    }
  }
}
