import { isFrameNode, isNodeHiddenByCollapsedFrame } from "./canvas-frame";
import { getCanvasNodesBounds, viewportForBounds, type CanvasViewportSize } from "./canvas-viewport";
import { isTaskOutcomeFailed, isTaskOutcomeReady, isTaskOutcomeRetrievable, isTaskOutcomeWorking, readNodeTaskOutcome } from "@/lib/task-outcome";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasNodeData } from "@/types/canvas";

export type MonitorFocus = "all" | "task";
export type MonitorState = "running" | "error" | "done" | "idle";

export function monitorNodeState(node: CanvasNodeData): MonitorState {
    const outcome = readNodeTaskOutcome(node?.metadata);
    if (isTaskOutcomeWorking(outcome)) return "running";
    if (isTaskOutcomeFailed(outcome) || isTaskOutcomeRetrievable(outcome)) return "error";
    if (isTaskOutcomeReady(outcome)) return "done";
    return "idle";
}

/** Preserve persisted coordinates; fitting is a private, read-only viewport. */
export function monitorPreviewLayout(project: Pick<CanvasProject, "nodes" | "connections">, size: CanvasViewportSize, focus: MonitorFocus, taskIds: readonly string[] = []) {
    const valid = project.nodes.filter(node => node && typeof node.id === "string" && typeof node.type === "string" && Number.isFinite(node.position?.x) && Number.isFinite(node.position?.y) && Number.isFinite(node.width) && Number.isFinite(node.height) && node.width > 0 && node.height > 0);
    const edges = project.connections.filter(edge => edge && typeof edge.fromNodeId === "string" && typeof edge.toNodeId === "string");
    const visible = valid.filter(node => !isNodeHiddenByCollapsedFrame(node, valid)).sort((left, right) => Number(isFrameNode(right)) - Number(isFrameNode(left)));
    const tasks = new Set(taskIds);
    const candidates = visible.filter(node => tasks.has(node.metadata?.taskId || ""));
    const seed = candidates.length ? candidates : visible.filter(node => monitorNodeState(node) === "running");
    const fallback = seed.length ? seed : visible.filter(node => monitorNodeState(node) === "error");
    const selected = new Set(fallback.map(node => node.id));
    const seeds = new Set(selected);
    if (focus === "task" && selected.size) {
        for (const edge of edges) {
            if (seeds.has(edge.fromNodeId)) selected.add(edge.toNodeId);
            // Use seed membership so a long chain does not expand to the whole document.
            if (seeds.has(edge.toNodeId)) selected.add(edge.fromNodeId);
        }
    }
    const nodes = focus === "task" && selected.size ? visible.filter(node => selected.has(node.id)) : visible;
    const bounds = getCanvasNodesBounds(nodes);
    const viewport = bounds ? viewportForBounds(bounds, size, { padding: 18, minScale: Number.MIN_VALUE, maxScale: 1 }) : { x: 0, y: 0, k: 1 };
    const ids = new Set(nodes.map(node => node.id));
    const connections = edges.filter(edge => ids.has(edge.fromNodeId) && ids.has(edge.toNodeId));
    return { nodes, connections, viewport, omitted: project.nodes.length - valid.length, focused: focus === "task" && selected.size > 0 };
}

export function monitorCanvasState(nodes: readonly CanvasNodeData[], busy: boolean, error?: string) {
    const states = nodes.map(monitorNodeState);
    const running = states.filter(state => state === "running").length;
    const failed = states.filter(state => state === "error").length;
    const completed = states.filter(state => state === "done").length;
    const state: MonitorState = running || busy ? "running" : failed || error ? "error" : completed ? "done" : "idle";
    return { state, running, failed, completed, label: state === "running" ? "运行中" : state === "error" ? "需处理" : state === "done" ? "有结果" : "空闲" };
}
