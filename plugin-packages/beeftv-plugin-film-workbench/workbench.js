import { FILM_NODE_TYPE, readSettings, inputRows, renderSignature, buildFilmTimeline, parseFilmSrt, validateCues } from "./model.mjs";

// 宿主注入 React、统一模态壳与工作区 API。创作流程全部留在插件中。
export function createFilmWorkbench(host) {
  const { React, Modal } = host;
  const { createElement: h, useState, useEffect, useRef } = React;
  const button = (text, onClick, props = {}) => h("button", { type: "button", onClick, ...props }, text);
  const field = (label, input) => h("label", { className: "film-field" }, h("span", null, label), input);
  const clock = ms => `${Math.floor(ms / 60000)}:${(ms / 1000 % 60).toFixed(2).padStart(5, "0")}`;

  function useURL(key) {
    const [value, setValue] = useState({ key: "", url: "", error: "" });
    useEffect(() => {
      if (!key) return;
      const controller = new AbortController();
      host.resolveURL(key, controller.signal).then(url => { if (!controller.signal.aborted) setValue({ key, url, error: "" }); }, error => {
        if (!controller.signal.aborted) setValue({ key, url: "", error: error.message });
      });
      return () => controller.abort();
    }, [key]);
    return value.key === key ? value : { url: "", error: "" };
  }

  function FilmNode(props) {
    const { nodeId, projectId, data, updateData, upstreamNodes = [] } = props;
    const [open, setOpen] = useState(false), [tab, setTab] = useState("export");
    const [resources, setResources] = useState({}), [selectedId, setSelectedId] = useState("");
    const [mode, setMode] = useState("shot"), [error, setError] = useState(""), [busy, setBusy] = useState(false), [task, setTask] = useState(null);
    const latest = useRef(props), mounted = useRef(true), locked = useRef(false), fileInput = useRef(null), musicInput = useRef(null), player = useRef(null), playNext = useRef(false);
    latest.current = props;
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const settings = readSettings(data.settings);
    const inputKey = JSON.stringify(upstreamNodes.filter(node => node.type === "video").map(node => [node.id, host.resourceKey(node)]));
    useEffect(() => {
      const controller = new AbortController();
      const keys = [...new Set(upstreamNodes.filter(node => node.type === "video").map(host.resourceKey).filter(Boolean))];
      Promise.all(keys.map(async key => {
        try { return [key, await host.resource(key, controller.signal)]; }
        catch (cause) { return [key, { error: cause.message }]; }
      })).then(entries => { if (!controller.signal.aborted) setResources(Object.fromEntries(entries)); });
      return () => controller.abort();
    }, [inputKey]);
    const rows = inputRows(upstreamNodes, resources, data.order, host.resourceKey);
    const ready = rows.filter(row => row.ready).length, durationMs = rows.reduce((sum, row) => sum + row.durationMs, 0);
    const signature = renderSignature(rows, settings), current = rows.find(row => row.nodeId === selectedId) || rows[0];
    const output = data.output, filmCurrent = Boolean(output && output.signature === signature);
    const source = useURL(open ? mode === "film" ? output?.storageKey : current?.ready ? current.storageKey : "" : "");
    const active = busy || Boolean(data.render && (!task || host.isActive(task)) && !["failed", "cancelled", "succeeded"].includes(data.render.status));
    const apply = patch => latest.current.updateData(patch);
    const configure = patch => { setError(""); apply({ settings: { ...settings, ...patch } }); };

    useEffect(() => { if (player.current) player.current.volume = mode === "film" ? 1 : settings.originalVolume; }, [settings.originalVolume, mode]);
    useEffect(() => {
      const saved = data.render;
      if (!saved?.operationId || saved.taskId || busy) return;
      const controller = new AbortController();
      host.findTask(saved.operationId, projectId, controller.signal).then(result => {
        if (result && !controller.signal.aborted && latest.current.data.render?.operationId === saved.operationId) {
          setTask(result); apply({ render: { ...saved, taskId: result.id, status: result.status } });
        }
      }, cause => { if (!controller.signal.aborted) setError(`恢复合成任务失败：${cause.message}`); });
      return () => controller.abort();
    }, [data.render?.operationId, data.render?.taskId, busy]);

    useEffect(() => {
      const saved = data.render;
      if (!saved?.taskId) return;
      const controller = new AbortController();
      let timer;
      async function poll() {
        try {
          const result = await host.getTask(saved.taskId, controller.signal);
          if (controller.signal.aborted) return;
          setTask(result);
          if (result.status === "succeeded") {
            const media = await host.taskOutput(result, controller.signal);
            if (controller.signal.aborted || latest.current.data.render?.taskId !== saved.taskId) return;
            apply({ render: { ...saved, status: result.status }, output: { ...media, signature: saved.signature, fileName: saved.fileName, taskId: saved.taskId } });
          } else if (result.status === "failed" || result.status === "cancelled") {
            apply({ render: { ...saved, status: result.status } });
            setError(result.error || (result.status === "cancelled" ? "合成已取消" : "合成失败，请查看任务记录"));
          } else timer = setTimeout(poll, 1800);
        } catch (cause) {
          if (!controller.signal.aborted) { setError(`读取合成任务失败：${cause.message}`); timer = setTimeout(poll, 4000); }
        }
      }
      void poll();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [data.render?.taskId]);

    async function compose() {
      if (locked.current || active) return;
      locked.current = true; setBusy(true); setError("");
      try {
        const timeline = buildFilmTimeline(rows, settings);
        if (!projectId) throw new Error("画布尚未保存");
        const old = data.render;
        const operationId = old?.signature === signature && !old.taskId ? old.operationId : `film-${crypto.randomUUID()}`;
        const saved = { operationId, signature, fileName: settings.fileName, status: "submitting" };
        apply({ render: saved });
        let created;
        try { created = await host.render({ projectId, timeline, clientOperationId: operationId }); }
        catch (cause) {
          created = await host.findTask(operationId, projectId);
          if (!created) throw cause;
        }
        if (mounted.current) {
          setTask(created);
          apply({ render: { ...saved, taskId: created.id, status: created.status } });
        }
      } catch (cause) {
        if (mounted.current) { setError(cause.message); const saved = latest.current.data.render; if (saved && !saved.taskId) apply({ render: { ...saved, status: "unconfirmed" } }); }
      } finally { locked.current = false; if (mounted.current) setBusy(false); }
    }

    async function recover() {
      if (locked.current) return;
      locked.current = true; setBusy(true); setError("");
      try {
        const saved = latest.current.data.render;
        const result = await host.findTask(saved.operationId, projectId);
        if (!result) throw new Error("尚未找到原合成任务，可再次查询；不会重复提交");
        if (mounted.current) { setTask(result); apply({ render: { ...saved, taskId: result.id, status: result.status } }); }
      } catch (cause) { if (mounted.current) setError(cause.message); }
      finally { locked.current = false; if (mounted.current) setBusy(false); }
    }

    async function uploadMusic(event) {
      const file = event.target.files?.[0]; event.target.value = "";
      if (!file || locked.current) return;
      locked.current = true; setBusy(true); setError("");
      try { const music = await host.uploadMusic(file); if (mounted.current) configure({ music }); }
      catch (cause) { if (mounted.current) setError(cause.message); }
      finally { locked.current = false; if (mounted.current) setBusy(false); }
    }

    function move(index, offset) {
      const order = rows.map(row => row.nodeId), target = index + offset;
      if (target < 0 || target >= order.length) return;
      [order[index], order[target]] = [order[target], order[index]];
      apply({ order });
    }

    const select = (value, onChange, options, label) => h("select", { value, onChange: event => onChange(event.target.value), disabled: active, "aria-label": label }, options.map(([id, title]) => h("option", { key: id, value: id }, title)));
    const volume = (key, label) => field(`${label} ${Math.round(settings[key] * 100)}%`, h("input", { type: "range", min: 0, max: 1, step: 0.01, value: settings[key], disabled: active, "aria-label": label, onChange: event => configure({ [key]: Number(event.target.value) }) }));
    const unconfirmed = data.render?.status === "unconfirmed" || data.render?.status === "submitting" && !data.render?.taskId && !busy;
    const status = active ? `${task?.stage || "正在合成"}${task?.progress ? ` ${task.progress}%` : ""}` : output ? filmCurrent ? "成片已就绪" : "输入或设置已变化，请重新合成" : `${ready}/${rows.length} 段视频已就绪`;
    return h("div", { className: "film-workbench-node", "data-canvas-no-zoom": true },
      h("div", { className: "film-node-summary" }, h("strong", null, "成片导出台"), h("span", { role: "status" }, status),
        h("div", { className: "film-node-segments" }, rows.length ? rows.slice(0, 12).map(row => h("span", { key: row.nodeId, "data-state": row.ready ? "ready" : "pending", title: `${row.title}：${row.problem || "已就绪"}` }, row.label)) : h("span", null, "连接需要合并的视频节点")),
        button("打开导出台", () => setOpen(true), { className: "film-primary" })),
      h(Modal, { open, title: null, closable: false, "aria-labelledby": `film-title-${nodeId}`, onCancel: () => setOpen(false), footer: null, width: 1240, flush: true, className: "film-workbench-modal" },
        h("section", { className: "film-workbench", "data-canvas-keyboard-scope": true, "data-canvas-no-zoom": true, "data-canvas-wheel-scroll": true },
          h("header", { className: "film-modal-heading" }, h("h2", { id: `film-title-${nodeId}` }, "成片预览与导出"), button("关闭", () => setOpen(false), { "aria-label": "关闭导出台" })),
          h("header", { className: "film-status-bar" }, h("span", { role: "status" }, status), h("span", null, `${rows.length} 段 · ${clock(durationMs)}`)),
          h("div", { className: "film-workbench-content" },
            h("aside", { className: "film-inputs", "aria-label": "输入片段" }, h("h3", null, "输入片段"),
              rows.length ? rows.map((row, index) => h("div", { key: row.nodeId, className: "film-input-row", "data-state": current?.nodeId === row.nodeId && mode === "shot" ? "selected" : undefined },
                button(h(React.Fragment, null, h("strong", null, row.label), h("span", { title: row.title }, row.title), h("small", null, row.problem || `${clock(row.durationMs)} · 已就绪`)), () => { setSelectedId(row.nodeId); setMode("shot"); }),
                h("div", { className: "film-order-actions" }, button("↑", () => move(index, -1), { disabled: active || index === 0, "aria-label": `上移片段 ${row.label}` }), button("↓", () => move(index, 1), { disabled: active || index === rows.length - 1, "aria-label": `下移片段 ${row.label}` })))) : h("p", null, "先把分镜视频连到这个节点。")),
            h("main", { className: "film-preview" }, h("div", { className: "film-preview-tabs" }, button("片段预览", () => setMode("shot"), { "aria-pressed": mode === "shot" }), button("已存成片", () => setMode("film"), { "aria-pressed": mode === "film", disabled: !output })),
              h("div", { className: "film-preview-stage" }, source.url ? h("video", { key: source.url, ref: player, src: source.url, controls: true, preload: "metadata", onLoadedMetadata: event => {
                event.currentTarget.volume = mode === "film" ? 1 : settings.originalVolume;
                if (playNext.current) { playNext.current = false; event.currentTarget.play().catch(cause => setError(`连续预览未能播放：${cause.message}`)); }
              }, onEnded: () => { if (mode === "shot") { const next = rows[rows.findIndex(row => row.nodeId === current?.nodeId) + 1]; if (next?.ready) { playNext.current = true; setSelectedId(next.nodeId); } } } }) : h("p", { role: source.error ? "alert" : undefined }, source.error || (mode === "film" ? "尚未合成成片" : current?.problem || "请选择片段"))),
              h("p", { className: "film-preview-caption" }, mode === "film" ? filmCurrent ? "当前成片" : "历史成片：来源或设置已更新" : current ? `片段 ${current.label} · ${clock(current.durationMs)} · 字幕和音乐以合成结果为准` : "等待视频返回")),
            h("aside", { className: "film-settings" }, h("nav", { "aria-label": "导出台设置" }, ["export", "subtitles", "music"].map((id, index) => button(["导出", "字幕", "音乐"][index], () => setTab(id), { key: id, "aria-pressed": tab === id }))),
              tab === "export" ? h("div", { className: "film-fields" },
                field("画幅", select(settings.ratio, ratio => configure({ ratio }), [["source", "沿用首段"], ["16:9", "16:9 横屏"], ["9:16", "9:16 竖屏"], ["1:1", "1:1 方形"], ["2:3", "2:3"], ["3:2", "3:2"]], "画幅")),
                field("分辨率", select(settings.resolution, resolution => configure({ resolution }), [["source", "沿用首段"], ["720p", "720p"], ["1080p", "1080p"]], "分辨率")),
                field("帧率", select(settings.fps, fps => configure({ fps: Number(fps) }), [[24, "24 fps"], [25, "25 fps"], [30, "30 fps"]], "帧率")),
                field("文件名", h("input", { value: settings.fileName, maxLength: 100, disabled: active, "aria-label": "文件名", onChange: event => configure({ fileName: event.target.value }) })),
                h("p", null, "配置保存在当前节点，合成后可另存为 MP4。")) : null,
              tab === "subtitles" ? h("div", { className: "film-fields" }, field("烧录字幕", h("input", { type: "checkbox", checked: settings.subtitles.enabled, disabled: active, "aria-label": "烧录字幕", onChange: event => configure({ subtitles: { ...settings.subtitles, enabled: event.target.checked } }) })),
                button("导入 SRT", () => fileInput.current?.click(), { disabled: active }),
                field("字幕内容与时码", h("textarea", { rows: 12, value: settings.subtitles.srt, disabled: active, "aria-label": "SRT 字幕", spellCheck: false, onChange: event => configure({ subtitles: { ...settings.subtitles, srt: event.target.value } }) })), h("p", null, "使用带时码的字幕；可以直接修改。")) : null,
              tab === "music" ? h("div", { className: "film-fields" }, volume("originalVolume", "视频原声"), button(settings.music ? "替换背景音乐" : "导入背景音乐", () => musicInput.current?.click(), { disabled: active }),
                settings.music ? h(React.Fragment, null, h("p", { className: "film-file-name" }, settings.music.name), volume("musicVolume", "音乐音量"), field("循环音乐", h("input", { type: "checkbox", checked: settings.musicLoop, disabled: active, "aria-label": "循环音乐", onChange: event => configure({ musicLoop: event.target.checked }) })), button("移除音乐", () => configure({ music: null }), { disabled: active })) : null) : null)),
          error ? h("div", { className: "film-error", role: "alert" }, error) : null,
          h("footer", { className: "film-workbench-footer" }, h("span", null, active ? "合成在后台继续，关闭预览不影响任务。" : rows.length && ready < rows.length ? `还有 ${rows.length - ready} 段未就绪` : "按左侧顺序合并，保留原视频节点。"),
            h("div", null, output ? button("另存 MP4", async () => { try { await host.saveOutput(output); } catch (cause) { if (mounted.current) setError(cause.message); } }, { disabled: busy }) : null,
              unconfirmed ? button("查询原合成任务", recover, { disabled: busy }) : button(active ? "正在合成…" : "合并成片", compose, { className: "film-primary", disabled: active || !rows.length || ready !== rows.length }))),
          h("input", { hidden: true, ref: fileInput, type: "file", accept: ".srt,text/plain", onChange: async event => {
            const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
            try { const srt = await file.text(); const cues = parseFilmSrt(srt); validateCues(cues, durationMs / 1000 || Infinity); if (mounted.current) configure({ subtitles: { enabled: true, srt } }); }
            catch (cause) { if (mounted.current) setError(cause.message); }
          } }),
          h("input", { hidden: true, ref: musicInput, type: "file", accept: "audio/*", onChange: uploadMusic }))));
  }

  return { type: FILM_NODE_TYPE, label: "成片导出台", defaultTitle: "成片导出台", defaultSize: { width: 460, height: 300 }, minSize: { width: 340, height: 230 }, acceptsInputKind: "video", showOutputConnection: false, component: FilmNode };
}
