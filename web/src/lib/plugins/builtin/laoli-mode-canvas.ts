import { canvasWorkspaceProjectId } from "@/lib/canvas/canvas-workspace-project";
import { isNotFoundApiError } from "@/services/local-workspace-hydration";
import {
    beginLocalCanvasProject, openLocalCanvasProject, readLocalCanvasProjectFromBackend,
    refreshLocalCanvasProjectIfChanged, syncLocalCanvasProjectToBackend,
} from "@/services/local-workspace-repository";
import { laoliCanvasId, laoliMode } from "../../../../../plugin-packages/beeftv-plugin-laoli-flow/modes.mjs";
import { laoliWorkflowVersion } from "../../../../../plugin-packages/beeftv-plugin-laoli-flow/profile.mjs";
import { workflowBinding } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/model.mjs";
import { submitRedrawFlow } from "./redraw-flow-api";
import { useConfigStore } from "@/stores/use-config-store";

const pending = new Map<string, Promise<string>>();

async function canvasInGroup(id: string, group: string) {
    try {
        const canvas = await readLocalCanvasProjectFromBackend(id);
        if (canvasWorkspaceProjectId(canvas) !== group) throw new Error("模式画布不属于当前项目");
        return canvas;
    } catch (error) {
        if (!isNotFoundApiError(error)) throw error;
        return null;
    }
}

export async function resolveLaoliModeCanvas(sourceId: string, key: string, load = false): Promise<string | null> {
    const mode = laoliMode(key), source = openLocalCanvasProject(sourceId);
    if (!mode || !source) throw new Error("当前项目尚未打开，请重新打开画布");
    const group = canvasWorkspaceProjectId(source);
    const id = await laoliCanvasId(group, key);
    if (!load) {
        const existing = await canvasInGroup(id, group);
        if (!existing || workflowBinding(existing)?.controller.metadata?.redrawWorkflow?.profile !== 'laoli') return null;
        if ((workflowBinding(existing)!.controller.metadata!.redrawWorkflow!.version || 0) >= laoliWorkflowVersion) return id;
    }
    const inflight = pending.get(id);
    if (inflight) return inflight;
    const creation = (async () => {
        const existing = await canvasInGroup(id, group);
        if (existing && (workflowBinding(existing)?.controller.metadata?.redrawWorkflow?.version || 0) >= laoliWorkflowVersion) {
            await refreshLocalCanvasProjectIfChanged(id);
            return id;
        }
        if (!existing) {
            const local = openLocalCanvasProject(id);
            if (!local) await beginLocalCanvasProject(mode.label, source.projectId, undefined, group, id).saved;
            else if (canvasWorkspaceProjectId(local) === group && (local.revision ?? 0) === 0) await syncLocalCanvasProjectToBackend(id);
            else throw new Error("模式画布在工作区中已不可用，请重新打开项目");
        }
        if (existing && openLocalCanvasProject(id)) await syncLocalCanvasProjectToBackend(id);
        const config = useConfigStore.getState().config;
        await submitRedrawFlow(id, { action: "load", kind: "laoli", value: { mode: key,
            models: { text: config.textModel, image: config.imageModel, video: config.videoModel } } });
        await refreshLocalCanvasProjectIfChanged(id);
        return id;
    })();
    pending.set(id, creation);
    try { return await creation; }
    finally { pending.delete(id); }
}
