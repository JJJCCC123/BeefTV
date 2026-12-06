import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { canvasNodeVideoPreviewStorageKey, canvasNodeVideoPreviewUrl } from "@/lib/canvas/canvas-media-preview";
import { monitorNodeState, monitorPreviewLayout, type MonitorFocus } from "@/lib/canvas/canvas-monitor-preview";
import { isFrameNode } from "@/lib/canvas/canvas-frame";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasNodeData } from "@/types/canvas";
import "./canvas-monitor-preview.css";

type Props = { project: CanvasProject; focus: MonitorFocus; taskIds?: readonly string[]; renderPoster?: (resourceId: string) => ReactNode };

export function CanvasMonitorPreview({ project, focus, taskIds = [], renderPoster }: Props) {
    const container = useRef<HTMLDivElement>(null);
    const pattern = `monitor-${useId().replace(/:/g, "")}`;
    const [size, setSize] = useState({ width: 320, height: 200 });
    useEffect(() => {
        const element = container.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry.contentRect.width > 0 && entry.contentRect.height > 0) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const layout = useMemo(() => monitorPreviewLayout(project, size, focus, taskIds), [project, size, focus, taskIds]);
    const byId = useMemo(() => new Map(layout.nodes.map(node => [node.id, node])), [layout.nodes]);
    const { x, y, k } = layout.viewport;
    return <div className="canvas-monitor-preview" ref={container} data-focus={layout.focused ? "task" : "all"}>
        <svg width="100%" height="100%" viewBox={`0 0 ${size.width} ${size.height}`} role="img" aria-label={`${project.title} 的真实画布预览`}>
            <defs><pattern id={pattern} width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="0.7" /></pattern></defs>
            <rect width="100%" height="100%" fill={`url(#${pattern})`} className="canvas-monitor-dots" />
            <g transform={`translate(${x} ${y}) scale(${k})`} data-preview-viewport>
                {layout.connections.map(edge => {
                    const from = byId.get(edge.fromNodeId)!, to = byId.get(edge.toNodeId)!;
                    const x1 = from.position.x + from.width, y1 = from.position.y + from.height / 2;
                    const x2 = to.position.x, y2 = to.position.y + to.height / 2;
                    const curve = Math.max(Math.abs(x2 - x1) / 2, 24 / k);
                    return <path key={edge.id} className="canvas-monitor-edge" data-connection-id={edge.id} strokeWidth={1.2 / k} d={`M${x1},${y1} C${x1 + curve},${y1} ${x2 - curve},${y2} ${x2},${y2}`} />;
                })}
                {layout.nodes.map(node => <PreviewNode key={node.id} node={node} scale={k} renderPoster={renderPoster} />)}
            </g>
        </svg>
        {!layout.nodes.length ? <span className="canvas-monitor-empty">空白画布</span> : null}
        {layout.omitted ? <span className="canvas-monitor-warning">{layout.omitted} 个节点位置异常</span> : null}
        <span className="canvas-monitor-caption">{layout.focused ? "当前任务区域" : "全部内容自适应"} · {layout.nodes.length} 节点</span>
    </div>;
}

function PreviewNode({ node, scale, renderPoster }: { node: CanvasNodeData; scale: number; renderPoster?: Props["renderPoster"] }) {
    const width = node.width, height = node.height;
    const detailed = width * scale >= 58 && height * scale >= 38;
    const header = Math.min(height, 23 / scale);
    const video = node.type === "video";
    const frame = isFrameNode(node);
    const src = video ? canvasNodeVideoPreviewUrl(node) : node.type === "image" ? node.metadata?.previewContent || node.metadata?.content : "";
    const storageKey = video ? canvasNodeVideoPreviewStorageKey(node) : node.type === "image" ? node.metadata?.storageKey : undefined;
    const videoResource = video ? resourceIdFromStorageKey(node.metadata?.storageKey) : "";
    const content = typeof node.metadata?.content === "string" ? node.metadata.content : "";
    return <g transform={`translate(${node.position.x} ${node.position.y})`} className="canvas-monitor-node" data-node-id={node.id} data-frame={frame} data-state={monitorNodeState(node)}>
        <title>{node.title || node.type}</title>
        <rect width={width} height={height} rx={Math.min(5 / scale, height / 8)} strokeWidth={1 / scale} />
        {detailed ? <>
            <foreignObject x={0} y={0} width={width} height={header} className="canvas-monitor-node-heading"><div style={{ fontSize: 12 / scale, lineHeight: `${header}px`, paddingInline: 6 / scale }} title={node.title}>{node.title || node.type}</div></foreignObject>
            {!frame && height * scale >= 50 ? <foreignObject x={4 / scale} y={header + 3 / scale} width={Math.max(1, width - 8 / scale)} height={Math.max(1, height - header - 7 / scale)} className="canvas-monitor-node-media">
                {src || storageKey ? <CachedResourceImage storageKey={storageKey} src={src} previewSize={128} alt={node.title} loading="lazy" decoding="async" fallback={<span className="canvas-monitor-media-fallback" style={{ fontSize: 12 / scale }}>素材暂不可用</span>} /> : videoResource && renderPoster ? renderPoster(videoResource) : <span className="canvas-monitor-node-text" style={{ fontSize: 12 / scale, lineHeight: `${18 / scale}px` }}>{node.type === "text" ? content.slice(0, 300) : node.type === "script" ? "分镜脚本" : video ? "视频" : node.type === "audio" ? "音频" : node.title || node.type}</span>}
            </foreignObject> : null}
        </> : null}
    </g>;
}
