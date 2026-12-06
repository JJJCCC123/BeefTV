import { compactApiParams, http } from "./request";

export type FolderFlowItem = {
    id: string; canvasId: string; folderIndex: number; round: number; number: number; source: string;
    status: string; stage: string; conversationId?: string; taskIds: string[]; resultResourceId?: string; review?: string; error?: string;
};
export type FolderFlowSummary = { id: string; name: string; status: string; total: number; completed: number; failed: number; current: FolderFlowItem[]; error?: string };
export type FolderFlowPage = { flow: { id: string; name: string; status: string; folders: { canvasId: string; name: string }[]; items: FolderFlowItem[] }; total: number; offset: number; limit: number };
export type FlowCounts = { total: number; running: number; pending: number; completed: number; failed: number };
export type FlowPlan = { id: string; name: string; status: string; error?: string };
export type FlowFolder = FlowCounts & { flowId: string; flowName: string; flowStatus: string; canvasId: string; folderIndex: number; name: string; rounds: number; perRound: number; current: FolderFlowItem | null };
export type FlowEntry = { flowId: string; flowName: string; folderName: string; item: FolderFlowItem };
export type FlowDashboard = FlowCounts & { plans: FlowPlan[]; planCount: number; folderCount: number; round: number; rounds: number; rows: FlowFolder[]; rowTotal: number; entries: FlowEntry[]; entryTotal: number };
export type FlowDashboardQuery = { id: string; q: string; onlyErrors: boolean; page: number; kind: "results" | "activity" | "errors"; entryPage: number };
export const folderFlowsAPI = {
    dashboard: ({ page, entryPage, onlyErrors, ...query }: FlowDashboardQuery, signal?: AbortSignal) => http.get<FlowDashboard>("/codex/folder-flows/dashboard", { params: compactApiParams({ ...query, onlyErrors: String(onlyErrors), offset: (page - 1) * 10, limit: 10, entryOffset: (entryPage - 1) * 6 }), signal }),
    list: (signal?: AbortSignal) => http.get<FolderFlowSummary[]>("/codex/folder-flows", { signal }),
    read: (id: string, page: number, signal?: AbortSignal) => http.get<FolderFlowPage>("/codex/folder-flows", { params: compactApiParams({ id, offset: (page - 1) * 20, limit: 20 }), signal }),
    action: (id: string, action: "pause" | "resume" | "continue-item", itemId?: string) => http.post("/codex/folder-flows/action", { id, action, itemId }),
};
