import type { ComponentProps, MutableRefObject } from "react";
import { CanvasUploadModal } from "@/components/canvas/canvas-upload-modal";
import { persistCanvasTimeline } from "@/services/local-workspace-repository";
import type { CanvasPageUiStoreHook } from "@/stores/canvas/use-canvas-page-ui-store";
import type { TimelineProject } from "@/types/timeline";
import { CanvasProjectEditorDialogs } from "./canvas-project-editor-dialogs";
import type { useCanvasUpload } from "./use-canvas-upload";
import type { useCanvasProjectMediaAndSelection } from "./use-canvas-project-media-and-selection";

type EditorProps = ComponentProps<typeof CanvasProjectEditorDialogs>;
type Props = Omit<EditorProps, "timeline" | "assets" | "onOpenNodePromptPanel" | "onSearchFocusNode"> & {
    uploads: ReturnType<typeof useCanvasUpload>;
    mediaSelection: ReturnType<typeof useCanvasProjectMediaAndSelection>;
    pageUi: CanvasPageUiStoreHook;
    selectedNodeIdsRef: MutableRefObject<Set<string>>;
    timelineProject: TimelineProject | null;
    onTimelineUpdate: (next: TimelineProject) => void;
};

// Media import and its dialogs share the page's upload lifetime and selection.
export function CanvasProjectImportOverlays({ uploads, mediaSelection, pageUi, selectedNodeIdsRef, timelineProject, onTimelineUpdate, ...editor }: Props) {
    const { timelineAssetInsert, linkedProjectQuery, handleProjectFolderInsert } = mediaSelection;
    const selectNode = (nodeId: string) => {
        const selection = new Set([nodeId]);
        selectedNodeIdsRef.current = selection;
        pageUi.getState().setSelectedNodeIds(selection);
        pageUi.getState().setSelectedConnectionId(null);
    };
    return <>
        <CanvasUploadModal open={uploads.uploadModalOpen} mediaKind={uploads.uploadModalKind} onClose={uploads.closeUploadModal}
            onUpload={uploads.handleUploadFiles} onImportUrl={uploads.handleImportUrl}/>
        <input ref={uploads.imageInputRef} type="file" accept="image/*,video/*,.mp4,.mov,.m4v,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav,.txt,.md,.markdown"
            multiple className="hidden" onChange={uploads.handleImageInputChange}/>
        <CanvasProjectEditorDialogs {...editor}
            onOpenNodePromptPanel={nodeId => { selectNode(nodeId); pageUi.getState().setDialogNodeId(nodeId); }}
            onSearchFocusNode={nodeId => {
                const { nodeById } = editor.renderModel;
                const target = nodeById.get(nodeId);
                const parent = target?.parentId ? nodeById.get(target.parentId) : null;
                if (parent?.metadata?.frame?.collapsed) {
                    editor.nodeEditor.handleFrameToggle(parent.id);
                    if (parent.metadata.folder) { editor.onFocusNode(parent.id); return; }
                }
                const batchRoot = target?.metadata?.batchRootId ? nodeById.get(target.metadata.batchRootId) : null;
                if (batchRoot && !batchRoot.metadata?.imageBatchExpanded) editor.nodeEditor.toggleBatchExpanded(batchRoot.id);
                selectNode(nodeId); editor.onFocusNode(nodeId);
            }}
            timeline={{
                project: timelineProject,
                onSave: next => persistCanvasTimeline(editor.projectId, next),
                onUpdate: onTimelineUpdate,
                onOpenAssetLibrary: timelineAssetInsert.openTimelineAssetLibrary,
                onOpenProjectAssets: () => timelineAssetInsert.openProjectAssets("all", undefined, "timeline"),
                onUploadLocalFiles: uploads.uploadTimelineMedia,
                addNodeToTimelineRef: timelineAssetInsert.timelineAddNodeRef,
                addMediaToTimelineRef: timelineAssetInsert.timelineMediaAddRef,
                onCreateAssembledNode: uploads.createVideoNodeFromBlob,
            }}
            assets={{
                pickerOpen: uploads.assetPickerOpen,
                multiple: timelineAssetInsert.assetInsertScope === "canvas",
                onInsertLibrary: timelineAssetInsert.handleLibraryAssetsInsert,
                onClosePicker: uploads.closeAssetPicker,
                projectOpen: timelineAssetInsert.projectAssetOpen,
                detail: linkedProjectQuery.data,
                initialCategory: timelineAssetInsert.projectAssetInitialCategory,
                initialFolderId: timelineAssetInsert.projectAssetInitialFolderId,
                onCloseProject: timelineAssetInsert.closeProjectAssets,
                onInsertProject: timelineAssetInsert.handleTimelineProjectAssetsInsert,
                onInsertFolder: timelineAssetInsert.projectAssetScope === "canvas" ? handleProjectFolderInsert : undefined,
            }}/>
    </>;
}
