import { Film, Volume2, VolumeX } from "lucide-react";
import { useEffect, useState } from "react";
import { useEditorStoreContext } from "@/components/editor/editor-context";
import { decodeAudioBufferFromVideoBlob } from "@/lib/canvas/extract-video-audio";
import { audioWaveformPath, audioWaveformPeaks, type AudioPeaks } from "@/lib/timeline/audio-waveform";
import { getResourceBlob, resourceIdFromStorageKey } from "@/services/api/resources";
import { getMediaBlob } from "@/services/file-storage";
import type { TimelineTrack } from "@/types/timeline";

/** A linked view of the video's existing audio; it never adds another audible clip. */
export function FilmSourceAudioTrack({ track, pxPerMs, labelWidth, onSeek }: {
    track: TimelineTrack; pxPerMs: number; labelWidth: number; onSeek?: () => void;
}) {
    const state = useEditorStoreContext();
    const clips = state.project?.clips.filter(clip => clip.trackId === track.id && clip.kind === "video") || [];
    const [waveforms, setWaveforms] = useState<Record<string, AudioPeaks | null>>({});
    const sourceKeys = JSON.stringify([...new Set(clips.map(clip => clip.directMedia?.storageKey).filter(Boolean))]);
    useEffect(() => {
        const controller = new AbortController();
        void (async () => {
            // Decode serially and close each AudioContext before reading the next video.
            for (const key of JSON.parse(sourceKeys) as string[]) {
                if (controller.signal.aborted) break;
                if (Object.hasOwn(waveforms, key)) continue;
                let peaks: AudioPeaks | null = null;
                try {
                    const blob = resourceIdFromStorageKey(key) ? await getResourceBlob(key, { signal: controller.signal }) : await getMediaBlob(key);
                    if (blob) peaks = audioWaveformPeaks(await decodeAudioBufferFromVideoBlob(blob, { signal: controller.signal }));
                } catch { /* No audio or unsupported decoding: retain the linked clip without invented waveform bars. */ }
                if (!controller.signal.aborted) setWaveforms(current => ({ ...current, [key]: peaks }));
            }
        })();
        return () => controller.abort();
        // Each source is decoded once per mounted editing session; trimming only changes its visible window.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sourceKeys]);
    return <div className="film-linked-audio" aria-label="视频原声轨道">
        <div className="film-linked-label" style={{ width: labelWidth }}>
            <Volume2 aria-hidden="true" /><span>视频原声</span>
            <button type="button" aria-label={track.muted ? "恢复视频原声" : "静音视频原声"} aria-pressed={Boolean(track.muted)}
                onClick={() => state.dispatch({ op: "setTrackFlag", payload: { trackId: track.id, flag: "muted", value: !track.muted } })}>
                {track.muted ? <VolumeX /> : <Volume2 />}
            </button>
        </div>
        <div className="film-linked-clips">
            {clips.length ? clips.map(clip => {
                const peaks = waveforms[clip.directMedia?.storageKey || ""];
                return <button type="button" key={clip.id} className="film-linked-clip"
                style={{ left: clip.startMs * pxPerMs, width: clip.durationMs * pxPerMs }}
                title={`${clip.title || "片段"} · 原声跟随画面裁剪与音量`} data-muted={Boolean(track.muted || clip.volume === 0)}
                onClick={() => { onSeek?.(); state.selectClip(clip.id); state.setTransportMs(clip.startMs); }}>
                {peaks ? <svg viewBox="0 0 512 34" preserveAspectRatio="none" className="film-audio-waveform" aria-label="真实音频波形">
                    <path d={audioWaveformPath(peaks, clip.sourceStartMs || 0, clip.durationMs)} />
                </svg> : null}
                <span className="film-linked-title"><Film aria-hidden="true" />{clip.title || "视频原声"}</span>
            </button>; }) : <span className="film-track-empty">载入片段后，原声随画面同步显示</span>}
        </div>
    </div>;
}
