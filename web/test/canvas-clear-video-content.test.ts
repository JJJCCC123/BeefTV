import { expect, test } from "bun:test";

import { clearCanvasVideoContent } from "@/lib/canvas/canvas-clear-video-content";
import { canCanvasNodeAcceptGenerationTask, canCanvasNodeEnterGenerationBind } from "@/lib/canvas/canvas-generation-task-identity";
import { resetGenerationTaskMetadata } from "@/lib/canvas/canvas-project-generation-metadata";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function videoNode(): CanvasNodeData {
    return {
        id: "video-1",
        type: CanvasNodeType.Video,
        title: "镜头 1",
        position: { x: 12, y: 24 },
        width: 320,
        height: 180,
        metadata: {
            content: "/api/resources/video/file",
            storageKey: "resource:video",
            assetId: "asset-video",
            previewContent: "poster",
            videoPreview: { content: "poster", storageKey: "resource:poster" },
            durationMs: 3000,
            prompt: "保留这段提示词",
            composerContent: "保留这段配置",
            model: "gpt-video",
            taskId: "old-task",
            taskClientOperationId: "old-operation",
            status: "success",
            subtitleEntries: [{ start: 0, end: 1, text: "旧字幕" }],
        },
    };
}

test("清除视频内容保留节点配置并解除旧输出绑定", () => {
    const original = videoNode();
    const cleared = clearCanvasVideoContent(original);

    expect(cleared.id).toBe(original.id);
    expect(cleared.position).toEqual(original.position);
    expect(cleared.width).toBe(original.width);
    expect(cleared.metadata).toMatchObject({
        prompt: "保留这段提示词",
        composerContent: "保留这段配置",
        model: "gpt-video",
        status: "idle",
        nodeRole: "generator",
        generationDetached: true,
    });
    for (const key of ["content", "storageKey", "assetId", "previewContent", "videoPreview", "durationMs", "taskId", "taskClientOperationId", "subtitleEntries"]) {
        expect(Object.hasOwn(cleared.metadata!, key)).toBe(false);
    }
});

test("清除后旧任务即使按节点 ID 回放也不能重新写回", () => {
    const cleared = clearCanvasVideoContent(videoNode());
    expect(canCanvasNodeAcceptGenerationTask(cleared, { id: "old-task", clientOperationId: "old-operation", status: "succeeded" })).toBe(false);
    expect(canCanvasNodeEnterGenerationBind({ ...cleared, metadata: { ...cleared.metadata, taskId: "old-task" } }, { id: "old-task" })).toBe(false);
});

test("重新生成会解除清除标记并只接受新任务", () => {
    const cleared = clearCanvasVideoContent(videoNode());
    const restarted = { ...cleared, metadata: {
        ...resetGenerationTaskMetadata(cleared.metadata, "loading"),
        taskClientOperationId: "new-operation",
    } };
    expect(restarted.metadata.generationDetached).toBeUndefined();
    expect(canCanvasNodeAcceptGenerationTask(restarted, { id: "old-task", clientOperationId: "old-operation" })).toBe(false);
    expect(canCanvasNodeAcceptGenerationTask(restarted, { id: "new-task", clientOperationId: "new-operation" })).toBe(true);
});
