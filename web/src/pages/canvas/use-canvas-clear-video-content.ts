import { useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import { App } from "antd";

import { clearCanvasVideoContent } from "@/lib/canvas/canvas-clear-video-content";
import { syncLocalCanvasSnapshot } from "@/services/local-workspace-sync";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";

type Options = {
    canvasId: string;
    readOnly: boolean;
    nodesRef: { current: CanvasNodeData[] };
    connectionsRef: { current: CanvasConnection[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    cancelNodeGeneration: (nodeId: string) => void;
};

export function useCanvasClearVideoContent({ canvasId, readOnly, nodesRef, connectionsRef, setNodes, cancelNodeGeneration }: Options) {
    const { message } = App.useApp();
    const { lifetime, mountedRef } = useCanvasOwnerLifetime(canvasId);
    const pending = useRef(new Set<string>());
    return useCallback(async (target: CanvasNodeData) => {
        const key = `${canvasId}:${target.id}`;
        if (readOnly || pending.current.has(key)) return;
        const node = nodesRef.current.find(item => item.id === target.id);
        if (node?.type !== CanvasNodeType.Video) return;
        const owner = lifetime.capture(canvasId);
        const alive = () => mountedRef.current && lifetime.matches(owner, canvasId);
        pending.current.add(key);
        const apply = (current: CanvasNodeData[]) => current.map(item => item.id === node.id ? clearCanvasVideoContent(item) : item);
        nodesRef.current = apply(nodesRef.current);
        cancelNodeGeneration(node.id);
        setNodes(apply);
        try {
            await syncLocalCanvasSnapshot(canvasId, { nodes: nodesRef.current, connections: connectionsRef.current });
            if (alive()) message.success("已清除视频内容");
        } catch (error) {
            if (alive()) message.error(`清除视频内容保存失败：${error instanceof Error ? error.message : "请重试"}`);
        } finally {
            pending.current.delete(key);
        }
    }, [canvasId, cancelNodeGeneration, connectionsRef, lifetime, message, mountedRef, nodesRef, readOnly, setNodes]);
}
