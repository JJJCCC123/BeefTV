import type { PluginPromptActionContribution } from "../plugin-types";
import { requestRedrawVideoModel, requestRedrawVideoSettings } from "./redraw-video-settings-request";
import { videoModes } from "../../../../../plugin-packages/beeftv-plugin-redraw-flow/video-mode.mjs";

export const appH3Entry: PluginPromptActionContribution = {
    id: "app-h3-submit",
    label: "视频通道设置",
    description: `当前画布：${Object.values(videoModes).join(" / ")}`,
    nodeTypes: ["video"],
    placement: "model-picker",
    modelLabel: value => value.startsWith("app-h3::") ? `CLI · ${value.slice("app-h3::".length)}` : undefined,
    modelProvider: {
        label: videoModes.client,
        matches: value => value.startsWith("app-h3::"),
        onSelect: ({ canvasId, nodeId }) => { if (canvasId) requestRedrawVideoSettings(canvasId, nodeId, "client"); },
    },
    onModelSelect: ({ canvasId, nodeId }, model) => Boolean(canvasId && requestRedrawVideoModel(canvasId, nodeId, model)),
    onClick: ({ canvasId, nodeId }) => {
        if (!canvasId) return;
        requestRedrawVideoSettings(canvasId, nodeId);
    },
};
