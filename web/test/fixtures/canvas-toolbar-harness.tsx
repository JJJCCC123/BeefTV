import * as React from "react";
import { createRoot } from "react-dom/client";
import { CanvasToolbar } from "../../src/components/canvas/canvas-toolbar";

const noop = () => {};
const props: React.ComponentProps<typeof CanvasToolbar> = {
    selectedCount: 0, workspaceMode: "professional", canvasTool: "box-select", isProjectLinked: false,
    canUndo: false, canRedo: false, appearance: { mode: "dark" }, backgroundMode: "dots", showImageInfo: false,
    snapToGrid: false, showConnections: true, wheelBehavior: "zoom", shortcutRequestNonce: 0,
    onToolChange: noop, onAddImage: noop, onAddVideo: noop, onAddAudio: noop, onAddText: noop,
    onChooseStyle: noop, onAddScript: noop, onAddFolder: noop, onAddDrawing: noop, onAddExtensionNode: noop,
    onAddWorkflow: noop, onOpenDirector: noop, onUndo: noop, onRedo: noop, onUpload: noop,
    onDelete: noop, onClear: noop, onDeselect: noop, onAppearanceChange: noop, onSaveAppearanceDefault: noop,
    onBackgroundModeChange: noop, onSnapToGridChange: noop, onShowConnectionsChange: noop,
    onWheelBehaviorChange: noop, onShowImageInfoChange: noop, onOpenMyAssets: noop,
    onOpenProjectCharacters: noop, onOpenGenerationHistory: noop,
};
createRoot(document.getElementById("root")!).render(<CanvasToolbar {...props} />);
