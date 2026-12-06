import * as React from "react";
import { createRoot } from "react-dom/client";
import { App, ConfigProvider, theme } from "antd";
import { AppModal } from "../../src/components/ui/product/app-modal";
import { createFilmWorkbench } from "../../../plugin-packages/beeftv-plugin-film-workbench/workbench.js";
import { useCanvasKeyboard } from "../../src/pages/canvas/use-canvas-keyboard";
import { createCanvasPageUiStore } from "../../src/stores/canvas/use-canvas-page-ui-store";
import type { CanvasNodeData } from "../../src/types/canvas";

const noop = () => {};
const pageUi = createCanvasPageUiStore();
const regular: CanvasNodeData = { id: "ordinary", type: "video", title: "普通视频", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { prompt: "保留原提示词", model: "chosen-model", content: "", seconds: "5" } };
const fixture = { complete: false, submitCount: 0, deleted: 0, payload: null as unknown };
const Plugin = createFilmWorkbench({
    React, Modal: AppModal,
    resourceKey: (node: CanvasNodeData) => node.metadata?.storageKey || "",
    resource: async () => ({ status: "ready", width: 640, height: 360, durationMs: 700 }),
    resolveURL: async () => "",
    render: async (payload: unknown) => { fixture.submitCount++; fixture.payload = payload; return { id: "render-1", status: "queued", progress: 0 }; },
    getTask: async () => fixture.complete ? { id: "render-1", status: "succeeded", progress: 100 } : { id: "render-1", status: "running", progress: 30, stage: "正在渲染" },
    findTask: async () => ({ id: "render-1", status: "queued" }),
    taskOutput: async () => ({ storageKey: "resource:final", durationMs: 2100, width: 640, height: 360 }),
    isActive: (task: { status: string }) => task.status === "running" || task.status === "queued",
    saveOutput: async () => {}, uploadMusic: async () => ({ storageKey: "resource:music", name: "音乐.wav", durationMs: 500 }),
}).component;
const globals = window as unknown as { __film: typeof fixture & { data?: unknown; regular?: CanvasNodeData } };
globals.__film = fixture;

function Harness() {
    const [data, setData] = React.useState<Record<string, any>>(() => JSON.parse(localStorage.getItem("film-node-data") || "{}"));
    const [ready, setReady] = React.useState(false), [show, setShow] = React.useState(true), [deletions, setDeletions] = React.useState(0);
    const selected = React.useRef(new Set([regular.id])), nodes = React.useRef([regular]);
    const clearNodes = () => { fixture.deleted++; setDeletions(value => value + 1); };
    useCanvasKeyboard({ pageUi, projectId: "fixture", nodesRef: nodes, selectedNodeIdsRef: selected, selectedConnectionId: null,
        setShortcutRequestNonce: noop, setInfoNodeId: noop, setCropNodeId: noop, setMaskEditNodeId: noop, setAnnotationNodeId: noop,
        saveCanvasProject: noop, zoomToActualSize: noop, fitCanvasContent: noop, fitCanvasSelection: noop, undoCanvas: noop, redoCanvas: noop,
        cancelSelectionBox: noop, copySelectedNodes: noop, pasteCopiedNodes: () => false, restoreCopiedNodesFromText: () => false,
        shouldPreferCopiedNodes: () => false, pasteSystemClipboard: () => false, deleteNodes: clearNodes, deleteConnection: noop, deselectCanvas: noop,
        zoomCanvasIn: noop, zoomCanvasOut: noop, autoArrangeCanvasNodes: noop, focusMode: false, exitFocusMode: noop, toggleFocusMode: noop, onOpenSearch: noop, beginBatchConnection: noop });
    const updateData = (patch: object) => setData(current => { const next = { ...current, ...patch }; localStorage.setItem("film-node-data", JSON.stringify(next)); return next; });
    globals.__film.data = data; globals.__film.regular = regular;
    const inputs = [["4b", 4, 2], ["1", 1, 1], ["4a", 4, 1]].map(([id, number, part]) => ({ id: String(id), title: `视频 ${id}`, type: "video", metadata: {
        storageKey: ready ? `resource:${id}` : "", videoSegmentPlan: { sourceVideoNumber: number, subsegmentIndex: part, videoLabel: id === "1" ? "01" : id === "4a" ? "04-A" : "04-B" } } }));
    const dark = new URLSearchParams(location.search).get("theme") === "dark";
    return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { motion: false } }}><App>
        <button onClick={() => setReady(true)}>模拟视频返回</button><button onClick={() => { fixture.complete = true; }}>模拟合成完成</button>
        <button onClick={() => setShow(value => !value)}>切换画布</button><output>{deletions}</output>
        <div data-canvas-root="fixture" tabIndex={-1} style={{ width: 460, height: 300, margin: 20 }}>
            {show && <Plugin nodeId="workbench" projectId="fixture" data={data} updateData={updateData} upstreamNodes={inputs} />}
        </div>
    </App></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
