import { ownedResourceStorageKey, getResource, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import { createTimelineRenderTask } from "@/services/api/timeline-tasks";
import { queryGenerationTask, findGenerationTaskByOperation, isActiveGenerationTask, type GenerationTask } from "@/services/api/task-center";
import { parseBackendGenerationResult } from "@/services/api/generation-task";
import { resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { downloadOwnedOrBrowserMedia } from "@/services/desktop-media-save";
import type { CanvasNodeData } from "@/types/canvas";

export const filmWorkbenchHost = {
    resourceKey: (node: CanvasNodeData) => ownedResourceStorageKey(node.metadata?.storageKey, node.metadata?.content),
    resource: (key: string, signal: AbortSignal) => getResource(resourceIdFromStorageKey(key), { signal }),
    resolveURL: (key: string, _signal: AbortSignal) => resolveMediaUrl(key, "", { renderable: true }),
    render: createTimelineRenderTask,
    findTask: findGenerationTaskByOperation,
    getTask: (id: string, signal: AbortSignal) => queryGenerationTask(id, { signal }),
    isActive: isActiveGenerationTask,
    taskOutput: async (task: GenerationTask, signal: AbortSignal) => {
        const video = parseBackendGenerationResult(task).video;
        const key = video?.storageKey;
        if (!key) throw new Error("合成任务尚未返回可读取的成片");
        const resource = await getResource(resourceIdFromStorageKey(key), { signal });
        return { storageKey: key, durationMs: resource.durationMs, width: resource.width, height: resource.height };
    },
    saveOutput: async (output: { storageKey: string; fileName: string }) => {
        return downloadOwnedOrBrowserMedia({ fileName: `${output.fileName}.mp4`, resourceId: resourceIdFromStorageKey(output.storageKey) });
    },
    uploadMusic: async (file: File) => {
        const uploaded = await uploadMediaFile(file, "film-music");
        const id = resourceIdFromStorageKey(uploaded.storageKey);
        if (!id) throw new Error("背景音乐尚未保存到工作区");
        const resource = await getResource(id);
        if (!resource.durationMs) throw new Error("背景音乐缺少真实时长");
        return { storageKey: resourceStorageKey(resource.id), name: file.name, durationMs: resource.durationMs };
    },
};
