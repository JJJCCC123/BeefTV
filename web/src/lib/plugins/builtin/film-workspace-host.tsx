import * as React from "react";
import { Alert } from "antd";
import { useNavigate, useSearchParams } from "react-router";
import { PageHeader } from "@/components/layout/workspace-page";
import { EditorStoreProvider, useEditorStoreContext } from "@/components/editor/editor-context";
import { openLocalCanvasProjectFromBackend } from "@/services/local-workspace-repository";
import { registerDesktopUpdatePreparation } from "@/services/desktop-update-preparation";
import { listGenerationTasks, waitForGenerationTask } from "@/services/api/task-center";
import { createTimelineTranscriptionTask } from "@/services/api/timeline-tasks";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { filmWorkspaceUIHost } from "./film-workspace-ui";
import { filmWorkbenchHost } from "./film-workbench-host";
import { createFilmEditorStore, flushFilmEditor } from "./film-workspace-session";
import { filmWorkspaceSubmissionHost } from "./film-workspace-submission";
import { filmWorkspaceDeliveryHost } from "./film-workspace-delivery";
import { FilmCanvasPicker } from "./film-workspace-picker";
import { createFilmWorkspace } from "../../../../../plugin-packages/beeftv-plugin-film-workbench/workspace.js";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { TimelineTranscriptionResult } from "@/services/api/timeline-tasks";
import "../../../../../plugin-packages/beeftv-plugin-film-workbench/workspace.css";

const Workspace = createFilmWorkspace({ React, ...filmWorkbenchHost, ...filmWorkspaceUIHost, ...filmWorkspaceSubmissionHost, ...filmWorkspaceDeliveryHost, PageHeader,
    useTimeline: useEditorStoreContext,
    flushStore: flushFilmEditor,
    uploadAudio: filmWorkbenchHost.uploadMusic,
    refreshCanvas: openLocalCanvasProjectFromBackend,
    listTasks: async (canvasId: string, signal: AbortSignal) => {
        const [active, recent] = await Promise.all([
            listGenerationTasks(100, { projectId: canvasId, activeOnly: true, allActive: true }, undefined, signal),
            listGenerationTasks(20, { projectId: canvasId }, undefined, signal),
        ]);
        return [...new Map([...active, ...recent].filter(task => task.type === "timeline_render").map(task => [task.id, task])).values()];
    },
    transcribe: async (canvasId: string, storageKey: string, signal: AbortSignal) => {
        const task = await createTimelineTranscriptionTask({ projectId: canvasId,
            resourceId: resourceIdFromStorageKey(storageKey), clientOperationId: `film-subtitles-${crypto.randomUUID()}` }, { signal });
        const completed = await waitForGenerationTask(task.id, { signal, intervalMs: 2000, timeoutMs: 25 * 60 * 1000 });
        const result = JSON.parse(completed.resultJson || "{}") as TimelineTranscriptionResult;
        if (!Array.isArray(result.segments)) throw new Error("字幕任务没有返回可读取的识别结果");
        return result.segments;
    },
});

function CanvasEditingSession({ canvas, onChoose, onOpenCanvas }: {
    canvas: CanvasProject; onChoose: (id: string) => Promise<void>; onOpenCanvas: () => Promise<void>;
}) {
    const store = React.useMemo(() => createFilmEditorStore(canvas.id, canvas.timeline), [canvas.id]);
    React.useEffect(() => {
        const flush = () => flushFilmEditor(store);
        const unregister = registerDesktopUpdatePreparation(flush, () => store.getState().hasActiveSave());
        return () => { void flush().catch(error => console.error("剪辑稿保存失败", error)); unregister(); };
    }, [store]);
    return <EditorStoreProvider store={store} host={{ projectId: canvas.id, assets: [], refreshAssets: async () => [] }}>
        <Workspace canvas={canvas} store={store} onBack={async () => {}} onOpenCanvas={onOpenCanvas}
            canvasPicker={<FilmCanvasPicker value={canvas.id} title={canvas.canvasTitle || canvas.title}
                onChange={async id => { await flushFilmEditor(store); await onChoose(id); }} />} />
    </EditorStoreProvider>;
}

export function FilmWorkspacePage() {
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();
    const canvasId = params.get("canvas") || "";
    const [canvas, setCanvas] = React.useState<CanvasProject | null>(null);
    const [error, setError] = React.useState("");
    const [loading, setLoading] = React.useState(true);
    React.useEffect(() => {
        if (!canvasId) { setCanvas(null); return; }
        let disposed = false;
        setLoading(true); setError(""); setCanvas(null);
        void openLocalCanvasProjectFromBackend(canvasId).then(value => {
            if (!disposed) { if (!value) setError("画布已不存在，请重新选择"); setCanvas(value); setLoading(false); }
        }).catch(cause => { if (!disposed) { setError(cause.message); setLoading(false); } });
        return () => { disposed = true; };
    }, [canvasId]);
    const choose = React.useCallback(async (id: string) => { setParams({ canvas: id }, { replace: !canvasId }); }, [setParams, canvasId]);
    if (canvas && canvas.id === canvasId) return <CanvasEditingSession key={canvas.id} canvas={canvas}
        onChoose={choose} onOpenCanvas={async () => navigate(`/canvas/${encodeURIComponent(canvas.id)}`)} />;
    return <main className="film-workspace">
        <PageHeader title="剪辑导出" meta={<FilmCanvasPicker value={canvasId} onChange={choose} />} />
        {error ? <Alert type="error" title={error} /> : null}
        <section className="film-empty" aria-busy={Boolean(canvasId && loading)} aria-label="生成分镜来源">
            <p role="status">{canvasId && loading ? "正在读取画布…" : "选择画布，查看生成分镜或配置导出"}</p>
        </section>
    </main>;
}
