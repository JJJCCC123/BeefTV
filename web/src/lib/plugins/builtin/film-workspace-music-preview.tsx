import * as React from "react";
import { resolveMediaUrl } from "@/services/file-storage";
import type { TimelineClip, TimelineProject } from "@/types/timeline";
import type { EditorPreviewPlayback } from "./editor/editor-preview-monitor";

function MusicClip({ clip, timeMs, playing, speed }: { clip: TimelineClip; timeMs: number } & EditorPreviewPlayback) {
    const audio = React.useRef<HTMLAudioElement>(null);
    const [url, setUrl] = React.useState("");
    const [error, setError] = React.useState("");
    React.useEffect(() => {
        let disposed = false;
        setUrl(""); setError("");
        void resolveMediaUrl(clip.directMedia?.storageKey || "", "").then(value => {
            if (!disposed) { if (!value) setError("无法读取背景音乐"); else setUrl(value); }
        }).catch(cause => { if (!disposed) setError(`背景音乐预览失败：${cause.message}`); });
        return () => { disposed = true; };
    }, [clip.directMedia?.storageKey]);
    const sync = () => {
        const element = audio.current;
        if (!element) return;
        element.volume = Math.max(0, Math.min(1, clip.volume ?? 0.25));
        element.playbackRate = speed;
        const target = Math.max(0, timeMs - clip.startMs + (clip.sourceStartMs || 0)) / 1000;
        if (element.readyState >= 1 && Math.abs(element.currentTime - target) > 0.2) element.currentTime = target;
        if (playing && element.paused) void element.play().catch(cause => {
            if (cause.name !== "AbortError") setError("背景音乐无法播放，请重新点击播放或替换音乐。");
        });
        else if (!playing && !element.paused) element.pause();
    };
    React.useEffect(sync, [url, timeMs, playing, speed, clip]);
    React.useEffect(() => {
        const element = audio.current;
        return () => { element?.pause(); };
    }, [url]);
    return <>
        {url && <audio ref={audio} src={url} preload="auto" aria-label="背景音乐预览"
            onLoadedMetadata={sync} onError={() => setError("背景音乐解码失败，请替换音乐。")} />}
        {error && <span role="status" className="film-music-preview-error">{error}</span>}
    </>;
}

export function FilmMusicPreview({ project, timeMs, playing, speed }: {
    project: TimelineProject | null; timeMs: number;
} & EditorPreviewPlayback) {
    const audible = new Set(project?.tracks.filter(track => track.kind === "audio" && !track.muted && track.visible !== false).map(track => track.id));
    return <>{project?.clips.filter(clip => clip.kind === "audio" && audible.has(clip.trackId)
        && clip.startMs <= timeMs && timeMs < clip.startMs + clip.durationMs).map(clip =>
        <MusicClip key={clip.id} clip={clip} timeMs={timeMs} playing={playing} speed={speed} />)}</>;
}
