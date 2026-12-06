import { useEffect, useState } from "react";
import { localChatAPI, type CanvasChatPage } from "@/services/api/codex-chat";
import { readCanvasPreview } from "@/services/api/canvas-previews";
import { listCanvasLibraryFolders, type CanvasLibraryFolderRecord } from "@/services/api/workspace-data";
import { folderFlowsAPI, type FolderFlowSummary } from "@/services/api/folder-flows";
import { monitorNodeState } from "@/lib/canvas/canvas-monitor-preview";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

export type CanvasPreviewRead = { project?: CanvasProject; error?: string; revision?: number; updatedAt?: string };
export const canvasOverviewPageSize = 2;
export type CanvasOverviewLocation = { query: string; folderId: string; page: number };

export function useCanvasOverview(query: string, folderId: string, page: number, retry: number) {
    const [data, setData] = useState<CanvasChatPage>();
    const [previews, setPreviews] = useState<Record<string, CanvasPreviewRead>>({});
    const [folders, setFolders] = useState<CanvasLibraryFolderRecord[]>([]);
    const [flows, setFlows] = useState<FolderFlowSummary[]>([]);
    const [error, setError] = useState("");
    const [folderError, setFolderError] = useState("");
    const [flowError, setFlowError] = useState("");
    const [loading, setLoading] = useState(true);
    useEffect(() => {
        const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
        let cache: Record<string, CanvasPreviewRead> = {};
        setData(undefined); setPreviews({}); setError(""); setLoading(true);
        const read = async () => {
            let busy = false;
            try {
                const value = await localChatAPI("codex").canvases(query, page, controller.signal, { folderId, pageSize: canvasOverviewPageSize });
                if (controller.signal.aborted) return;
                setData(value); setError(""); setLoading(false);
                const next: Record<string, CanvasPreviewRead> = {};
                await Promise.all(value.items.map(async item => {
                    const prior = cache[item.canvasId];
                    if (prior?.project && prior.revision === item.revision && prior.updatedAt === item.updatedAt && !prior.error) {
                        next[item.canvasId] = prior; return;
                    }
                    try {
                        const project = await readCanvasPreview(item.canvasId, controller.signal);
                        next[item.canvasId] = { project, revision: item.revision, updatedAt: item.updatedAt };
                    } catch (cause) {
                        next[item.canvasId] = { ...prior, error: cause instanceof Error ? cause.message : "画布预览读取失败" };
                    }
                }));
                if (controller.signal.aborted) return;
                cache = next; setPreviews(next);
                busy = value.items.some(item => item.busy) || value.items.some(item => next[item.canvasId]?.project?.nodes.some(node => monitorNodeState(node) === "running"));
            } catch (cause) {
                if (!controller.signal.aborted) { setError(cause instanceof Error ? cause.message : "读取画布总览失败"); setLoading(false); }
            }
            if (!controller.signal.aborted) timer = setTimeout(() => void read(), busy ? 1500 : 4000);
        };
        const debounce = setTimeout(() => void read(), 180);
        return () => { controller.abort(); clearTimeout(timer); clearTimeout(debounce); };
    }, [query, folderId, page, retry]);
    useEffect(() => {
        const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
        const read = async () => {
            const values = await Promise.allSettled([listCanvasLibraryFolders({ signal: controller.signal }), folderFlowsAPI.list(controller.signal)]);
            if (controller.signal.aborted) return;
            const [catalog, plans] = values;
            if (catalog.status === "fulfilled") { setFolders(catalog.value.folders); setFolderError(""); }
            else setFolderError(catalog.reason instanceof Error ? catalog.reason.message : "读取分类失败");
            if (plans.status === "fulfilled") { setFlows(plans.value); setFlowError(""); }
            else setFlowError(plans.reason instanceof Error ? plans.reason.message : "读取制作计划失败");
            timer = setTimeout(() => void read(), 4000);
        };
        void read(); return () => { controller.abort(); clearTimeout(timer); };
    }, [retry]);
    return { data, previews, folders, flows, error, folderError, flowError, loading };
}
