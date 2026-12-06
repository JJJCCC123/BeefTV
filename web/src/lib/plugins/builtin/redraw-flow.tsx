import * as React from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as icons from "lucide-react";
import { useNavigate } from "react-router";
import { contributeSlot } from "../slot-registry";
import type { CanvasToolContext } from "../plugin-types";
import type { CanvasNodeData } from "@/types/canvas";
import { AppModal } from "@/components/ui/product/app-modal";
import { useCanvasNodeActions } from "@/components/canvas/canvas-node-action-context";
import { useCanvasToolbarPanel } from "@/components/canvas/canvas-toolbar-panel-context";
import { http } from "@/services/api/request";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { refreshLocalCanvasProjectIfChanged, syncLocalCanvasProjectToBackend } from "@/services/local-workspace-repository";
import { workflowBinding, reconcileRun } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/model.mjs";
import { createRedrawFlowView } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/view.jsx";
import { startRedrawDeliveryObserver } from "./redraw-flow-delivery";
import { subscribeRedrawVideoModel, subscribeRedrawVideoSettings, type VideoSettingsRequest } from "./redraw-video-settings-request";
import { ownsWorkflowVideo } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/video-mode.mjs";
import { modelOptionName, resolveModelChannel, useConfigStore } from "@/stores/use-config-store";
import { videoMode } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/video-mode.mjs";
import { laoliModeForCanvas } from "../../../../../plugin-packages/beeftv-plugin-laoli-flow/modes.mjs";
import { redrawFlowPath as path, submitRedrawFlow } from "./redraw-flow-api";
import "../../../../../plugin-packages/beeftv-plugin-redraw-flow/style.css";

const RedrawFlowView = createRedrawFlowView(React, icons);
type InlineMode = { label: string; switchMode?: () => void; notices?: React.ReactNode };

export function RedrawFlowModePreview({ mode, busy, error, load }: { mode: InlineMode; busy: boolean; error: string; load: () => void }) {
    return <RedrawFlowView canvas={{ nodes: [], connections: [] }} inline preview modeLabel={mode.label}
        onSwitchMode={mode.switchMode} busy={busy} error={error} load={load} Modal={AppModal} />;
}

export function RedrawFlowHost({ canvasId, document: live, mode, view, label, initialOpen }: CanvasToolContext & { mode?: InlineMode; view?: typeof RedrawFlowView; label?: string; initialOpen?: boolean }) {
    const actions = useCanvasNodeActions();
    const { openPanel } = useCanvasToolbarPanel();
    const navigate = useNavigate();
    const config = useConfigStore(state => state.config);
    const [videoSettingsRequest, setVideoSettingsRequest] = useState<VideoSettingsRequest>();
    const [busyCanvas, setBusyCanvas] = useState<string>(), [error, setError] = useState("");
    const [pollError, setPollError] = useState("");
    const locked = useRef(new Set<string>());
    const [runtime, setRuntime] = useState<{ running?: boolean; stopping?: boolean; error?: string }>({});
    const [directoryInfo, setDirectoryInfo] = useState<{ canvasId: string; directory: string; count: number }>();
    const current = useRef(canvasId); current.current = canvasId;
    const currentDocument = useRef(live); currentDocument.current = live;
    useEffect(() => { startRedrawDeliveryObserver(); }, []);
    useEffect(() => canvasId ? subscribeRedrawVideoSettings(canvasId, setVideoSettingsRequest) : undefined, [canvasId]);
    useEffect(() => canvasId ? subscribeRedrawVideoModel(canvasId, request => {
        if (!currentDocument.current || !ownsWorkflowVideo(currentDocument.current, request.nodeId)) return false;
        void perform({ action: "configure", kind: "video", value: { model: request.model } });
        return true;
    }) : undefined, [canvasId]);
    useEffect(() => {
        setError(""); setPollError(""); setRuntime({});
        if (!canvasId) return;
        let closed = false, wasRunning = true, timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            try {
                const result = await http.get<{ running: boolean; stopping?: boolean; error?: string }>(path(canvasId));
                if (!closed) { setRuntime(result); setPollError(""); }
                if ((result.running || wasRunning) && !closed) await refreshLocalCanvasProjectIfChanged(canvasId);
                wasRunning = result.running;
            } catch (cause) { if (!closed) setPollError(`状态更新暂时失败，将自动重连：${(cause as Error).message}`); }
            if (!closed) timer = setTimeout(poll, 3000);
        };
        void poll(); return () => { closed = true; clearTimeout(timer); };
    }, [canvasId]);
    if (!canvasId || !live) return null;
    const perform = async (input: Record<string, unknown>, formOnly = false) => {
        if (locked.current.has(canvasId)) return false;
        locked.current.add(canvasId); setBusyCanvas(canvasId); setError("");
        const target = canvasId;
        try {
            await syncLocalCanvasProjectToBackend(target);
            const result = await submitRedrawFlow(target, input);
            await refreshLocalCanvasProjectIfChanged(target);
            if (current.current === target) setRuntime(result);
            if (result.result?.directory && result.result.count !== undefined && current.current === target) setDirectoryInfo({ canvasId: target, directory: result.result.directory, count: result.result.count });
            return result;
        } catch (cause) {
            if (formOnly) throw cause;
            if (current.current === target) setError((cause as Error).message);
            return false;
        }
        finally { locked.current.delete(target); setBusyCanvas(old => old === target ? undefined : old); }
    };
    let run, binding: { controller: CanvasNodeData; stages: Record<string, CanvasNodeData> } | null = null;
    try { binding = workflowBinding(live); run = binding?.controller.metadata?.pluginData?.redrawRun; } catch { /* The view displays ambiguous bindings. */ }
    const model = binding?.stages.video?.metadata?.model;
    const channel = model && !model.startsWith("app-h3::") ? resolveModelChannel(config, model) : undefined;
    const protocol = channel?.modelProfiles?.find(item => item.model === modelOptionName(model || ""))?.protocol || channel?.interfaceType;
    run = reconcileRun(run, runtime);
    const FlowView = view || RedrawFlowView;
    return <FlowView key={canvasId} canvas={live} run={run} inline={Boolean(mode)} modeLabel={mode?.label || label} onSwitchMode={mode?.switchMode} initialOpen={initialOpen}
        modeNotices={mode?.notices}
        dockHidden={!mode && openPanel === "laoli-entry"} stopping={Boolean(runtime.stopping)} error={error || runtime.error || pollError} busy={busyCanvas === canvasId || Boolean(runtime.running)} settingsBusy={busyCanvas === canvasId} Modal={AppModal}
        load={() => perform({ action: "load" })}
        execute={(stage?: string, value?: unknown) => perform({ action: "run", ...(stage ? { stage } : {}), ...(value ? { value } : {}) })}
        executeLane={() => perform({ action: "run", kind: "assets" })}
        stop={async () => {
            try {
                await http.post(`${path(canvasId)}/stop`, {});
                if (current.current === canvasId) setRuntime(old => ({ ...old, stopping: true }));
            }
            catch (cause) { if (current.current === canvasId) setError((cause as Error).message); }
        }}
        focus={(id: string) => actions.focusNode?.(id)}
        renderPanel={(children: React.ReactNode) => createPortal(children, document.body)}
        sourceCount={directoryInfo?.canvasId === canvasId && directoryInfo.directory === live.sourceDirectory ? directoryInfo.count : undefined}
        addReference={async (kind: string) => {
            if (!actions.openMediaImport) throw new Error("当前画布无法打开添加素材窗口");
            actions.openMediaImport({ kind: kind === "characters" ? "image" : "audio", onImported: async nodeIds => {
                if (current.current !== canvasId) return;
                const result = await perform({ action: "configure", kind: "attach-references", value: { kind, nodeIds } }, true);
                if (!result) throw new Error("素材已添加，流程正忙，请在画布连接参考节点后继续。");
                if (current.current === canvasId) actions.focusNode?.(nodeIds[0]);
            } });
        }}
        enableAction={() => perform({ action: "configure", kind: "action" })}
        configure={(kind: string, value: unknown) => perform({ action: "configure", kind, value }, true)}
        videoRoute={{ mode: videoMode(model, protocol), channel: channel?.name }} videoSettingsRequest={videoSettingsRequest?.canvasId === canvasId ? videoSettingsRequest : undefined}
        videoOptions={async () => {
            const result = await http.post<{ result?: unknown }>(path(canvasId), { action: "video-options", operationId: crypto.randomUUID() }, { timeout: 40_000 });
            if (!result.result) throw new Error("未能读取视频通道，请重新读取");
            return result.result;
        }}
        h3Options={async () => {
            const result = await http.post<{ result?: unknown }>(path(canvasId), { action: "h3-options", operationId: crypto.randomUUID() }, { timeout: 40_000 });
            if (!result.result) throw new Error("CLI 未返回实时工作流，请检查客户端连接");
            return result.result;
        }}
        chooseDirectory={async () => {
            const choose = getDesktopAppBinding()?.ChooseCanvasSourceDirectory;
            if (!choose) throw new Error("当前客户端缺少目录选择接口，请更新客户端；也可直接粘贴文件夹路径。");
            return choose();
        }}
        openEditor={() => navigate(`/p/local-film-workbench?canvas=${encodeURIComponent(canvasId)}`)}/>;
}

const releaseRedrawFlow = contributeSlot("local-redraw-flow", "canvas.toolbar.main", {
    id: "redraw-flow", label: "爆款转绘", order: 2000,
    render: (ctx: CanvasToolContext) => ctx.canvasId && !laoliModeForCanvas(ctx.canvasId)
        ? <RedrawFlowHost {...ctx} /> : null,
});
const releaseVideoExecutor = contributeSlot("local-redraw-flow", "canvas.nodeExecutor", {
    id: "h3-video",
    execute: async ({ canvasId, node, signal }) => {
        signal.throwIfAborted();
        await syncLocalCanvasProjectToBackend(canvasId);
        const current = await http.get<{ running: boolean }>(path(canvasId), { signal });
        if (!current.running) await http.post(path(canvasId), { action: "run", stage: "video", value: { nodeId: node.id }, operationId: crypto.randomUUID() }, { signal, timeout: 40_000 });
        await refreshLocalCanvasProjectIfChanged(canvasId);
    },
});
if (import.meta.hot) import.meta.hot.dispose(() => { releaseRedrawFlow(); releaseVideoExecutor(); });
