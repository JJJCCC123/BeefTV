import { buildFilmTimeline, defaultSettings, filmMusicClips, inputRows, orderedVideos } from "./model.mjs";

/** Merge returned shots in storyboard order without rebuilding edits on unchanged media. */
export function fillEditingTimeline(previous, rows) {
  const oldVideos = previous.clips.filter(clip => clip.kind === "video").sort((a, b) => a.startMs - b.startMs);
  const byNode = new Map();
  for (const clip of oldVideos) byNode.set(clip.nodeId, [...byNode.get(clip.nodeId) || [], clip]);
  const usedIds = new Set(previous.clips.map(clip => clip.id));
  const trackId = previous.tracks.find(track => track.kind === "video")?.id || "video";
  const videos = [], unchanged = new Set();
  let startMs = 0;
  for (const row of rows) {
    const group = byNode.get(row.nodeId) || [], old = group[0];
    if (!row.ready && !old) continue;
    const same = old && (!row.ready || group.every(clip => clip.directMedia?.storageKey === row.storageKey));
    if (same) group.forEach(clip => unchanged.add(clip.id));
    let id = old?.id || `film-video-${row.nodeId}`;
    if (!old) { while (usedIds.has(id)) id += "-new"; usedIds.add(id); }
    const replacements = same ? group : [{
      id, kind: "video", nodeId: row.nodeId, trackId: old?.trackId || trackId, title: row.title,
      durationMs: row.durationMs, sourceStartMs: 0, sourceDurationMs: row.sourceDurationMs,
      volume: old?.volume ?? 1,
      directMedia: { id: row.nodeId, kind: "video", title: row.title, storageKey: row.storageKey, durationMs: row.sourceDurationMs },
    }];
    for (const clip of replacements) {
      videos.push({ ...clip, startMs });
      startMs += clip.durationMs;
    }
  }
  if (JSON.stringify(videos) === JSON.stringify(oldVideos)) return previous;
  const moved = new Map(videos.map(clip => [clip.id, clip]));
  const others = previous.clips.filter(clip => clip.kind !== "video" && clip.trackId !== "film-bgm").flatMap(clip => {
    const anchor = oldVideos.find(video => video.startMs <= clip.startMs && clip.startMs < video.startMs + video.durationMs);
    if (!anchor) return [clip];
    const next = moved.get(anchor.id);
    if (!next || clip.kind === "subtitle" && !unchanged.has(anchor.id)) return [];
    return [{ ...clip, startMs: clip.startMs + next.startMs - anchor.startMs }];
  });
  const tracks = previous.tracks.some(track => track.id === trackId) ? previous.tracks
    : [{ id: trackId, kind: "video", label: "视频", order: 0 }, ...previous.tracks];
  return replaceEditingMusic({ ...previous, tracks, clips: [...videos, ...others], durationMs: startMs }, editingMusic(previous));
}

/** The editing shelf contains workflow generation segments, including explicit pending results. */
export function editingVideoChoices(canvas) {
  return orderedVideos((canvas.nodes || []).filter(node => node.type === "video"
    && node.metadata?.videoSegmentPlan && typeof node.metadata.videoSegmentPlan === "object" && !Array.isArray(node.metadata.videoSegmentPlan)))
    .map(node => ({ node, selected: true }));
}

export function editingTimeline(nodes, resources, order, resourceKey) {
  const timeline = buildFilmTimeline(inputRows(nodes, resources, order, resourceKey), defaultSettings());
  timeline.clips = timeline.clips.map(clip => ({ ...clip, title: nodes.find(node => node.id === clip.nodeId)?.title,
    sourceDurationMs: clip.sourceDurationMs }));
  timeline.tracks.push({ id: "subtitles", kind: "subtitle", label: "字幕", order: 1 });
  return timeline;
}

/** A source transcript is clipped and offset to the edited clip, never the source-video position. */
export function editedSubtitleEntries(segments, clip) {
  const sourceStart = clip.sourceStartMs || 0;
  const sourceEnd = sourceStart + clip.durationMs;
  return segments.filter(segment => segment.text?.trim() && segment.endMs > sourceStart && segment.startMs < sourceEnd)
    .map((segment, index) => ({ index: index + 1,
      startMs: clip.startMs + Math.max(0, segment.startMs - sourceStart),
      endMs: clip.startMs + Math.min(clip.durationMs, segment.endMs - sourceStart), text: segment.text.trim() }));
}

export function safeFilmName(title) {
  return (title || "完整成片").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/\.mp4$/i, "").trim() || "完整成片";
}

export function replaceEditingSubtitles(timeline, entries) {
  const track = timeline.tracks.find(item => item.kind === "subtitle");
  if (!track) throw new Error("剪辑稿缺少字幕轨道");
  const clips = timeline.clips.filter(clip => clip.kind !== "subtitle").concat(entries.map((entry, index) => ({
    id: `film-subtitle-${index}`, nodeId: "film-transcription", kind: "subtitle", trackId: track.id,
    startMs: entry.startMs, durationMs: entry.endMs - entry.startMs, text: entry.text,
  })));
  return { ...timeline, clips, output: { ...timeline.output, burnSubtitles: true } };
}

export function editingMusic(timeline) {
  const clip = timeline.clips.find(item => item.trackId === "film-bgm" && item.kind === "audio");
  return clip ? { storageKey: clip.directMedia.storageKey, name: clip.directMedia.title,
    durationMs: clip.directMedia.durationMs, volume: clip.volume ?? 0.25 } : null;
}

export function replaceEditingMusic(timeline, music) {
  const tracks = timeline.tracks.filter(track => track.id !== "film-bgm");
  const clips = timeline.clips.filter(clip => clip.trackId !== "film-bgm");
  const durationMs = Math.max(0, ...clips.map(clip => clip.startMs + clip.durationMs));
  if (music) {
    tracks.push({ id: "film-bgm", kind: "audio", label: "背景音乐", order: 2 });
    clips.push(...filmMusicClips(music, durationMs || music.durationMs, music.volume, true, "film-bgm"));
  }
  return { ...timeline, tracks, clips };
}

export function reloadEditingTimeline(previous, next) {
  const muted = previous.tracks.find(track => track.kind === "video")?.muted;
  return replaceEditingMusic({ ...next, output: { ...next.output, ...previous.output },
    tracks: next.tracks.map(track => track.kind === "video" ? { ...track, muted } : track) }, editingMusic(previous));
}

export function editingSourcesMatch(timeline, rows) {
  const videos = timeline.clips.filter(clip => clip.kind === "video").sort((a, b) => a.startMs - b.startMs);
  const sources = videos.filter((clip, index) => !index || clip.nodeId !== videos[index - 1].nodeId
    || clip.directMedia?.storageKey !== videos[index - 1].directMedia?.storageKey);
  return sources.length === rows.length && sources.every((clip, index) => clip.nodeId === rows[index].nodeId
    && clip.directMedia?.storageKey === rows[index].storageKey);
}

export async function automaticFilmOperation(canvasId, rows) {
  const source = JSON.stringify([canvasId, rows.map(row => [row.nodeId, row.storageKey, row.durationMs])]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return `film-auto-${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
}
