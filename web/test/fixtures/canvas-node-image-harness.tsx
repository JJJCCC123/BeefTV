import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { CanvasNodeContent, type CanvasNodeContentProps } from "../../src/components/canvas/canvas-node-content";
import { canvasThemes } from "../../src/lib/canvas-theme";
import { setDirectMediaAssetsEnabled } from "../../src/services/media-asset-url";
import { CanvasNodeType, type CanvasNodeData } from "../../src/types/canvas";

setDirectMediaAssetsEnabled(true);
const sample = (id: string, content = ""): CanvasNodeData => ({ id: "image", type: CanvasNodeType.Image,
    title: "人物资产", width: 320, height: 180, position: { x: 0, y: 0 },
    metadata: { storageKey: "resource:" + id, content, status: "success" } });
function Harness() {
    const [node, setNode] = useState(sample("first"));
    (window as any).__images = { refresh: (content = "") => setNode(current => ({ ...structuredClone(current), metadata: { ...current.metadata, content } })),
        replace: () => setNode(sample("second")) };
    const props = { node, theme: canvasThemes.dark, scale: 1, isEditingContent: false, textareaRef: { current: null },
        isBatchRoot: false, batchCount: 0, batchExpanded: false, batchOpening: false, batchRecovering: false,
        onContentChange() {}, onStopEditing() {}, mentionReferences: [] } satisfies CanvasNodeContentProps;
    return <div style={{ width: 320, height: 180 }}><CanvasNodeContent {...props}/></div>;
}
createRoot(document.getElementById("root")!).render(<Harness/>);
