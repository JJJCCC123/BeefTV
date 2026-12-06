import type { CanvasConnection, CanvasGenerationMode, CanvasNodeData } from "@/types/canvas";

export type CanvasNodeExecutorBinding = { pluginId: string; id: string };

export type CanvasNodeExecutionContext = {
    canvasId: string;
    node: CanvasNodeData;
    mode: CanvasGenerationMode;
    prompt: string;
    model?: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    signal: AbortSignal;
};

/** Explicitly bound workflows use the native composer and own their execution. */
export type PluginCanvasNodeExecutorContribution = {
    id: string;
    execute: (context: CanvasNodeExecutionContext) => Promise<void>;
};
