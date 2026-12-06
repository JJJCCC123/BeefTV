import { ApiError, http } from "@/services/api/request";
import { readLocalCanvasProjectFromBackend, refreshLocalCanvasProjectIfChanged } from "@/services/local-workspace-repository";
import { patchCanvasDocument } from "@/services/api/operations";
import { createTimelineRenderTask, createTimelineTranscriptionTask, type TimelineTranscriptionResult } from "@/services/api/timeline-tasks";
import { waitForGenerationTask, findGenerationTaskByOperation } from "@/services/api/task-center";
import { getResource, resourceIdFromStorageKey } from "@/services/api/resources";
import { filmWorkbenchHost } from "./film-workbench-host";
import { filmWorkspaceSubmissionHost as preferences } from "./film-workspace-submission";
import { filmWorkspaceDeliveryHost as delivery } from "./film-workspace-delivery";
import { workflowBinding } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/model.mjs";
import { deliverCanvas } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/delivery.mjs";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { TimelineProject, TimelineClip } from "@/types/timeline";

let observing = false;
const active = new Set<string>();
// This application observer outlives individual canvas/editor routes.
export function startRedrawDeliveryObserver() {
    if (observing || typeof window === "undefined") return;
    observing = true;
    const tick = async () => {
        try {
            const result = await http.get<{ canvasIds: string[] }>("/plugins/redraw-flow");
            for (const id of result.canvasIds) if (!active.has(id)) {
                active.add(id);
                const run = () => deliverCanvas(id, host);
                const pending = navigator.locks ? navigator.locks.request(`redraw-delivery:${id}`, { ifAvailable: true }, lock => lock ? run() : undefined) : run();
                void pending.catch(() => { /* The original receipt remains available after reconnection. */ }).finally(() => active.delete(id));
            }
        } catch { /* Backend unavailable: keep the existing waiting receipt. */ }
        finally { setTimeout(tick, 3000); }
    };
    void tick();
}

async function assertCurrent(canvasId: string, executionId: string) {
    const canvas = await readLocalCanvasProjectFromBackend(canvasId);
    if (workflowBinding(canvas)?.controller.metadata.redrawWorkflow.executionId !== executionId) throw new Error("原片已变化，停止旧成片回填");
    return canvas;
}

async function updateDelivery(canvasId: string, executionId: string, value: Record<string, unknown>) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const canvas = await assertCurrent(canvasId, executionId);
        const binding = workflowBinding(canvas);
        if (!binding) throw new Error("画布流程绑定已移除");
        const controller = binding.controller;
        const next = { ...controller, metadata: { ...controller.metadata, pluginData: { ...controller.metadata.pluginData,
            redrawDelivery: { ...controller.metadata.pluginData?.redrawDelivery, ...value } } } };
        try {
            await patchCanvasDocument({ canvasId, baseRevision: canvas.revision || 0, operationId: crypto.randomUUID(),
                expectedNodes: { [controller.id]: controller }, upsertNodes: [next] });
            await refreshLocalCanvasProjectIfChanged(canvasId);
            return;
        } catch (error) {
            if (attempt === 2 || !(error instanceof ApiError) || !["revision_conflict", "project_revision_conflict", "stale_revision"].includes(error.reason || "")) throw error;
        }
    }
}

const host = {
    read: readLocalCanvasProjectFromBackend,
    assertCurrent, update: updateDelivery,
    loadDirectory: delivery.loadDirectory,
    resourceKey: filmWorkbenchHost.resourceKey,
    resource: (key: string) => getResource(resourceIdFromStorageKey(key)),
    transcribe: async (canvasId: string, clip: TimelineClip, signal: AbortSignal) => {
        const id = resourceIdFromStorageKey(clip.directMedia?.storageKey || "");
        const task = await createTimelineTranscriptionTask({ projectId: canvasId, resourceId: id, clientOperationId: `redraw-subtitles-${id}` });
        const result = await waitForGenerationTask(task.id, { signal, intervalMs: 2500, timeoutMs: 30 * 60 * 1000 });
        return JSON.parse(result.resultJson || "{}") as TimelineTranscriptionResult;
    },
    saveTimeline: async (canvas: CanvasProject, timeline: TimelineProject, executionId: string) => {
        await assertCurrent(canvas.id, executionId);
        await patchCanvasDocument({ canvasId: canvas.id, baseRevision: canvas.revision || 0, operationId: crypto.randomUUID(),
            fields: { timeline }, expectedFields: { timeline: canvas.timeline ?? null } });
    },
    loadPreferences: preferences.loadFilmPreference,
    savePreferences: preferences.saveFilmPreference,
    defaultPublicationModel: delivery.defaultPublicationModel,
    generatePublication: delivery.generatePublication,
    publicationText: delivery.publicationText,
    findTask: findGenerationTaskByOperation,
    savePublicationText: delivery.savePublicationText,
    saveIntent: preferences.saveRenderIntent,
    render: async (canvasId: string, timeline: TimelineProject, operationId: string, signal: AbortSignal) => {
        const existing = await findGenerationTaskByOperation(operationId, canvasId, signal);
        return existing || createTimelineRenderTask({ projectId: canvasId, timeline, clientOperationId: operationId });
    },
    renderOutput: async (taskId: string, signal: AbortSignal) => {
        const result = await waitForGenerationTask(taskId, { signal, intervalMs: 2500, timeoutMs: 60 * 60 * 1000 });
        return filmWorkbenchHost.taskOutput(result, signal);
    },
    saveToDirectory: delivery.saveToDirectory,
    cover: async (input: Parameters<typeof delivery.generateCover>[0] & { coverKey?: string }, signal: AbortSignal) => {
        const previous = await preferences.loadCoverIntent(input.canvasId);
        const reuse = previous?.sourceKey === input.sourceKey && previous.coverKey === input.coverKey;
        const operationId = reuse ? previous.operationId : input.operationId;
        if (!reuse) await preferences.saveCoverIntent(input.canvasId, { sourceKey: input.sourceKey, operationId, coverKey: input.coverKey });
        let task = await findGenerationTaskByOperation(operationId, input.canvasId, signal);
        if (!task && reuse) throw new Error("封面提交结果尚未确认，请查询原任务，不会重复提交");
        if (!task) {
            task = await delivery.generateCover({ ...input, operationId }, signal);
        }
        await delivery.waitCover(task.id, signal);
        return delivery.coverOutput(task.id, signal);
    },
};
