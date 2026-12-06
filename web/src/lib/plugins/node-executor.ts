import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeExecutionContext, PluginCanvasNodeExecutorContribution } from "./node-executor-types";
import { getPluginSlotEntries } from "./slot-registry";

type ExecutorEntry = { pluginId: string; payload: PluginCanvasNodeExecutorContribution };

export function hasCanvasNodeExecutor(node: CanvasNodeData | undefined): boolean {
    return Boolean(node?.metadata?.generationExecutor);
}

export async function executeBoundCanvasNode(
    context: CanvasNodeExecutionContext,
    entries: readonly ExecutorEntry[] = getPluginSlotEntries("canvas.nodeExecutor"),
): Promise<boolean> {
    const binding = context.node.metadata?.generationExecutor;
    if (!binding) return false;
    const entry = entries.find((item) => item.pluginId === binding.pluginId && item.payload.id === binding.id);
    if (!entry) throw new Error("此节点的执行插件未连接，请启用或重新加载对应插件后再执行");
    context.signal.throwIfAborted();
    await entry.payload.execute(context);
    return true;
}
