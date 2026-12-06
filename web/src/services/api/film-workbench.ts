import { compactApiParams, http } from "./request";
import type { CanvasLibrarySummary } from "./workspace-data";

export type EditingCanvasPage = { projects: CanvasLibrarySummary[]; hasMore: boolean; total: number };

export function listEditingCanvases(query: string, page: number, signal: AbortSignal) {
    return http.get<EditingCanvasPage>("/canvas-projects", {
        params: compactApiParams({ q: query, page, pageSize: 12, sort: "updated" }), signal,
    });
}
