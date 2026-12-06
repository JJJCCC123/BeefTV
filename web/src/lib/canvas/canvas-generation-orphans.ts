import { hasCanvasNodeExecutor } from "@/lib/plugins/node-executor";
import { notChargedTaskOutcome } from "@/lib/task-outcome";
import type { CanvasNodeData } from "@/types/canvas";

export function interruptOrphanedLocalGenerations(nodes: CanvasNodeData[], active: ReadonlyMap<string, unknown>): CanvasNodeData[] {
    let changed = false;
    const next = nodes.map((node) => {
        const metadata = node.metadata;
        if (!metadata || metadata.status !== "loading" || metadata.content || metadata.taskId || metadata.taskClientOperationId
            || metadata.agentGenerationContinuation?.status === "pending" || hasCanvasNodeExecutor(node) || active.has(node.id)) return node;
        changed = true;
        return { ...node, metadata: { ...metadata, status: "error" as const, taskOutcome: notChargedTaskOutcome(),
            taskStatus: "failed" as const, taskStage: undefined, taskUpdatedAt: new Date().toISOString(),
            errorDetails: "页面刷新后本地生成已中断，请重新生成。" } };
    });
    return changed ? next : nodes;
}
