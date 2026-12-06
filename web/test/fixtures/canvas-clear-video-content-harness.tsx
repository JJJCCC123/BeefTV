import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App, ConfigProvider, theme } from "antd";

import { CanvasNodeToolbar } from "../../src/components/canvas/canvas-node-toolbar";
import { useCanvasClearVideoContent } from "../../src/pages/canvas/use-canvas-clear-video-content";
import { canCanvasNodeAcceptGenerationTask } from "../../src/lib/canvas/canvas-generation-task-identity";
import { CanvasNodeType, type CanvasNodeData, type CanvasConnection } from "../../src/types/canvas";
import { useThemeStore } from "../../src/stores/use-theme-store";

const initial: CanvasNodeData[] = [{
    id: "video", type: CanvasNodeType.Video, title: "镜头一", position: { x: 160, y: 190 }, width: 320, height: 180,
    metadata: { content: "video.mp4", storageKey: "resource:video", taskId: "old-task", taskClientOperationId: "old-operation", status: "success", prompt: "保留人物的提示词", model: "video-model", nodeRole: "result", resultOrigin: "generated" },
}];
const edges: CanvasConnection[] = [{ id: "edge", fromNodeId: "image", toNodeId: "video" }];
const noop = () => {};

function Harness() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const [nodes, setNodes] = useState<CanvasNodeData[]>(() => JSON.parse(localStorage.getItem("cleared-canvas") || "null")?.nodes || initial);
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const connectionsRef = useRef(edges);
    const containerRef = useRef<HTMLDivElement>(null);
    const clear = useCanvasClearVideoContent({ canvasId: "fixture", readOnly: false, nodesRef, connectionsRef, setNodes, cancelNodeGeneration: () => { (window as any).__cancelled = true; } });
    (window as any).__clearVideo = {
        nodes,
        acceptsOld: () => canCanvasNodeAcceptGenerationTask(nodesRef.current[0], { id: "old-task", clientOperationId: "old-operation" }),
    };
    return <div ref={containerRef} style={{ position: "relative", height: "95vh" }}>
        <div data-node-id="video" style={{ position: "absolute", left: 160, top: 190, width: 320, height: 180 }}>{nodes[0].metadata?.content ? "已有视频" : "视频内容已清除"}</div>
        {mounted && <CanvasNodeToolbar node={nodes[0]} containerRef={containerRef} viewport={{ x: 0, y: 0, k: 1 }}
            onClearVideoContent={node => void clear(node)} onKeep={noop} onLeave={noop} onInfo={noop}
            onEditText={noop} onDecreaseFont={noop} onIncreaseFont={noop} onToggleDialog={noop} onAnnotate={noop}
            onGenerateImage={noop} onUpload={noop} onDownload={noop} onSaveAsset={noop} onMaskEdit={noop}
            onEmotion={noop} onPortraitTexture={noop} onCrop={noop} onSplit={noop} onUpscale={noop}
            onSuperResolve={noop} onAngle={noop} onLighting={noop} onPanorama={noop} onViewImage={noop}
            onExtractVideoFrames={noop} onExtractAudioFromVideo={noop} onTrimVideoSegments={noop} onDepthCapture={noop}
            onSubtitleErase={noop} onSubtitles={noop} onTimeline={noop} onReversePrompt={noop} onRetry={noop}
            onToggleFreeResize={noop} onToggleLocked={noop} onDelete={noop}
            extractingVideoFrames={false} extractingAudio={false} trimmingVideo={false} />}
    </div>;
}

const dark = new URLSearchParams(location.search).get("theme") === "dark";
useThemeStore.getState().setTheme(dark ? "dark" : "light");
createRoot(document.getElementById("root")!).render(<ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm }}><App><Harness /></App></ConfigProvider>);
