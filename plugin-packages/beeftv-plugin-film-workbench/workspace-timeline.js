/** A sequence overview: seek and inspect the existing draft without another editing engine. */
export function createSequenceTimeline(host) {
  const { React, Thumbnail, SourceAudio } = host;
  const { createElement: h, useEffect, useRef, useState } = React;
  const time = ms => `${Math.floor(ms / 60000)}:${(ms / 1000 % 60).toFixed(1).padStart(4, "0")}`;
  const button = (label, onClick, props = {}) => h("button", { type: "button", onClick, ...props }, label);

  return function SequenceTimeline({ state, busy, onSeek }) {
    const { project, transportMs, setTransportMs, selectClip } = state;
    const viewport = useRef(null);
    const [width, setWidth] = useState(600), [zoom, setZoom] = useState(false);
    const labelWidth = 96, duration = Math.max(1, project.durationMs);
    useEffect(() => {
      const element = viewport.current;
      const resize = () => setWidth(Math.max(160, element.clientWidth - labelWidth));
      resize();
      const observer = new ResizeObserver(resize); observer.observe(element);
      return () => observer.disconnect();
    }, []);
    const pxPerMs = width / (zoom ? Math.min(20000, duration) : duration);
    const trackWidth = Math.max(width, duration * pxPerMs);
    const tickMs = zoom ? 5000 : Math.max(1000, Math.ceil(duration / 10000) * 1000);
    const ticks = Array.from({ length: Math.ceil(duration / tickMs) }, (_, index) => index * tickMs);
    const videos = project.clips.filter(clip => clip.kind === "video");
    const subtitles = project.clips.filter(clip => clip.kind === "subtitle");
    const open = clip => { onSeek(); selectClip(clip.id); setTransportMs(clip.startMs); };
    const label = text => h("div", { className: "film-sequence-label", style: { width: labelWidth } }, text);
    const row = (name, clips, kind) => h("div", { className: "film-sequence-row", "data-kind": kind }, label(name),
      h("div", { className: "film-sequence-track", style: { width: trackWidth } }, clips.length ? clips.map((clip, index) =>
        button(h(React.Fragment, null, kind === "video" && clip.directMedia?.storageKey ? h(Thumbnail, { storageKey: clip.directMedia.storageKey }) : null,
          h("span", { className: "film-sequence-title" }, kind === "subtitle" ? clip.text : `${index + 1} · ${clip.title || name}`)), () => open(clip),
        { key: clip.id, className: "film-sequence-clip", "aria-label": `定位 ${clip.title || clip.text || name}`,
          "aria-pressed": state.selectedClipId === clip.id, title: clip.title || clip.text || name,
          style: { left: clip.startMs * pxPerMs, width: Math.max(1, clip.durationMs * pxPerMs) } }))
        : h("span", { className: "film-track-empty" }, "载入生成分镜后显示")));

    return h("section", { className: "film-finish-timeline", "aria-label": "剪辑时间线" },
      h("header", { className: "film-sequence-heading" }, h("h2", null, "时间轴"), h("span", { className: "film-time" }, `${time(transportMs)} / ${time(project.durationMs)}`),
        h("div", { className: "film-sequence-zoom" }, [[false, "全片刻度"], [true, "20秒刻度"]].map(([value, text]) =>
          button(text, () => setZoom(value), { key: text, "aria-pressed": zoom === value })),
          button("撤销", state.undo, { disabled: busy || !state.history?.undoStack.length }),
          button("重做", state.redo, { disabled: busy || !state.history?.redoStack.length }))),
      h("div", { className: "film-sequence-scroll", ref: viewport },
        h("div", { className: "film-sequence-body", style: { width: trackWidth + labelWidth } },
          h("div", { className: "film-sequence-ruler" }, label("秒"), h("div", { style: { width: trackWidth } }, ticks.map(ms =>
            h("span", { key: ms, style: { left: ms * pxPerMs } }, Math.round(ms / 1000))))),
          row("画面", videos, "video"),
          project.tracks.filter(track => track.kind === "video").map(track => h(SourceAudio, { key: track.id, track, labelWidth, pxPerMs, onSeek })),
          subtitles.length ? row("字幕", subtitles, "subtitle") : null,
          project.tracks.filter(track => track.kind === "audio").flatMap(track => {
            const clips = project.clips.filter(clip => clip.trackId === track.id);
            return clips.length ? [h(React.Fragment, { key: track.id }, row(track.label || "背景音乐", clips, "audio"))] : [];
          }),
          h("div", { className: "film-sequence-cursor", style: { left: labelWidth + Math.min(transportMs, duration) * pxPerMs } }))),
      h("div", { className: "film-sequence-seek" }, h("span", { className: "film-help" }, "定位"), h("input", { type: "range", min: 0,
        max: project.durationMs / 1000 || 1, step: .01, value: transportMs / 1000, "aria-label": "时间轴定位（秒）", disabled: !videos.length,
        onChange: event => { onSeek(); setTransportMs(Math.round(Number(event.target.value) * 1000)); } })));
  };
}
