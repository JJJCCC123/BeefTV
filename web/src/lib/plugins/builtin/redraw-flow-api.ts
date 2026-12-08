import { http } from "@/services/api/request";

export const redrawFlowPath = (id: string) => `/plugins/redraw-flow/${encodeURIComponent(id)}`;
type RedrawFlowResponse = {
    running: boolean;
    result?: { nodeId?: string; directory?: string; count?: number };
};

export function submitRedrawFlow(id: string, input: Record<string, unknown>, signal?: AbortSignal) {
    return http.post<RedrawFlowResponse>(redrawFlowPath(id), { ...input, operationId: crypto.randomUUID() }, { signal, timeout: 40_000 });
}
