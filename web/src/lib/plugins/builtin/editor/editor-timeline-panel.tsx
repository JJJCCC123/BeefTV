// 渲染链路：store.project（当前命令状态）→ 轨道/片段绝对定位 → 拖拽手势
// （moveClip / trimClip）经 previewGesture 逐帧预览、commitGesture 一次性入历史。
// 手势数学与渲染同源（同一 pxPerMs），保证拖拽所见即所得。
// 撤销、重做和保存由编辑器宿主统一处理，本面板只负责时间线交互和可视状态。

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Eye, EyeOff, Film, Magnet, Maximize, MousePointer2, Music2, Plus, Scissors, Slice, Subtitles, Trash2, Volume2, VolumeX, X, ZoomIn, ZoomOut } from "lucide-react";

import { useEditorStoreContext } from "@/components/editor/editor-context";
import {
    formatTimelineTime,
    getFitTimelineZoom,
    getRulerTickStep,
    getTimelinePxPerMs,
    getTimelineVisualEndMs,
    zoomIn,
    zoomOut,
} from "@/lib/timeline/timeline-view";
import { getAudioTracks, getSubtitleTracks, getVisualTracks } from "@/lib/timeline/timeline-tracks";
import { TRACK_KIND_BASE_LABELS } from "@/lib/timeline/editor-commands";
import { ClipItem, TIMELINE_SNAP_MS as SNAP_MS } from "./editor-timeline-clip";
import type { TimelineClip, TimelineProject, TimelineTrack, TimelineTrackKind } from "@/types/timeline";

const MIN_VISUAL_END_MS = 1_000;
// 轨道标签列宽度（w-48）：轨道徽标 + 轨道名 + 可见/静音/移除按钮。
// 时间线内容宽度必须补上该列，否则片段区 flex-1 只到
// trackWidth - 192，末端片段被 overflow-hidden 裁掉且无法滚动到达。
const LABEL_COLUMN_PX = 192;
// 剃刀/播放头分割两侧的最小保留时长（毫秒），避免切出空片段。
const MIN_SPLIT_MS = 100;

// 不可移除轨道的原因文案（title 悬停与点击提示共用，单一来源）。
const trackRemoveBlockedReason = (kind: TimelineTrack["kind"]) => `${TRACK_KIND_BASE_LABELS[kind]}轨道至少保留一条，无法移除`;

// 工具条按钮颜色角色（唯一来源，各按钮内不得重复字面量颜色）：
// 常态 = 次级前景 + hover 弱背景；选中/按下 = 反白块 + 强前景（中性，无 accent 蓝图标）。
const TOOL_FG_IDLE = "text-[var(--director-dock-fg)] hover:bg-[var(--director-control-hover)]";
const TOOL_FG_ACTIVE = "bg-[var(--director-dock-active-surface)] text-[var(--director-dock-fg-strong)]";

type TimelineTool = "select" | "razor";



export function EditorTimelinePanel({ toolbarLeading, toolbarActions, renderClipThumbnail, initialFit = false,
    showEmptyTracks = false, labelWidth = LABEL_COLUMN_PX, trackOrder, trackLabels, renderAfterTrack, emptyTrackContent }: {
    toolbarLeading?: ReactNode; toolbarActions?: ReactNode; renderClipThumbnail?: (clip: TimelineClip) => ReactNode; initialFit?: boolean;
    showEmptyTracks?: boolean; labelWidth?: number; trackOrder?: TimelineTrackKind[];
    trackLabels?: Partial<Record<TimelineTrackKind, string>>;
    renderAfterTrack?: (track: TimelineTrack, layout: { pxPerMs: number; labelWidth: number }) => ReactNode;
    emptyTrackContent?: (track: TimelineTrack) => ReactNode;
} = {}) {
    const { project, dispatch, previewGesture, commitGesture, cancelGesture, selectedClipId, selectClip, transportMs, setTransportMs } =
        useEditorStoreContext();

    const containerRef = useRef<HTMLDivElement>(null);
    const [viewportWidth, setViewportWidth] = useState(0);
    const [zoomLevel, setZoomLevel] = useState(1);
    const fitApplied = useRef(false);
    useEffect(() => {
        if (!initialFit || fitApplied.current || !project?.clips.length || viewportWidth <= labelWidth) return;
        fitApplied.current = true;
        setZoomLevel(getFitTimelineZoom(getTimelineVisualEndMs(project.clips), viewportWidth - labelWidth - 16));
    }, [initialFit, project, viewportWidth, labelWidth]);
    const [activeTool, setActiveTool] = useState<TimelineTool>("select");
    // 播放头与监视器共享同一 transport（store）：拖动标尺即时驱动监视器 seek，播放时监视器回写推进。
    const playheadMs = transportMs;
    const [snapEnabled, setSnapEnabled] = useState(true);
    const [addMenuOpen, setAddMenuOpen] = useState(false);
    // 点击不可移除轨道 X 时的原因提示（2.2s 后自动消失）。
    const [removeBlockedHint, setRemoveBlockedHint] = useState<{ id: number; text: string } | null>(null);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        setViewportWidth(el.clientWidth);
        const observer = new ResizeObserver((entries) => {
            const width = entries[0]?.contentRect.width;
            if (width) setViewportWidth(width);
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (!removeBlockedHint) return;
        const timer = window.setTimeout(() => setRemoveBlockedHint(null), 2200);
        return () => window.clearTimeout(timer);
    }, [removeBlockedHint]);

    if (!project) return <div className="flex h-full items-center justify-center text-sm text-[var(--director-dock-fg)]">时间线未加载</div>;

    const visualEndMs = Math.max(MIN_VISUAL_END_MS, getTimelineVisualEndMs(project.clips));
    // 像素/毫秒由缩放级别独立决定（不随时长漂移）：拖动片段时轨道随内容等比扩展，
    // 手势映射与渲染同源，末片段向右拖不再被旧实现（trackWidth 随时长阶梯跳变）钉住。
    const pxPerMs = getTimelinePxPerMs(zoomLevel);
    const trackWidth = Math.max(viewportWidth - labelWidth, Math.ceil(visualEndMs * pxPerMs));
    // 内容宽度 = 逻辑轨道宽度 + 标签列；标签列 sticky 固定后，滚动到最右端时
    // 末端片段仍完整可见（flex-1 片段区 = 内容宽度 - 标签列 ≥ 轨道宽度）。
    const contentWidth = Math.max(viewportWidth, trackWidth + labelWidth);

    const visualTracks = getVisualTracks(project.tracks);
    const audioTracks = getAudioTracks(project.tracks);
    const subtitleTracks = getSubtitleTracks(project.tracks);
    const displayTracks = [...visualTracks, ...audioTracks, ...subtitleTracks];
    if (trackOrder) displayTracks.sort((a, b) => trackOrder.indexOf(a.kind) - trackOrder.indexOf(b.kind));
    const clipAtPlayhead =
        project.clips.find(
            (clip) =>
                clip.kind !== "subtitle" &&
                clip.startMs + MIN_SPLIT_MS <= playheadMs &&
                playheadMs <= clip.startMs + clip.durationMs - MIN_SPLIT_MS,
        ) ?? null;
    const selectedClip = project.clips.find((clip) => clip.id === selectedClipId) ?? null;

    const handleSplitAtPlayhead = () => {
        if (!clipAtPlayhead) return;
        dispatch({ op: "splitClip", payload: { id: clipAtPlayhead.id, splitAtMs: playheadMs } });
    };
    const handleDeleteSelected = () => {
        if (!selectedClip) return;
        dispatch({ op: "removeClip", payload: { id: selectedClip.id } });
        selectClip(null);
    };
    const handleScrub = (ms: number) => {
        setTransportMs(Math.max(0, Math.min(visualEndMs, Math.round(ms))));
    };
    const handleFitWidth = () => {
        const availViewport = Math.max(320, viewportWidth - labelWidth);
        setZoomLevel(getFitTimelineZoom(visualEndMs, availViewport));
    };
    const handleAddTrack = (kind: TimelineTrackKind) => {
        setAddMenuOpen(false);
        dispatch({ op: "addTrack", payload: { kind } });
    };
    const handleRemoveTrack = (trackId: string) => {
        dispatch({ op: "removeTrack", payload: { trackId } });
        // 选中片段若落在被删轨道上，需同步清空，否则留下悬挂选中态。
        if (selectedClipId) {
            const clip = project.clips.find((c) => c.id === selectedClipId);
            if (clip && clip.trackId === trackId) selectClip(null);
        }
    };
    const handleToggleTrackFlag = (trackId: string, flag: "visible" | "muted", value: boolean) => {
        dispatch({ op: "setTrackFlag", payload: { trackId, flag, value } });
    };

    const handleRemoveTrackBlocked = (kind: TimelineTrack["kind"]) => {
        setRemoveBlockedHint({ id: Date.now(), text: trackRemoveBlockedReason(kind) });
    };

    return (
        <div className="relative flex h-full min-h-0 flex-col bg-[var(--director-sequencer-surface)]">
            {/* 工具条：左侧编辑工具，右侧缩放/时码（撤销/重做在宿主顶栏） */}
            <div className="editor-timeline-toolbar flex h-10 shrink-0 items-center gap-2 border-b border-[var(--director-sequencer-border)] bg-[var(--director-sequencer-surface-raised)] px-3">
                {toolbarLeading}
                {/* 工具模式：选择 / 剃刀 */}
                <div className="flex items-center gap-0.5 rounded-md bg-[var(--director-control-hover)] p-0.5">
                    <button
                        type="button"
                        aria-label="选择工具"
                        aria-pressed={activeTool === "select"}
                        title="选择工具"
                        onClick={() => setActiveTool("select")}
                        className={`grid size-6 place-items-center rounded-[6px] transition-colors ${
                            activeTool === "select" ? TOOL_FG_ACTIVE : TOOL_FG_IDLE
                        }`}
                    >
                        <MousePointer2 className="size-4" />
                    </button>
                    <button
                        type="button"
                        aria-label="剃刀工具"
                        aria-pressed={activeTool === "razor"}
                        title="剃刀工具：点击片段在光标处分割"
                        onClick={() => setActiveTool((tool) => (tool === "razor" ? "select" : "razor"))}
                        className={`grid size-6 place-items-center rounded-[6px] transition-colors ${
                            activeTool === "razor" ? TOOL_FG_ACTIVE : TOOL_FG_IDLE
                        }`}
                    >
                        <Slice className="size-4" />
                    </button>
                </div>
                <div className="mx-1 h-5 w-px bg-[var(--director-sequencer-border)]" />
                {/* 在播放头分割当前片段 */}
                <button
                    type="button"
                    aria-label="在播放头分割"
                    disabled={!clipAtPlayhead}
                    title="在播放头分割片段"
                    onClick={handleSplitAtPlayhead}
                    className={`grid size-7 place-items-center rounded-md ${TOOL_FG_IDLE} disabled:cursor-not-allowed disabled:opacity-40`}
                >
                    <Scissors className="size-4" />
                </button>
                {/* 删除选中片段 */}
                <button
                    type="button"
                    aria-label="删除选中片段"
                    disabled={!selectedClip}
                    title="删除选中片段"
                    onClick={handleDeleteSelected}
                    className={`grid size-7 place-items-center rounded-md ${TOOL_FG_IDLE} disabled:cursor-not-allowed disabled:opacity-40`}
                >
                    <Trash2 className="size-4" />
                </button>
                <div className="mx-1 h-5 w-px bg-[var(--director-sequencer-border)]" />
                {/* 吸附开关 */}
                <button
                    type="button"
                    aria-label="吸附"
                    aria-pressed={snapEnabled}
                    title="吸附（拖动与时间刻度对齐）"
                    onClick={() => setSnapEnabled((v) => !v)}
                    className={`grid size-7 place-items-center rounded-md transition-colors ${
                        snapEnabled ? TOOL_FG_ACTIVE : TOOL_FG_IDLE
                    }`}
                >
                    <Magnet className="size-4" />
                </button>
                {/* 新增轨道 */}
                <div className="relative">
                    <button
                        type="button"
                        aria-label="新增轨道"
                        aria-expanded={addMenuOpen}
                        title="新增轨道"
                        onClick={() => setAddMenuOpen((v) => !v)}
                        className={`grid size-7 place-items-center rounded-md ${TOOL_FG_IDLE}`}
                    >
                        <Plus className="size-4" />
                    </button>
                    {addMenuOpen && (
                        <>
                            <div className="fixed inset-0 z-40" onClick={() => setAddMenuOpen(false)} />
                            <div className="absolute left-0 top-8 z-50 min-w-32 overflow-hidden rounded-lg border border-[var(--director-sequencer-border)] bg-[var(--director-sequencer-surface-raised)] py-1 shadow-xl">
                                <button
                                    type="button"
                                    onClick={() => handleAddTrack("video")}
                                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs ${TOOL_FG_IDLE}`}
                                >
                                    <Film className="size-3.5" />
                                    视频轨道
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleAddTrack("audio")}
                                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs ${TOOL_FG_IDLE}`}
                                >
                                    <Music2 className="size-3.5" />
                                    音频轨道
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleAddTrack("subtitle")}
                                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs ${TOOL_FG_IDLE}`}
                                >
                                    <Subtitles className="size-3.5" />
                                    字幕轨道
                                </button>
                            </div>
                        </>
                    )}
                </div>
                {toolbarActions}
                <div className="flex-1" />
                {/* 播放头时码 */}
                <span className="w-16 text-right text-xs tabular-nums text-[var(--director-dock-fg)]">{formatTimelineTime(playheadMs)}</span>
                <span className="text-xs tabular-nums text-[var(--director-dock-fg)]">片段 {project.clips.length}</span>
                <div className="mx-1 h-5 w-px bg-[var(--director-sequencer-border)]" />
                {/* 适应宽度 */}
                <button
                    type="button"
                    aria-label="适应宽度"
                    title="适应宽度"
                    onClick={handleFitWidth}
                    className={`grid size-7 place-items-center rounded-md ${TOOL_FG_IDLE}`}
                >
                    <Maximize className="size-4" />
                </button>
                <button
                    type="button"
                    aria-label="缩小时间线"
                    title="缩小时间线"
                    onClick={() => setZoomLevel((z) => zoomOut(z))}
                    className={`grid size-7 place-items-center rounded-md ${TOOL_FG_IDLE}`}
                >
                    <ZoomOut className="size-4" />
                </button>
                <span className="w-10 text-center text-xs tabular-nums text-[var(--director-dock-fg)]">{Math.round(zoomLevel * 100)}%</span>
                <button
                    type="button"
                    aria-label="放大时间线"
                    title="放大时间线"
                    onClick={() => setZoomLevel((z) => zoomIn(z))}
                    className={`grid size-7 place-items-center rounded-md ${TOOL_FG_IDLE}`}
                >
                    <ZoomIn className="size-4" />
                </button>
            </div>

            {/* 时间线主体 */}
            <div ref={containerRef} className="director-scroll min-h-0 flex-1 overflow-auto bg-[var(--director-sequencer-surface)]" data-canvas-no-zoom>
                {project.clips.length === 0 && !showEmptyTracks ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-[var(--director-dock-fg)]">
                        <Scissors className="size-8" />
                        <p className="text-sm">从素材库加入素材后即可开始剪辑</p>
                    </div>
                ) : (
                    <div className="relative min-w-full" style={{ width: contentWidth }}>
                        <TimelineRuler
                            labelWidth={labelWidth}
                            pxPerMs={pxPerMs}
                            endMs={visualEndMs}
                            playheadMs={playheadMs}
                            snapEnabled={snapEnabled}
                            onScrub={handleScrub}
                        />
                        {displayTracks.map((track) => (
                                <div key={track.id}>
                                        <TrackRow
                                            key={track.id}
                                            track={track}
                                            label={trackLabels?.[track.kind]}
                                            labelWidth={labelWidth}
                                            emptyContent={emptyTrackContent?.(track)}
                                            renderClipThumbnail={renderClipThumbnail}
                                            project={project}
                                            pxPerMs={pxPerMs}
                                            onGesture={previewGesture}
                                            onCommit={commitGesture}
                                            onCancel={cancelGesture}
                                            selectedClipId={selectedClipId}
                                            razorActive={activeTool === "razor"}
                                            snapEnabled={snapEnabled}
                                            playheadMs={playheadMs}
                                            onSelectClip={selectClip}

                                            removable={project.tracks.filter((t) => t.kind === track.kind).length > 1}
                                             onRemoveTrack={handleRemoveTrack}
                                             onRemoveBlocked={handleRemoveTrackBlocked}
                                            onToggleTrackFlag={handleToggleTrackFlag}
                                            onSplitClip={(clipId, splitAtMs) =>
                                                dispatch({ op: "splitClip", payload: { id: clipId, splitAtMs } })
                                            }
                                        />
                                    {renderAfterTrack?.(track, { pxPerMs, labelWidth })}
                                </div>
                            ))}

                        {/* 播放头：贯穿标尺与全部轨道，与标尺拖动同源（视觉/音频/字幕均覆盖） */}
                        <div
                            aria-hidden
                            className="editor-timeline-playhead pointer-events-none absolute inset-y-0 z-[14] w-px bg-[var(--director-danger)]"
                            style={{ left: labelWidth + playheadMs * pxPerMs }}
                        >
                            <div className="editor-timeline-playhead-marker absolute -left-[5px] top-0 size-2.5 rotate-45 rounded-[2px] bg-[var(--director-danger)]" />
                        </div>
                    </div>
                )}

            {/* 点击不可移除轨道 X 时的原因提示（短暂居中浮现，不拦截交互） */}
            {removeBlockedHint && (
                <div
                    key={removeBlockedHint.id}
                    role="status"
                    aria-live="polite"
                    className="pointer-events-none absolute left-1/2 top-12 z-50 -translate-x-1/2 whitespace-nowrap rounded-md border border-[var(--director-sequencer-border)] bg-[var(--director-sequencer-surface-raised)] px-3 py-1.5 text-xs text-[var(--director-dock-fg-strong)] shadow-lg"
                >
                    {removeBlockedHint.text}
                </div>
            )}
            </div>
        </div>
    );
}

function TimelineRuler({
    labelWidth,
    pxPerMs,
    endMs,
    playheadMs,
    snapEnabled,
    onScrub,
}: {
    labelWidth: number;
    pxPerMs: number;
    endMs: number;
    playheadMs: number;
    snapEnabled: boolean;
    onScrub: (ms: number) => void;
}) {
    const step = getRulerTickStep(pxPerMs);
    const ticks: number[] = [];
    for (let t = 0; t <= endMs; t += step) ticks.push(t);
    const areaRef = useRef<HTMLDivElement | null>(null);
    const dragPointerRef = useRef<number | null>(null);
    const moveTo = (clientX: number) => {
        const rect = areaRef.current!.getBoundingClientRect();
        let ms = (clientX - rect.left) / pxPerMs;
        if (snapEnabled) ms = Math.round(ms / SNAP_MS) * SNAP_MS;
        onScrub(ms);
    };
    return (
        <div className="sticky top-0 z-10 flex h-6 shrink-0 w-full items-end border-b border-[var(--director-sequencer-border)] bg-[var(--director-sequencer-surface-raised)]">
            {/* 左侧空白列与轨道标签列同宽，保证 0ms 刻度和片段绘制区域使用同一坐标原点。 */}
            <div style={{ width: labelWidth }} className="editor-track-label sticky left-0 z-10 shrink-0 self-stretch border-r border-[var(--director-sequencer-border)] bg-[var(--director-sequencer-surface-raised)]">
                {/* 当前播放头时码，跟随拖动实时刷新 */}
                <span className="absolute bottom-1 right-2 text-[10px] tabular-nums text-[var(--director-danger)]">{formatTimelineTime(playheadMs)}</span>
            </div>
            <div
                ref={areaRef}
                role="slider"
                aria-label="播放头"
                aria-valuemin={0}
                aria-valuemax={Math.round(endMs)}
                aria-valuenow={Math.round(playheadMs)}
                aria-orientation="horizontal"
                className="relative h-full flex-1 cursor-col-resize select-none touch-none"
                onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    dragPointerRef.current = e.pointerId;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    moveTo(e.clientX);
                }}
                onPointerMove={(e) => {
                    if (dragPointerRef.current === e.pointerId) moveTo(e.clientX);
                }}
                onPointerUp={() => {
                    dragPointerRef.current = null;
                }}
                onPointerCancel={() => {
                    dragPointerRef.current = null;
                }}
            >
                {ticks.map((t) => (
                    <div key={t} className="absolute bottom-0" style={{ left: t * pxPerMs - 1 }}>
                        <div className="h-2 w-px bg-[var(--director-sequencer-muted)]" />
                        <span className="editor-timeline-ruler-label absolute bottom-2.5 left-1 whitespace-nowrap text-[10px] tabular-nums text-[var(--director-dock-fg)]">{formatTimelineTime(t)}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}

function TrackRow({
    labelWidth, label, emptyContent,
    renderClipThumbnail,
    track,
    project,
    pxPerMs,
    onGesture,
    onCommit,
    onCancel,
    selectedClipId,
    onSelectClip,
    razorActive,
    snapEnabled,
    playheadMs,
    onSplitClip,
    removable,
    onRemoveTrack,
    onRemoveBlocked,
    onToggleTrackFlag,
}: {
    labelWidth: number; label?: string; emptyContent?: ReactNode;
    renderClipThumbnail?: (clip: TimelineClip) => ReactNode;
    track: TimelineTrack;
    project: TimelineProject;
    pxPerMs: number;
    onGesture: (cmd: { op: string; payload: unknown }) => void;
    onCommit: () => void;
    onCancel: () => void;
    selectedClipId: string | null;
    onSelectClip: (id: string | null) => void;
    razorActive: boolean;
    snapEnabled: boolean;
    playheadMs: number;
    onSplitClip: (clipId: string, splitAtMs: number) => void;
    removable: boolean;
    onRemoveTrack: (trackId: string) => void;
    onRemoveBlocked: (kind: TimelineTrack["kind"]) => void;
    onToggleTrackFlag: (trackId: string, flag: "visible" | "muted", value: boolean) => void;
}) {
    const clips = project.clips.filter((c) => c.trackId === track.id);
    return (
        <div data-editor-track={track.kind} className="group flex h-16 border-b border-[var(--director-sequencer-border)]">
            <div style={{ width: labelWidth }} className="editor-track-label sticky left-0 z-10 flex shrink-0 items-center gap-1 border-r border-[var(--director-sequencer-border)] bg-[var(--director-sequencer-surface-raised)] px-2">
                <TrackBadge kind={track.kind} />
                <div className="min-w-0 flex-1">
                    <div
                        className={`truncate text-xs font-medium ${
                            track.visible === false
                                ? "text-[var(--director-dock-fg)]"
                                : "text-[var(--director-dock-fg-strong)]"
                        }`}
                    >
                        {label || track.label}
                    </div>
                    <div className="editor-timeline-track-count text-[10px] text-[var(--director-dock-fg)]">{clips.length} 个片段</div>
                </div>
                <button
                    type="button"
                    aria-label={track.visible === false ? "显示轨道" : "隐藏轨道"}
                    title={track.visible === false ? "显示轨道" : "隐藏轨道"}
                    aria-pressed={track.visible === false}
                    onClick={() => onToggleTrackFlag(track.id, "visible", track.visible === false)}
                    className={`grid size-6 shrink-0 place-items-center rounded-md transition-colors ${
                        track.visible === false
                            ? "bg-[var(--director-control-hover)] text-[var(--director-dock-fg-strong)]"
                            : "text-[var(--director-dock-fg)] hover:bg-[var(--director-control-hover)]"
                    }`}
                >
                    {track.visible === false ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </button>
                <button
                    type="button"
                    aria-label={track.muted ? "取消静音" : "静音轨道"}
                    title={track.muted ? "取消静音" : "静音轨道"}
                    aria-pressed={track.muted === true}
                    onClick={() => onToggleTrackFlag(track.id, "muted", !track.muted)}
                    className={`grid size-6 shrink-0 place-items-center rounded-md transition-colors ${
                        track.muted === true
                            ? "bg-[var(--director-control-hover)] text-[var(--director-dock-fg-strong)]"
                            : "text-[var(--director-dock-fg)] hover:bg-[var(--director-control-hover)]"
                    }`}
                >
                    {track.muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
                </button>
                <button
                    type="button"
                    aria-label={`移除轨道 ${track.label}`}
                    title={removable ? "移除轨道" : trackRemoveBlockedReason(track.kind)}
                    onClick={() => (removable ? onRemoveTrack(track.id) : onRemoveBlocked(track.kind))}
                    className={`grid size-6 shrink-0 place-items-center rounded-md transition-opacity ${
                        removable
                            ? "text-[var(--director-dock-fg)] opacity-0 hover:bg-[var(--director-control-hover)] hover:text-[var(--director-danger)] focus-visible:opacity-100 group-hover:opacity-100"
                            : "cursor-not-allowed text-[var(--director-dock-fg)] opacity-40 hover:bg-[var(--director-control-hover)] hover:opacity-100 focus-visible:opacity-100"
                    }`}
                >
                    <X className="size-3.5" />
                </button>
            </div>
            <div
                className={`relative flex-1 overflow-hidden bg-[var(--director-sequencer-grid)] transition-opacity ${
                    razorActive ? "cursor-crosshair" : ""
                } ${track.visible === false ? "opacity-40" : ""}`}
                onPointerDown={(e) => {
                    if (razorActive) return;
                    if (e.target === e.currentTarget) onSelectClip(null);
                }}
            >
                {!clips.length ? emptyContent : null}
                {clips.map((clip) => (
                    <ClipItem
                        key={clip.id}
                        clip={clip}
                        renderClipThumbnail={renderClipThumbnail}
                        pxPerMs={pxPerMs}
                        onGesture={onGesture}
                        onCommit={onCommit}
                        onCancel={onCancel}
                        selected={selectedClipId === clip.id}
                        onSelectClip={onSelectClip}
                        razorActive={razorActive}
                        snapEnabled={snapEnabled}
                        playheadMs={playheadMs}
                        clips={project.clips}
                        onSplitClip={onSplitClip}
                    />
                ))}
            </div>
        </div>
    );
}

function TrackBadge({ kind }: { kind: TimelineTrack["kind"] }) {
    const cls =
        kind === "video" || kind === "image"
            ? "text-[var(--director-dock-fg)]"
            : kind === "audio"
              ? "text-[var(--director-success)]"
              : "text-[var(--director-warning)]";
    return (
        <div className={`grid size-6 shrink-0 place-items-center rounded-md bg-[var(--director-dock-active-surface)] ${cls}`} title={kind}>
            {kind === "subtitle" ? <Subtitles className="size-3.5" /> : kind === "audio" ? <Music2 className="size-3.5" /> : <Film className="size-3.5" />}
        </div>
    );
}

