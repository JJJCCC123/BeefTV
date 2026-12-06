import * as React from "react";
import { Popover } from "antd";
import { useLocation, useNavigate } from "react-router";
import { useCanvasToolbarPanel } from "@/components/canvas/canvas-toolbar-panel-context";
import type { CanvasToolContext } from "../plugin-types";
import { pluginStorageFor } from "../plugin-storage";
import { contributeSlot } from "../slot-registry";
import { createLaoliEntryView } from "../../../../../plugin-packages/beeftv-plugin-laoli-flow/view.jsx";
import { laoliMode, laoliModeForCanvas } from "../../../../../plugin-packages/beeftv-plugin-laoli-flow/modes.mjs";
import { laoliWorkflowVersion, profileOf, activeStages } from "../../../../../plugin-packages/beeftv-plugin-laoli-flow/profile.mjs";
import { workflowBinding } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/model.mjs";
import { RedrawFlowHost } from "./redraw-flow";
import { AppModal } from "@/components/ui/product/app-modal";
import { createLaoliWorkflowView } from "../../../../../plugin-packages/beeftv-plugin-laoli-flow/workflow-view.jsx";
import { resolveLaoliModeCanvas } from "./laoli-mode-canvas";
import { http } from "@/services/api/request";
import { syncLocalCanvasProjectToBackend, refreshLocalCanvasProjectIfChanged, readLocalCanvasProjectFromBackend } from "@/services/local-workspace-repository";
import { redrawFlowPath, submitRedrawFlow } from "./redraw-flow-api";
import "../../../../../plugin-packages/beeftv-plugin-laoli-flow/style.css";

const storage = pluginStorageFor("local-laoli-flow");
const LaoliEntryView = createLaoliEntryView(React, { Popover });
const LaoliWorkflowView = createLaoliWorkflowView(React);
type LaoliMetadata = { redrawWorkflow?: { version?: number; profile?: string }; laoliStage?: unknown };

function LaoliEntryHost(ctx: CanvasToolContext & { canvasId: string }) {
    const canvasId = ctx.canvasId;
    const { openPanel, setOpenPanel } = useCanvasToolbarPanel();
    const navigate = useNavigate();
    const location = useLocation();
    const currentMode = laoliModeForCanvas(canvasId)?.key;
    const [mode, setMode] = React.useState(currentMode);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState("");
    const request = React.useRef(0);
    const upgraded = React.useRef("");
    const restoreMode = React.useCallback((key?: string) => setMode(currentMode || key), [currentMode]);
    React.useEffect(() => () => { request.current++; }, []);
    React.useEffect(() => {
        if (currentMode && location.state?.openLaoliMode) setOpenPanel("laoli-entry");
    }, [currentMode, location.key, location.state, setOpenPanel]);

    const enter = async (key: string, load: boolean) => {
        const ticket = ++request.current;
        setMode(key); setError("");
        setBusy(true);
        try {
            const target = await resolveLaoliModeCanvas(canvasId, key, load);
            if (target && request.current === ticket && target !== canvasId) navigate(`/canvas/${encodeURIComponent(target)}`, { state: { openLaoliMode: true } });
        } catch (cause) {
            if (request.current === ticket) setError(cause instanceof Error ? cause.message : "模式画布未能打开");
        } finally {
            if (request.current === ticket) setBusy(false);
        }
    };
    const workflowNode = ctx.document?.nodes.find(node => (node.metadata as LaoliMetadata | undefined)?.redrawWorkflow);
    const workflowVersion = (workflowNode?.metadata as LaoliMetadata | undefined)?.redrawWorkflow?.version;
    React.useEffect(() => {
        if (!currentMode || openPanel !== "laoli-entry" || workflowVersion === undefined || workflowVersion >= laoliWorkflowVersion) return;
        const identity = `${canvasId}:${workflowVersion}`;
        if (upgraded.current === identity) return;
        upgraded.current = identity;
        const ticket = ++request.current;
        setBusy(true); setError("");
        void resolveLaoliModeCanvas(canvasId, currentMode, true).catch(cause => {
            if (request.current === ticket) setError(cause instanceof Error ? cause.message : "模式流程未能更新");
        }).finally(() => { if (request.current === ticket) setBusy(false); });
    }, [canvasId, currentMode, openPanel, workflowVersion]);
    const changeOpen = (open: boolean) => {
        setOpenPanel(open ? "laoli-entry" : null);
    };
    const renderMode = (key: string, notices: React.ReactNode) => {
        const profile = laoliMode(key);
        if (!profile) return null;
        const selected = { label: profile.label, notices: <>{notices}{error && <p role="alert">{error}</p>}</> };
        return key === currentMode ? <RedrawFlowHost {...ctx} mode={selected} view={LaoliWorkflowView} />
            : <LaoliWorkflowView key={key} canvas={{ nodes: [], connections: [] }} modeKey={key} modeLabel={selected.label} modeNotices={notices}
                preview busy={busy} error={error} load={() => void enter(key, true)} Modal={AppModal} />;
    };

    return <LaoliEntryView canvasId={canvasId} storage={storage} open={openPanel === "laoli-entry"}
        mode={mode} busy={busy} onRestore={restoreMode} onChoose={(key: string) => void enter(key, false)} renderMode={renderMode} onOpenChange={changeOpen} />;
}

export function LaoliToolbarEntry({ enabled = false, ...ctx }: CanvasToolContext & { enabled?: boolean }) {
    const redrawMode = ctx.document?.nodes.some(node => {
        const workflow = (node.metadata as LaoliMetadata | undefined)?.redrawWorkflow;
        return workflow && workflow.profile !== "laoli";
    });
    if (!ctx.canvasId || redrawMode) return null;
    if (!enabled) return <div className="laoli-entry" data-canvas-no-zoom>
        <button type="button" className="laoli-entry-trigger canvas-floating-dock libtv-main-dock"
            aria-label="老李模式入口" aria-disabled="true" title="Jcw · 暂未开放"><span>Jcw</span></button>
    </div>;
    return <LaoliEntryHost key={ctx.canvasId} {...ctx} canvasId={ctx.canvasId} />;
}

const release = contributeSlot("local-laoli-flow", "canvas.toolbar.main", {
    id: "laoli-entry", label: "老李模式入口", order: 2010,
    render: ctx => <LaoliToolbarEntry {...ctx} />,
});
const releaseExecutor = contributeSlot("local-laoli-flow", "canvas.nodeExecutor", {
    id: "stage", execute: async ({ canvasId, node, signal }) => {
        signal.throwIfAborted();
        await syncLocalCanvasProjectToBackend(canvasId);
        const canvas = await readLocalCanvasProjectFromBackend(canvasId);
        const profile = profileOf(canvas), binding = workflowBinding(canvas) as { stages: Record<string, { id: string }> } | null;
        const stage = (node.metadata as LaoliMetadata | undefined)?.laoliStage;
        if (!profile || laoliModeForCanvas(canvasId)?.key !== profile.mode || typeof stage !== "string"
            || binding?.stages[stage]?.id !== node.id || !activeStages(canvas, profile).some(item => item.key === stage)) throw new Error("此节点不属于当前模式的执行流程");
        const current = await http.get<{ running: boolean }>(redrawFlowPath(canvasId), { signal });
        if (!current.running) await submitRedrawFlow(canvasId, { action: "run", stage });
        await refreshLocalCanvasProjectIfChanged(canvasId);
    },
});
if (import.meta.hot) import.meta.hot.dispose(() => { release(); releaseExecutor(); });
