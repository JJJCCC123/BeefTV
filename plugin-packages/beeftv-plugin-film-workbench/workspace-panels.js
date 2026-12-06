import { parseFilmSrt, validateCues } from "./model.mjs";

/** The editing panels share the timeline commands and never write source canvas nodes. */
export function createWorkspacePanels(host) {
  const { React } = host;
  const { createElement: h, useEffect, useRef, useState } = React;
  const icon = name => host.icons?.[name] ? h(host.icons[name], { key: name, "aria-hidden": true }) : null;
  const button = (label, onClick, props = {}) => h("button", { type: "button", onClick, ...props }, label);
  const field = (label, input) => h("label", { className: "film-field" }, h("span", null, label), input);
  const time = ms => `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${(ms / 1000 % 60).toFixed(2).padStart(5, "0")}`;

  function NumberField({ label, value, change, min = 0, max, step = 0.1, onError }) {
    const [draft, setDraft] = useState(String(value));
    useEffect(() => setDraft(String(value)), [value]);
    return field(label, h("input", { type: "number", "aria-label": label, value: draft, min, max, step,
      onChange: event => setDraft(event.target.value), onBlur: () => {
        try {
          const number = draft.trim() ? Number(draft) : NaN;
          if (!Number.isFinite(number) || number < min || max !== undefined && number > max) throw new Error(`${label}超出有效范围`);
          if (number !== value) change(number);
        } catch (cause) { onError(cause.message); setDraft(String(value)); }
      } }));
  }

  function SubtitleEditor({ state, clip, onError }) {
    const patch = value => state.dispatch({ op: "setClipProperty", payload: { id: clip.id, patch: value } });
    return h("div", { className: "film-panel-group" },
      field("字幕文本", h("textarea", { rows: 3, value: clip.text || "", "aria-label": "字幕文本", onChange: event => patch({ text: event.target.value }) })),
      h("div", { className: "film-field-pair" },
        h(NumberField, { label: "开始时间（秒）", value: clip.startMs / 1000, onError,
          change: value => state.dispatch({ op: "moveClip", payload: { id: clip.id, startMs: Math.round(value * 1000) } }) }),
        h(NumberField, { label: "结束时间（秒）", value: (clip.startMs + clip.durationMs) / 1000, min: (clip.startMs + 10) / 1000, onError,
          change: value => state.dispatch({ op: "trimClip", payload: { id: clip.id, durationMs: Math.round(value * 1000) - clip.startMs } }) })));
  }

  function SubtitlePanel({ state, busy, empty, transcribe, perform, flush, onError }) {
    const { project, dispatch } = state;
    const input = useRef(null);
    const clips = project.clips.filter(clip => clip.kind === "subtitle").sort((a, b) => a.startMs - b.startMs);
    const selected = clips.find(clip => clip.id === state.selectedClipId);
    const style = project.output?.subtitleStyle || {};
    const appearance = patch => dispatch({ op: "film.output", payload: { subtitleStyle: { ...style, ...patch } } });
    const choice = (label, value, options, change) => field(label, h("select", { "aria-label": label, value, disabled: busy,
      onChange: event => change(event.target.value) }, options.map(([value, text]) => h("option", { key: value, value }, text))));
    const loadSrt = async event => {
      const file = event.target.files?.[0]; event.target.value = "";
      if (!file) return;
      await perform(async () => {
        const cues = parseFilmSrt(await file.text()); validateCues(cues, project.durationMs / 1000);
        if (!cues.length) throw new Error("没有读到有效字幕，当前字幕保留");
        dispatch({ op: "film.replaceSubtitles", payload: cues.map((cue, index) => ({ index: index + 1, startMs: Math.round(cue.start * 1000), endMs: Math.round(cue.end * 1000), text: cue.text })) });
        await flush();
      });
    };
    const content = h("section", { className: "film-panel-group film-subtitle-content" }, h("div", { className: "film-section-heading" }, h("h2", null, "自动字幕"), h("span", { className: "film-help" }, "跟随视频声音")),
        button([icon("Captions"), "识别并替换字幕（本地）"], transcribe, { disabled: busy || empty, className: "film-wide", title: "识别视频实际声音，按发音时间生成字幕。安装本地字幕组件后可直接使用。" }),
        h("div", { className: "film-section-heading" }, h("span", { className: "film-help" }, `字幕内容 · ${clips.length} 条`),
          h("div", { className: "film-inline-actions" },
            button(icon("Upload"), () => input.current.click(), { disabled: busy || empty, className: "film-icon-button", "aria-label": "导入 SRT", title: "导入 SRT" }),
            button(icon("Download"), () => void perform(() => host.saveSrt(clips.map((clip, index) => ({ index: index + 1, startMs: clip.startMs, endMs: clip.startMs + clip.durationMs, text: clip.text || "" })))), { disabled: busy || !clips.length, className: "film-icon-button", "aria-label": "导出 SRT", title: "导出 SRT" }))),
        h("div", { className: "film-subtitle-content-scroll" },
        h("div", { className: "film-subtitle-list", "aria-label": "字幕内容列表" }, clips.length ? clips.map(clip => button(
          [h("span", { key: "time", className: "film-time" }, `${time(clip.startMs)} → ${time(clip.startMs + clip.durationMs)}`), h("span", { key: "text" }, clip.text || "空字幕")],
          () => { state.selectClip(clip.id); state.setTransportMs(clip.startMs); },
          { key: clip.id, className: "film-subtitle-row", "aria-pressed": state.selectedClipId === clip.id })) : h("p", { className: "film-help" }, "暂无字幕，可识别或导入 SRT")),
        selected ? h("div", { className: "film-subtitle-editor" }, h(SubtitleEditor, { state, clip: selected, onError })) : null));
    const appearanceControls = h("section", { className: "film-panel-group film-subtitle-appearance" }, h("h2", null, "字幕样式"),
        h("div", { className: "film-subtitle-presets" }, [["plain", "简洁白字"], ["outline", "描边白字"], ["highlight", "高亮字幕"]].map(([preset, label]) =>
          button(label, () => appearance({ preset }), { key: preset, "aria-pressed": (style.preset || "outline") === preset, disabled: busy }))),
        h("div", { className: "film-field-pair" },
          choice("字体", style.fontFamily || "sans-serif", [["sans-serif", "系统黑体"], ["serif", "系统宋体"]], fontFamily => appearance({ fontFamily })),
          choice("字号", style.fontSize || "auto", [["auto", "跟随画面"], [24, "24 px"], [32, "32 px"], [42, "42 px"], [56, "56 px"], [72, "72 px"]],
            value => appearance({ fontSize: value === "auto" ? undefined : Number(value) }))),
        h("div", { className: "film-field-pair" },
          choice("文字颜色", style.color || "white", [["white", "白色"], ["yellow", "黄色"]], color => appearance({ color })),
          choice("字幕位置", style.position || "bottom", [["bottom", "底部居中"], ["center", "画面居中"], ["top", "顶部居中"]], position => appearance({ position }))),
        h("label", { className: "film-field film-field-toggle" }, h("span", null, "自动生成并烧录字幕"), h("input", { type: "checkbox", role: "switch", checked: Boolean(project.output?.burnSubtitles), "aria-label": "烧录字幕", disabled: busy,
          onChange: event => dispatch({ op: "film.output", payload: { burnSubtitles: event.target.checked } }) })),
        h("input", { type: "file", hidden: true, ref: input, accept: ".srt,text/plain", onChange: loadSrt }));
    return h(React.Fragment, null, appearanceControls, content);
  }
  return { SubtitlePanel, icon, button, field, time };
}
