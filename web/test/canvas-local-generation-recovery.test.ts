import { describe, expect, test } from "bun:test";
import { interruptOrphanedLocalGenerations } from "../src/lib/canvas/canvas-generation-orphans";
import { canvasNodeFailureView } from "../src/lib/canvas/canvas-node-failure-view";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "../src/types/canvas";
const node = (id: string, metadata: CanvasNodeMetadata): CanvasNodeData => ({ id, type: CanvasNodeType.Video, position: { x: 0, y: 0 }, metadata });

describe("local canvas generation recovery", () => {
    test("preserves native tasks, active requests and plugin executions after reload", () => {
        const nodes = [node("task", { status: "loading", taskId: "native" }), node("active", { status: "loading" }),
            node("plugin", { status: "loading", generationExecutor: { pluginId: "workflow", id: "video" } })];
        expect(interruptOrphanedLocalGenerations(nodes, new Map([["active", {}]]))).toBe(nodes);
        expect(canvasNodeFailureView(nodes[0]).needsRecovery).toBe(true);
        expect(canvasNodeFailureView(nodes[2]).needsRecovery).toBe(false);
        expect(nodes[2].metadata?.taskOutcome).toBeUndefined();
    });

    test("marks only an actual orphan and retains editable configuration", () => {
        const source = [node("orphan", { status: "loading", prompt: "保留规则", model: "model" }), node("ready", { status: "idle", storageKey: "resource:video" })];
        const result = interruptOrphanedLocalGenerations(source, new Map());
        expect(result[0].metadata).toMatchObject({ status: "error", prompt: "保留规则", model: "model", taskOutcome: { reason: "not_charged" } });
        expect(result[1]).toBe(source[1]);
        expect(source[0].metadata?.status).toBe("loading");
    });
});
