import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { http } from "./request";

/** Read without mounting an editor or writing its document/cache. */
export async function readCanvasPreview(id: string, signal: AbortSignal): Promise<CanvasProject> {
    const { project } = await http.get<{ project: CanvasProject }>(`/canvas-projects/${encodeURIComponent(id)}`, { signal });
    if (project?.id !== id || !Array.isArray(project.nodes) || !Array.isArray(project.connections)) {
        throw new Error("画布内容不可读取，请进入画布检查");
    }
    return project;
}
