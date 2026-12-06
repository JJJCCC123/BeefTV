import * as React from "react";
import { ArrowLeft, Captions, ChevronDown, Download, Film, Music2, PanelsTopLeft, Plus, Redo2, RefreshCw, Scissors, Search, Undo2, Upload } from "lucide-react";
import { EditorPreviewMonitor } from "./editor/editor-preview-monitor";
import { isUncertainLocalExecutorSubmit } from "./editor/local-executor-session";
import { FilmThumbnail, FilmOutputPreview, FilmSubtitleOverlay } from "./film-workspace-media";
import { FilmSourceAudioTrack } from "./film-workspace-audio";
import { FilmMusicPreview } from "./film-workspace-music-preview";
import { serializeSrtEntries } from "@/lib/timeline/srt-parser";
import { saveOwnedOrBrowserBlob } from "@/services/desktop-media-save";
import type { SrtEntry } from "@/types/timeline";

function FilmPreview() {
    return <EditorPreviewMonitor studio overlay={(project, timeMs, playback) => <>
        <FilmSubtitleOverlay project={project} timeMs={timeMs} />
        <FilmMusicPreview project={project} timeMs={timeMs} {...playback} />
    </>} />;
}

export const filmWorkspaceUIHost = {
    icons: { ArrowLeft, Captions, ChevronDown, Download, Film, Music2, PanelsTopLeft, Plus, Redo2, RefreshCw, Scissors, Search, Undo2, Upload },
    Preview: FilmPreview, Thumbnail: FilmThumbnail, OutputPreview: FilmOutputPreview, SourceAudio: FilmSourceAudioTrack,
    isUncertainSubmit: isUncertainLocalExecutorSubmit,
    saveSrt: (entries: SrtEntry[]) => saveOwnedOrBrowserBlob("字幕.srt", new Blob([serializeSrtEntries(entries)], { type: "text/plain;charset=utf-8" })),
};
