import { useRef, type ReactNode } from "react";
import { computeSnap } from "@/lib/timeline/timeline-snap";
import { formatTimelineTime } from "@/lib/timeline/timeline-view";
import type { TimelineClip } from "@/types/timeline";
export const TIMELINE_SNAP_MS = 10;
const TRIM_HANDLE_PX = 8;
const MIN_SPLIT_MS = 100;
type GestureMode = "move" | "trim-start" | "trim-end" | null;


type GestureState = {
    mode: Exclude<GestureMode, null>;
    pointerId: number;
    startClientX: number;
    originStartMs: number;
    originDurationMs: number;
    originSourceStartMs: number;
};
export function ClipItem({
    clip,
    renderClipThumbnail,
    pxPerMs,
    onGesture,
    onCommit,
    onCancel,
    selected,
    onSelectClip,
    razorActive,
    snapEnabled,
    playheadMs,
    clips,
    onSplitClip,
}: {
    clip: TimelineClip;
    renderClipThumbnail?: (clip: TimelineClip) => ReactNode;
    pxPerMs: number;
    onGesture: (cmd: { op: string; payload: unknown }) => void;
    onCommit: () => void;
    onCancel: () => void;
    selected: boolean;
    onSelectClip: (id: string | null) => void;
    razorActive: boolean;
    snapEnabled: boolean;
    playheadMs: number;
    clips: TimelineClip[];
    onSplitClip: (clipId: string, splitAtMs: number) => void;
}) {
    const gestureRef = useRef<GestureState | null>(null);

    const beginGesture = (e: React.PointerEvent, mode: Exclude<GestureMode, null>) => {
        if (gestureRef.current) return;
        onSelectClip(clip.id);
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        gestureRef.current = {
            mode,
            pointerId: e.pointerId,
            startClientX: e.clientX,
            originStartMs: clip.startMs,
            originDurationMs: clip.durationMs,
            originSourceStartMs: clip.sourceStartMs ?? 0,
        };
    };

    const onPointerMove = (e: React.PointerEvent) => {
        const g = gestureRef.current;
        if (!g || e.pointerId !== g.pointerId) return;
        const deltaMs = (e.clientX - g.startClientX) / pxPerMs;

        if (g.mode === "move") {
            const candidateMs = Math.max(0, g.originStartMs + deltaMs);
            // 移动吸附：候选左边缘吸附到其他片段边缘/播放头；右边缘吸附则通过“目标边缘-自身时长”换算回起始点，取偏移更小者
            const leftSnap = computeSnap({
                candidateMs,
                playheadMs,
                clips,
                excludeClipId: clip.id,
                pxPerMs,
                thresholdPx: 8,
                enabled: snapEnabled,
            });
            const rightSnap = computeSnap({
                candidateMs: candidateMs + clip.durationMs,
                playheadMs,
                clips,
                excludeClipId: clip.id,
                pxPerMs,
                thresholdPx: 8,
                enabled: snapEnabled,
            });
            // computeSnap 未命中时返回 { snappedMs: candidateMs, targets: [] }：
            // 只有 targets 非空才算“命中”。若某侧未命中而其距离为 0（候选值不变），
            // 直接与另一侧命中距离比较会把真正命中的一侧丢弃（0 永远最小）。
            const leftHit = leftSnap.targets.length > 0;
            const rightHit = rightSnap.targets.length > 0;
            let snappedMs = candidateMs;
            if (leftHit && rightHit) {
                const rightAltStartMs = rightSnap.snappedMs - clip.durationMs;
                snappedMs =
                    Math.abs(rightAltStartMs - candidateMs) < Math.abs(leftSnap.snappedMs - candidateMs)
                        ? Math.max(0, rightAltStartMs)
                        : leftSnap.snappedMs;
            } else if (leftHit) {
                snappedMs = leftSnap.snappedMs;
            } else if (rightHit) {
                snappedMs = Math.max(0, rightSnap.snappedMs - clip.durationMs);
            }
            onGesture({ op: "moveClip", payload: { id: clip.id, startMs: snappedMs } });
        } else if (g.mode === "trim-end") {
            const sourceDuration = clip.sourceDurationMs ?? 0;
            const newRightEdge = g.originStartMs + g.originDurationMs + deltaMs;
            const { snappedMs } = computeSnap({
                candidateMs: newRightEdge,
                playheadMs,
                clips,
                excludeClipId: clip.id,
                pxPerMs,
                thresholdPx: 8,
                enabled: snapEnabled,
            });
            let newDurationMs = Math.max(TIMELINE_SNAP_MS, snappedMs - g.originStartMs);
            if (sourceDuration > 0) newDurationMs = Math.min(newDurationMs, sourceDuration - g.originSourceStartMs);
            onGesture({ op: "trimClip", payload: { id: clip.id, durationMs: newDurationMs } });
        } else {
            // trim-start：右端保持不动，起始点前移，源起点同步前移
            const sourceDuration = clip.sourceDurationMs ?? 0;
            const rightEdge = g.originStartMs + g.originDurationMs;
            const candidateMs = Math.max(0, Math.min(g.originStartMs + deltaMs, rightEdge - TIMELINE_SNAP_MS));
            const { snappedMs } = computeSnap({
                candidateMs,
                playheadMs,
                clips,
                excludeClipId: clip.id,
                pxPerMs,
                thresholdPx: 8,
                enabled: snapEnabled,
            });
            const newStartMs = Math.max(0, Math.min(snappedMs, rightEdge - TIMELINE_SNAP_MS));
            let newSourceStartMs = g.originSourceStartMs + (newStartMs - g.originStartMs);
            if (sourceDuration > 0) newSourceStartMs = Math.min(newSourceStartMs, sourceDuration - TIMELINE_SNAP_MS);
            onGesture({
                op: "trimClip",
                payload: { id: clip.id, startMs: newStartMs, durationMs: rightEdge - newStartMs, sourceStartMs: Math.max(0, newSourceStartMs) },
            });
        }
    };

    const endGesture = (e: React.PointerEvent) => {
        const g = gestureRef.current;
        if (!g || e.pointerId !== g.pointerId) return;
        gestureRef.current = null;
        try {
            e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
            // pointer capture 可能已被隐式释放
        }
        onCommit();
    };

    const isSubtitle = clip.kind === "subtitle";
    const isAudio = clip.kind === "audio";
    const left = clip.startMs * pxPerMs;
    const width = clip.durationMs * pxPerMs;
    const label = clip.text || clip.title || clip.directMedia?.title || clip.nodeId || clip.id;
    const playheadInside = playheadMs >= clip.startMs && playheadMs <= clip.startMs + clip.durationMs;

    const razorSplitAt = (e: React.PointerEvent) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const atMs = clip.startMs + (e.clientX - rect.left) / pxPerMs;
        const splitMs = Math.round(atMs);
        if (splitMs - clip.startMs < MIN_SPLIT_MS || clip.startMs + clip.durationMs - splitMs < MIN_SPLIT_MS) return;
        onSplitClip(clip.id, splitMs);
    };

    return (
        <div
            data-editor-clip={clip.kind}
            data-selected={selected}
            className={`group absolute top-1.5 bottom-1.5 select-none rounded-md border text-xs shadow-sm ${
                selected
                    ? "border-[var(--director-accent)] ring-1 ring-[var(--director-accent)]/60 bg-[var(--director-accent)]/25 text-[var(--director-dock-fg-strong)]"
                    : isSubtitle
                      ? "border-[var(--director-warning)]/40 bg-[var(--director-warning)]/15 text-[var(--director-warning)]"
                      : isAudio
                        ? "border-[var(--director-success)]/40 bg-[var(--director-success)]/15 text-[var(--director-success)]"
                        : "border-[var(--director-sequencer-border)] bg-[var(--director-dock-active-surface)] text-[var(--director-dock-fg-strong)]"
            }`}
            style={{ left, width, touchAction: "none" }}
            title={`${label} · ${formatTimelineTime(clip.startMs)} +${formatTimelineTime(clip.durationMs)}`}
            onPointerDown={(e) => {
                // 剃刀模式（字幕除外）：单击即在光标处分割；否则开始移动手势
                if (razorActive && !isSubtitle) {
                    razorSplitAt(e);
                    return;
                }
                beginGesture(e, "move");
            }}
            onPointerMove={onPointerMove}
            onPointerUp={endGesture}
            onPointerCancel={endGesture}
        >
            {renderClipThumbnail && <div className="editor-clip-thumbnail" aria-hidden="true">{renderClipThumbnail(clip)}</div>}
            <div
                className="absolute inset-y-0 left-0 cursor-ew-resize rounded-l-md"
                style={{ width: TRIM_HANDLE_PX }}
                onPointerDown={(e) => {
                    e.stopPropagation();
                    beginGesture(e, "trim-start");
                }}
            />
            <div className="editor-clip-title pointer-events-none relative flex h-full items-center gap-1 px-2">
                <span className="truncate">{label}</span>
            </div>
            {/* 播放头经过片段时的对齐标线（razor/对齐视觉辅助） */}
            {playheadInside && (
                <div
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 w-px bg-[var(--director-danger)]/60"
                    style={{ left: (playheadMs - clip.startMs) * pxPerMs }}
                />
            )}
            <div
                className="absolute inset-y-0 right-0 cursor-ew-resize rounded-r-md"
                style={{ width: TRIM_HANDLE_PX }}
                onPointerDown={(e) => {
                    e.stopPropagation();
                    beginGesture(e, "trim-end");
                }}
            />
        </div>
    );
}
