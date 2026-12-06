export const FILM_NODE_TYPE = "film-workbench";

export function defaultSettings() {
  return {
    ratio: "source", resolution: "source", fps: 30, fileName: "完整成片",
    originalVolume: 1, musicVolume: 0.25, musicLoop: true,
    subtitles: { enabled: false, srt: "" }, music: null,
  };
}

export function readSettings(value) {
  const defaults = defaultSettings();
  return { ...defaults, ...value, subtitles: { ...defaults.subtitles, ...value?.subtitles } };
}

// 沿用原导出台的 SRT 时码与逐条校验，秒只在此边界转换为宿主毫秒。
export function parseFilmSrt(text) {
  if (!text.trim()) return [];
  const timestamp = "(\\d{2,}):(\\d{2}):(\\d{2})[,.](\\d{3})";
  const timing = new RegExp(`^${timestamp}\\s*-->\\s*${timestamp}$`);
  const seconds = values => Number(values[0]) * 3600 + Number(values[1]) * 60 + Number(values[2]) + Number(values[3]) / 1000;
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim().split(/\n\s*\n/).map((block, index) => {
    const lines = block.trim().split("\n");
    if (/^\d+$/.test(lines[0])) lines.shift();
    const match = timing.exec(lines.shift() || "");
    if (!match || [match[2], match[3], match[6], match[7]].some(value => Number(value) > 59)) throw new Error(`第 ${index + 1} 条字幕时间格式无效`);
    return { start: seconds(match.slice(1, 5)), end: seconds(match.slice(5, 9)), text: lines.join("\n").trim() };
  });
}

export function validateCues(cues, duration) {
  if (cues.length > 20000) throw new Error("字幕不能超过 20000 条");
  for (const [index, cue] of cues.entries()) {
    if (![cue.start, cue.end].every(Number.isFinite) || cue.start < 0 || cue.end <= cue.start || cue.end > duration + 0.05
      || index > 0 && cue.start < cues[index - 1].end - 0.001 || !cue.text || cue.text.length > 4000) {
      throw new Error(`第 ${index + 1} 条字幕有重叠、空内容或超出成片时长`);
    }
  }
}

export function filmDimensions(width, height, settings) {
  if (!(width > 0 && height > 0)) throw new Error("首段视频的尺寸尚未就绪");
  const pair = settings.ratio === "source" ? [width, height] : settings.ratio.split(":").map(Number);
  const aspect = pair[0] / pair[1];
  const short = settings.resolution === "source" ? Math.min(width, height, 1920 / Math.max(aspect, 1 / aspect)) : Number(settings.resolution.replace("p", ""));
  return { width: Math.max(2, Math.round((aspect >= 1 ? short * aspect : short) / 2) * 2), height: Math.max(2, Math.round((aspect >= 1 ? short : short / aspect) / 2) * 2) };
}

export function orderedVideos(nodes, order = []) {
  const ranks = new Map(order.map((id, index) => [id, index]));
  return nodes.filter(node => node.type === "video").map((node, index) => ({ node, index })).sort((a, b) => {
    if (ranks.has(a.node.id) || ranks.has(b.node.id)) return (ranks.get(a.node.id) ?? Infinity) - (ranks.get(b.node.id) ?? Infinity);
    const ap = a.node.metadata?.videoSegmentPlan, bp = b.node.metadata?.videoSegmentPlan;
    if (Number.isFinite(ap?.sourceVideoNumber) && Number.isFinite(bp?.sourceVideoNumber)) {
      return ap.sourceVideoNumber - bp.sourceVideoNumber || (ap.subsegmentIndex || 1) - (bp.subsegmentIndex || 1);
    }
    return a.index - b.index;
  }).map(({ node }) => node);
}

export function inputRows(nodes, resources, order = [], resourceKey = node => node.metadata?.storageKey || "") {
  let startMs = 0;
  return orderedVideos(nodes, order).map((node, index) => {
    const storageKey = resourceKey(node), source = resources[storageKey];
    const sourceDurationMs = source?.durationMs || 0;
    const plannedSeconds = node.metadata?.videoSegmentPlan?.durationSeconds;
    const plannedMs = Number.isFinite(plannedSeconds) && plannedSeconds > 0 ? Math.round(plannedSeconds * 1000) : 0;
    const durationMs = plannedMs || sourceDurationMs;
    const phase = node.metadata?.taskOutcome?.phase;
    const pending = ["running", "fetching", "retrievable"].includes(phase);
    const problem = pending ? "新视频正在生成或取回" : phase === "failed" ? "本次视频生成失败" : !storageKey ? "等待视频返回" : source?.error || (!source ? "读取视频信息中" : source.status !== "ready" ? "视频尚未就绪" : !sourceDurationMs ? "视频缺少真实时长" : durationMs > sourceDurationMs ? "视频短于本段分镜时长，请核对返回片段" : "");
    const row = { nodeId: node.id, title: node.title || `片段 ${index + 1}`, label: node.metadata?.videoSegmentPlan?.videoLabel || String(index + 1).padStart(2, "0"),
      storageKey, durationMs, sourceDurationMs, startMs, width: source?.width, height: source?.height, problem, ready: !problem };
    startMs += durationMs;
    return row;
  });
}

export function renderSignature(rows, settings) {
  return JSON.stringify({ clips: rows.map(({ nodeId, storageKey, durationMs }) => ({ nodeId, storageKey, durationMs })), settings });
}

export function filmMusicClips(music, durationMs, volume = 0.25, loop = true, trackId = "music") {
  if (!music.storageKey?.startsWith("resource:") || !(music.durationMs > 0)) throw new Error("背景音乐尚未上传或缺少真实时长");
  const clips = [];
  for (let startMs = 0, index = 0; startMs < durationMs; startMs += music.durationMs, index++) {
    if (index > 0 && !loop) break;
    if (index >= 20000) throw new Error("背景音乐过短，请换用较长音频");
    clips.push({ id: `${trackId}-${index}`, kind: "audio", nodeId: trackId, trackId, startMs,
      durationMs: Math.min(music.durationMs, durationMs - startMs), sourceStartMs: 0, sourceDurationMs: music.durationMs, volume,
      directMedia: { id: trackId, kind: "audio", title: music.name, storageKey: music.storageKey, durationMs: music.durationMs } });
  }
  return clips;
}

export function buildFilmTimeline(rows, settings) {
  if (!rows.length) throw new Error("先连接需要合并的视频节点");
  const missing = rows.filter(row => !row.ready);
  if (missing.length) throw new Error(`尚有 ${missing.length} 段视频未就绪：${missing.map(row => row.label).join("、")}`);
  if (!settings.fileName.trim() || settings.fileName.length > 100 || /[\\/:*?"<>|\u0000-\u001f]/.test(settings.fileName)) throw new Error("请填写有效文件名");
  if (!["source", "16:9", "9:16", "1:1", "2:3", "3:2"].includes(settings.ratio)
    || !["source", "720p", "1080p"].includes(settings.resolution) || ![24, 25, 30].includes(settings.fps)) throw new Error("画幅、分辨率或帧率无效");
  if ([settings.originalVolume, settings.musicVolume].some(value => !Number.isFinite(value) || value < 0 || value > 1)) throw new Error("音量须在 0 到 100% 之间");
  const tracks = [{ id: "video", kind: "video", label: "视频", order: 0 }];
  let durationMs = 0;
  const clips = rows.map((row, index) => {
    const sourceDurationMs = row.sourceDurationMs || row.durationMs;
    const clip = { id: `video-${index}`, kind: "video", nodeId: row.nodeId, trackId: "video", startMs: durationMs, durationMs: row.durationMs, sourceDurationMs, sourceStartMs: 0, volume: settings.originalVolume,
      directMedia: { id: row.nodeId, kind: "video", title: row.title, storageKey: row.storageKey, durationMs: sourceDurationMs } };
    durationMs += row.durationMs;
    return clip;
  });
  if (settings.subtitles.enabled) {
    const cues = parseFilmSrt(settings.subtitles.srt);
    if (!cues.length) throw new Error("请先导入或编辑带时码的 SRT 字幕");
    validateCues(cues, durationMs / 1000);
    tracks.push({ id: "subtitles", kind: "subtitle", label: "字幕", order: 1 });
    clips.push(...cues.map((cue, index) => ({ id: `subtitle-${index}`, kind: "subtitle", nodeId: "", trackId: "subtitles", startMs: Math.round(cue.start * 1000), durationMs: Math.round((cue.end - cue.start) * 1000), text: cue.text })));
  }
  if (settings.music) {
    tracks.push({ id: "music", kind: "audio", label: "背景音乐", order: 2 });
    clips.push(...filmMusicClips(settings.music, durationMs, settings.musicVolume, settings.musicLoop));
  }
  const dimensions = filmDimensions(rows[0].width, rows[0].height, settings);
  return { version: 2, tracks, clips, durationMs, output: { ...dimensions, fps: settings.fps, sampleRate: 48000, burnSubtitles: settings.subtitles.enabled } };
}
