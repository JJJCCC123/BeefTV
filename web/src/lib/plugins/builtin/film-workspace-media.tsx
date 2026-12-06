import * as React from "react";
import { Film } from "lucide-react";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { captureVideoPoster } from "@/lib/video-poster";
import { rasterizeTimelineSubtitle } from "@/lib/timeline/timeline-subtitle-image";
import type { TimelineProject } from "@/types/timeline";

/** Decode only visible source cards and reuse the host's serial poster queue. */
export function FilmThumbnail({ storageKey }: { storageKey: string }) {
    const container = React.useRef<HTMLSpanElement>(null);
    const [visible, setVisible] = React.useState(false);
    const [poster, setPoster] = React.useState<{ source: string; url: string }>();
    const playback = useResourceVideoPlayback(storageKey, "", visible);
    React.useEffect(() => {
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
        });
        if (container.current) observer.observe(container.current);
        return () => observer.disconnect();
    }, [storageKey]);
    React.useEffect(() => {
        if (!playback.url) return;
        const controller = new AbortController();
        let url = "";
        void captureVideoPoster(playback.url, { signal: controller.signal, maxWidth: 400 }).then(result => {
            if (controller.signal.aborted || !result.poster) return;
            url = URL.createObjectURL(result.poster); setPoster({ source: storageKey, url });
        }).catch(() => { /* A missing poster does not block editing the original media. */ });
        return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
    }, [playback.url, storageKey]);
    return <span ref={container} className="film-media-thumbnail">
        {poster?.source === storageKey ? <img src={poster.url} alt="" /> : <Film aria-hidden="true" />}
    </span>;
}

export function FilmOutputPreview({ storageKey }: { storageKey: string }) {
    const playback = useResourceVideoPlayback(storageKey, "");
    return <div className="film-output-preview">
        {playback.url ? <video src={playback.url} controls preload="metadata" playsInline {...playback.videoFallbackProps} /> : null}
        {playback.error ? <p role="alert">{playback.error}<button type="button" onClick={playback.retry}>重新读取成片</button></p>
            : playback.loading ? <p role="status">正在读取成片预览…</p> : null}
    </div>;
}

/** Same raster geometry as timeline export; the preview never invents subtitle text. */
export function FilmSubtitleOverlay({ project, timeMs }: { project: TimelineProject | null; timeMs: number }) {
    const hidden = new Set(project?.tracks.filter(track => track.visible === false).map(track => track.id));
    const text = project?.output?.burnSubtitles ? project.clips.filter(clip => clip.kind === "subtitle" && !hidden.has(clip.trackId)
        && clip.startMs <= timeMs && timeMs < clip.startMs + clip.durationMs).map(clip => clip.text || "").join("\n") : "";
    const width = project?.output?.width || 1280, height = project?.output?.height || 720;
    const style = project?.output?.subtitleStyle;
    const key = JSON.stringify([text, width, height, style]);
    const [image, setImage] = React.useState<{ key: string; url: string }>();
    React.useEffect(() => {
        if (!text) return;
        let disposed = false, url = "";
        void rasterizeTimelineSubtitle(text, width, height, style).then(bytes => {
            if (disposed) return;
            url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" })); setImage({ key, url });
        }).catch(() => { /* The subtitle list remains editable if raster preview is unavailable. */ });
        return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
    }, [key, text, width, height, style]);
    return text && image?.key === key ? <img className="film-subtitle-overlay" src={image.url} alt={text} /> : null;
}
