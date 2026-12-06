import { expect, test } from "bun:test";
import { monitorCanvasState, monitorPreviewLayout } from "../src/lib/canvas/canvas-monitor-preview";
import { runningTaskOutcome, notChargedTaskOutcome, readyTaskOutcome } from "../src/lib/task-outcome";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

const node = (id: string, x = 0): CanvasNodeData => ({ id, title: id, type: CanvasNodeType.Text, position: { x, y: 40 }, width: 300, height: 200 });
const edge = (from: string, to: string) => ({ id: `${from}-${to}`, fromNodeId: from, toNodeId: to });

test("preview fits dispersed nodes inside its viewport without changing the document", () => {
    const project = { nodes: [node("a", -90_000), node("b", 900_000)], connections: [edge("a", "b")] };
    const original = structuredClone(project);
    const size = { width: 240, height: 170 };
    const result = monitorPreviewLayout(project, size, "all");
    expect(result.viewport.k).toBeLessThan(.05);
    for (const item of result.nodes) {
        const { x, y, k } = result.viewport;
        expect(x + item.position.x * k).toBeGreaterThanOrEqual(17);
        expect(x + (item.position.x + item.width) * k).toBeLessThanOrEqual(size.width - 17);
        expect(y + item.position.y * k).toBeGreaterThanOrEqual(17);
        expect(y + (item.position.y + item.height) * k).toBeLessThanOrEqual(size.height - 17);
    }
    expect(project).toEqual(original);
    expect(result.connections).toEqual(project.connections);
});

test("current task focuses its direct inputs and outputs without following the full chain", () => {
    const nodes = [node("input"), { ...node("task", 500), metadata: { taskId: "original-task", taskOutcome: runningTaskOutcome() } }, node("output", 1000), node("remote", 50000)];
    const project = { nodes, connections: [edge("input", "task"), edge("task", "output"), edge("output", "remote")] };
    const result = monitorPreviewLayout(project, { width: 360, height: 200 }, "task", ["original-task"]);
    expect(result.nodes.map(item => item.id)).toEqual(["input", "task", "output"]);
    expect(result.connections.map(item => item.id)).toEqual(["input-task", "task-output"]);
    expect(result.focused).toBe(true);
    expect(monitorPreviewLayout({ nodes: [node("idle")], connections: [] }, { width: 320, height: 180 }, "task").focused).toBe(false);
});

test("damaged coordinates and dangling edges do not hide other nodes; collapsed groups stay collapsed", () => {
    const project = { nodes: [{ ...node("frame"), type: CanvasNodeType.Frame, metadata: { frame: { collapsed: true } } }, { ...node("child"), parentId: "frame" }, node("good", 800), node("bad", NaN)], connections: [edge("good", "bad"), edge("good", "missing")] };
    const result = monitorPreviewLayout(project, { width: 320, height: 180 }, "all");
    expect(result.nodes.map(item => item.id)).toEqual(["frame", "good"]);
    expect(result.connections).toEqual([]);
    expect(result.omitted).toBe(1);
});

test("monitor status uses authoritative node outcomes and never treats one ready result as the whole flow completed", () => {
    const ready = { ...node("ready"), metadata: { taskOutcome: readyTaskOutcome() } };
    const failed = { ...node("failed"), metadata: { taskOutcome: notChargedTaskOutcome() } };
    const running = { ...node("running"), metadata: { taskOutcome: runningTaskOutcome() } };
    expect(monitorCanvasState([ready], false).label).toBe("有结果");
    expect(monitorCanvasState([ready, failed], false).state).toBe("error");
    expect(monitorCanvasState([ready, failed, running], false).state).toBe("running");
    expect(monitorCanvasState([], true).state).toBe("running");
    expect(monitorCanvasState([], false, "读取失败").state).toBe("error");
});

test("expanded frames paint below their children regardless of creation order", () => {
    const child = { ...node("child"), parentId: "frame" };
    const frame = { ...node("frame"), type: CanvasNodeType.Frame };
    const result = monitorPreviewLayout({ nodes: [child, frame], connections: [] }, { width: 320, height: 180 }, "all");
    expect(result.nodes.map(item => item.id)).toEqual(["frame", "child"]);
});
