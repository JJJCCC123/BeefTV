import { App, ConfigProvider, theme } from "antd";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CodexChatPanel } from "../../src/pages/codex-chat/panel";
import { useCanvasKeyboard } from "../../src/pages/canvas/use-canvas-keyboard";
import { createCanvasPageUiStore } from "../../src/stores/canvas/use-canvas-page-ui-store";
import { setDirectMediaAssetsEnabled } from "../../src/services/media-asset-url";
import type { CanvasNodeData } from "../../src/types/canvas";
import "../../src/styles/theme-tokens.css";
import "../../src/styles/globals/foundation/semantic-tokens.css";
import "../../src/styles/globals/workspace/workspace-launchpad-and-settings.css";

document.body.classList.add("app-user-overlays");
setDirectMediaAssetsEnabled(true);
const pageUi = createCanvasPageUiStore();
const noop = () => {};
function Harness() {
    const [scope, setScope] = useState("workspace");
    const [deletes, setDeletes] = useState(0);
    const [dark, setDark] = useState(false);
    const nodesRef = useRef<CanvasNodeData[]>([]);
    const selectedNodeIdsRef = useRef(new Set(["selected-node"]));
    useEffect(() => { document.documentElement.classList.toggle("dark", dark); }, [dark]);
    useCanvasKeyboard({ pageUi, projectId: "fixture", nodesRef, selectedNodeIdsRef, selectedConnectionId: null,
        setShortcutRequestNonce: noop, setInfoNodeId: noop, setCropNodeId: noop, setMaskEditNodeId: noop, setAnnotationNodeId: noop,
        saveCanvasProject: noop, zoomToActualSize: noop, fitCanvasContent: noop, fitCanvasSelection: noop, undoCanvas: noop, redoCanvas: noop,
        cancelSelectionBox: noop, copySelectedNodes: noop, pasteCopiedNodes: () => false, restoreCopiedNodesFromText: () => false,
        shouldPreferCopiedNodes: () => false, pasteSystemClipboard: () => false,
        deleteNodes: () => setDeletes(value => value + 1), deleteConnection: noop, deselectCanvas: noop,
        zoomCanvasIn: noop, zoomCanvasOut: noop, autoArrangeCanvasNodes: noop, focusMode: false, exitFocusMode: noop,
        toggleFocusMode: noop, onOpenSearch: noop, beginBatchConnection: noop,
    });
    return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { motion: false } }}><App>
        <div className="app-user-workspace">
            <button onClick={() => setScope(value => value === "workspace" ? "canvas-b" : "workspace")}>切换画布</button>
            <button onClick={() => setDark(value => !value)}>切换主题</button>
            <div data-testid="selected-node" tabIndex={0}>已选画布节点 · 删除次数：{deletes}</div>
            <CodexChatPanel scope={scope} />
        </div>
    </App></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
