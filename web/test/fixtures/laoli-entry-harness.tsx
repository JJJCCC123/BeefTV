import * as React from "react";
import { createRoot } from "react-dom/client";
import { App, ConfigProvider, theme } from "antd";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { LaoliToolbarEntry } from "../../src/lib/plugins/builtin/laoli-flow";
import "../../src/lib/plugins/builtin/redraw-flow";
import { CanvasToolbarPanelProvider } from "../../src/components/canvas/canvas-toolbar-panel-context";
import { CanvasNodeActionContext, type CanvasNodeActionContextValue } from "../../src/components/canvas/canvas-node-action-context";
import { CanvasUploadModal } from "../../src/components/canvas/canvas-upload-modal";
import { usePluginSlot } from "../../src/lib/plugins/slot-registry";
import { useCanvasKeyboard } from "../../src/pages/canvas/use-canvas-keyboard";
import { createCanvasPageUiStore } from "../../src/stores/canvas/use-canvas-page-ui-store";
import { useCanvasStore } from "../../src/stores/canvas/use-canvas-store";
import type { CanvasNodeData } from "../../src/types/canvas";
import { executeBoundCanvasNode } from "../../src/lib/plugins/node-executor";

const pageUi = createCanvasPageUiStore(), noop = () => {};
// Exercise the retained workflow UI explicitly; reserved uses the production slot.
const previewWorkflow = new URLSearchParams(location.search).get("entry") !== "reserved";
for (const id of ["canvas-a", "canvas-b"]) {
    const now = new Date().toISOString();
    useCanvasStore.getState().restoreProject({ id, workspaceProjectId: id, title: id, createdAt: now, updatedAt: now,
        nodes: [], connections: [], chatSessions: [], activeChatId: null, viewport: { x: 0, y: 0, k: 1 }, directorScenes: [],
        backgroundMode: "dots" });
}
function Harness() {
    const location = useLocation(), navigate = useNavigate();
    const canvasId = location.pathname.split("/").at(-1) || "canvas-a";
    const [deleted, setDeleted] = React.useState(0);
    const [redrawLoaded, setRedrawLoaded] = React.useState(false);
    const [mediaImport, setMediaImport] = React.useState<Parameters<NonNullable<CanvasNodeActionContextValue["openMediaImport"]>>[0]>();
    const nodesRef = React.useRef<CanvasNodeData[]>([{ id: "selected", type: "text", title: "已有节点", position: { x: 0, y: 0 } }]);
    const selectedNodeIdsRef = React.useRef(new Set(["selected"]));
    const entries = usePluginSlot("canvas.toolbar.main");
    useCanvasKeyboard({ pageUi, projectId: canvasId, nodesRef, selectedNodeIdsRef, selectedConnectionId: null,
        setShortcutRequestNonce: noop, setInfoNodeId: noop, setCropNodeId: noop, setMaskEditNodeId: noop, setAnnotationNodeId: noop,
        saveCanvasProject: noop, zoomToActualSize: noop, fitCanvasContent: noop, fitCanvasSelection: noop, undoCanvas: noop, redoCanvas: noop,
        cancelSelectionBox: noop, copySelectedNodes: noop, pasteCopiedNodes: () => false, restoreCopiedNodesFromText: () => false,
        shouldPreferCopiedNodes: () => false, pasteSystemClipboard: () => false, deleteNodes: () => setDeleted(value => value + 1),
        deleteConnection: noop, deselectCanvas: noop, zoomCanvasIn: noop, zoomCanvasOut: noop, autoArrangeCanvasNodes: noop,
        focusMode: false, exitFocusMode: noop, toggleFocusMode: noop, onOpenSearch: noop, beginBatchConnection: noop });
    const canvas = useCanvasStore(state => state.projects.find(project => project.id === canvasId));
    (window as unknown as { startNativeLaoliNode: (id: string) => Promise<boolean> }).startNativeLaoliNode = async id => {
        const node = canvas?.nodes.find(item => item.id === id);
        if (!node || !canvas) throw new Error('node missing');
        return executeBoundCanvasNode({ canvasId, node, mode: 'text', prompt: node.metadata?.composerContent || '',
            nodes: canvas.nodes, connections: canvas.connections, signal: new AbortController().signal });
    };
    const document = { id: canvasId, sourceDirectory: canvas?.sourceDirectory, nodes: [...nodesRef.current, ...(canvas?.nodes || []), ...(redrawLoaded && canvasId === 'canvas-a' ? [{
        id: 'recognition', type: 'text' as const, position: { x: 0, y: 0 }, metadata: { redrawWorkflow: { steps: [] } },
    }] : [])], connections: canvas?.connections || [] };
    return <CanvasNodeActionContext.Provider value={{ openMediaImport: setMediaImport }}>
        <div className="harness-header"><button onClick={() => navigate("/canvas/canvas-a")}>画布A</button><button onClick={() => navigate("/canvas/canvas-b")}>画布B</button></div>
        <button onClick={() => setRedrawLoaded(value => !value)}>切换已加载流程</button>
        <div data-canvas-root={canvasId} tabIndex={-1} className="harness-canvas">已有节点</div>
        <output aria-label="画布删除次数">{deleted}</output>
        <div className="canvas-main-toolbar harness-toolbar"><CanvasToolbarPanelProvider key={canvasId}>{entries.map(entry => {
            const View = entry.pluginId === "local-laoli-flow" && previewWorkflow ? LaoliToolbarEntry : entry.payload.render;
            return View && <View key={entry.entryId} canvasId={canvasId} document={document} selectedNodeIds={["selected"]} selectedNodes={nodesRef.current}
                {...(entry.pluginId === "local-laoli-flow" && previewWorkflow ? { enabled: true } : {})} />;
        })}</CanvasToolbarPanelProvider></div>
        <CanvasUploadModal open={Boolean(mediaImport)} mediaKind={mediaImport?.kind} onClose={() => setMediaImport(undefined)}
            onUpload={async () => false} onImportUrl={async () => false}/>
    </CanvasNodeActionContext.Provider>;
}
const dark = new URLSearchParams(location.search).get("theme") === "dark";
createRoot(document.getElementById("root")!).render(<ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { motion: false } }}><App><MemoryRouter><Harness /></MemoryRouter></App></ConfigProvider>);
