import { clearInPlaceMediaOutputMetadata } from "./canvas-project-generation-metadata";
import { clearReplacedGenerationTaskMetadata } from "./canvas-node-metadata-contract";
import { mediaGeneratorMetadata } from "./canvas-node-semantics";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

/** Keep the graph and generation inputs; detach the discarded output and its recovery. */
export function clearCanvasVideoContent(node: CanvasNodeData): CanvasNodeData {
    if (node.type !== CanvasNodeType.Video) return node;
    const metadata = clearInPlaceMediaOutputMetadata(
        clearReplacedGenerationTaskMetadata(node.metadata, { clearBatchLinkage: false }),
        "idle",
    );
    metadata.generationDetached = true;
    delete metadata.lastFrameUrl;
    delete metadata.lastFrameStorageKey;
    delete metadata.videoTrimSource;
    delete metadata.videoTrimStartMs;
    delete metadata.videoTrimEndMs;
    delete metadata.smartEraseSubtitles;
    delete metadata.subtitleEntries;
    delete metadata.subtitleHighlights;
    delete metadata.subtitleUpdatedAt;
    delete metadata.mediaOperationError;
    return { ...node, metadata: mediaGeneratorMetadata(metadata) };
}
