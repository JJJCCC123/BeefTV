import { editingVideoChoices, editingTimeline, editedSubtitleEntries, safeFilmName, editingMusic,
  reloadEditingTimeline, editingSourcesMatch, automaticFilmOperation, fillEditingTimeline } from "./workspace-model.mjs";
import { inputRows } from "./model.mjs";
import { createWorkspacePanels } from "./workspace-panels.js";
import { createSequenceTimeline } from "./workspace-timeline.js";
import { createFilmDelivery } from "./workspace-delivery.js";

/** Reuse the host editor and render service; keep the canvas finishing workflow in this plugin. */
export function createFilmWorkspace(host) {
  const { React, PageHeader, Preview, Thumbnail, OutputPreview } = host;
  const { SubtitlePanel, icon, time } = createWorkspacePanels(host);
  const SequenceTimeline = createSequenceTimeline(host);
  const { useDelivery, ExportLocation, CoverPanel } = createFilmDelivery(host);
  const { createElement: h, useEffect, useRef, useState } = React;
  const button = (label, onClick, extra = {}) => h("button", { type: "button", onClick, ...extra }, label);
  const clock = ms => `${Math.floor(ms / 60000)}:${(ms / 1000 % 60).toFixed(1).padStart(4, "0")}`;

  return function FilmWorkspace({ canvas, store, onBack, onOpenCanvas, canvasPicker }) {
    const state = host.useTimeline(), { project, dispatch } = state;
    const [sourceCanvas, setSourceCanvas] = useState(canvas);
    const [resources, setResources] = useState({}), [resourceEpoch, setResourceEpoch] = useState(0), [tab, setTab] = useState("export");
    const [taskEpoch, setTaskEpoch] = useState(0), [viewOutput, setViewOutput] = useState(false);
    const [error, setError] = useState(""), [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false), [tasksReady, setTasksReady] = useState(false);
    const [tasks, setTasks] = useState([]), [renderTask, setRenderTask] = useState(null), [output, setOutput] = useState(null);
    const [unconfirmed, setUnconfirmed] = useState(false), [renderedSignature, setRenderedSignature] = useState("");
    const [automatic, setAutomatic] = useState(null), [autoNotice, setAutoNotice] = useState("");
    const [autoCheckEpoch, setAutoCheckEpoch] = useState(0);
    const autoChecking = useRef(false), autoChecked = useRef("");
    const filledKey = useRef("");
    const subtitleAttempt = useRef("");
    const mounted = useRef(true), lock = useRef(false), intent = useRef(null);
    const observer = useRef(new AbortController());
    useEffect(() => { mounted.current = true; observer.current = new AbortController(); return () => { mounted.current = false; observer.current.abort(); }; }, []);
    const videos = editingVideoChoices(sourceCanvas).map(item => item.node);
    const selected = videos.map(node => node.id).filter(id => !automatic?.excludedNodeIds?.includes(id));
    const inputKey = JSON.stringify(videos.map(node => [node.id, host.resourceKey(node)]));
    useEffect(() => {
      const controller = new AbortController();
      const keys = [...new Set(videos.map(host.resourceKey).filter(Boolean))];
      void Promise.all(keys.map(async key => {
        try { return [key, await host.resource(key, controller.signal)]; }
        catch (cause) { return [key, { error: cause.message }]; }
      })).then(entries => { if (!controller.signal.aborted) setResources(Object.fromEntries(entries)); });
      return () => controller.abort();
    }, [inputKey, resourceEpoch]);
    const rows = inputRows(videos, resources, [], host.resourceKey);
    const selectedRows = rows.filter(row => selected.includes(row.nodeId));
    const waiting = rows.some(row => !row.ready);
    const readyKey = JSON.stringify(selectedRows.map(row => [row.nodeId, row.storageKey, row.durationMs, row.ready]));
    const latestReadyKey = useRef(readyKey); latestReadyKey.current = readyKey;
    useEffect(() => {
      void host.loadAutoExport(canvas.id).then(value => { if (mounted.current) setAutomatic(value); })
        .catch(cause => { if (mounted.current) setError(`读取自动导出设置失败：${cause.message}`); });
    }, [canvas.id]);
    useEffect(() => {
      if (!waiting && !automatic?.enabled && !automatic?.autoFill) return;
      let disposed = false;
      let timer;
      const refresh = async () => {
        try {
          if (automatic?.enabled || automatic?.autoFill || document.visibilityState !== "hidden") {
            const updated = await host.refreshCanvas(canvas.id);
            if (updated && !disposed) { setSourceCanvas(updated); setResourceEpoch(value => value + 1); }
          }
        } catch (cause) { if (!disposed) setError(`刷新生成分镜失败：${cause.message}`); }
        finally { if (!disposed) timer = setTimeout(refresh, 8000); }
      };
      timer = setTimeout(refresh, 8000);
      return () => { disposed = true; clearTimeout(timer); };
    }, [canvas.id, waiting, automatic?.enabled, automatic?.autoFill]);
    const active = Boolean(renderTask && host.isActive(renderTask));
    const signature = JSON.stringify(project);
    const subtitleCount = project.clips.filter(clip => clip.kind === "subtitle").length;
    const videoCount = project.clips.filter(clip => clip.kind === "video").length;
    const currentClip = project.clips.find(clip => clip.kind === "video" && clip.startMs <= state.transportMs && state.transportMs < clip.startMs + clip.durationMs);
    const empty = !project?.clips.some(clip => clip.kind === "video");
    const music = editingMusic(project);
    const delivery = useDelivery({ canvas, sourceCanvas, store, project, onError: setError, onNotice: setNotice });
    const fileName = delivery.fileName;

    useEffect(() => {
      if (!automatic?.autoFill || !tasksReady || busy || active || unconfirmed || state.inPreview || filledKey.current === readyKey || lock.current) return;
      filledKey.current = readyKey;
      const next = fillEditingTimeline(store.getState().project, selectedRows);
      if (next === store.getState().project) return;
      void perform(async () => {
        dispatch({ op: "film.replaceTimeline", payload: next });
        if (!state.selectedClipId) state.selectClip(next.clips.find(clip => clip.kind === "video")?.id || null);
        setViewOutput(false);
        await flush();
      });
    }, [automatic?.autoFill, tasksReady, readyKey, busy, active, unconfirmed, state.inPreview]);

    const subtitleSourceKey = JSON.stringify(project.clips.filter(clip => clip.kind === "video")
      .map(clip => [clip.directMedia?.storageKey, clip.startMs, clip.sourceStartMs, clip.durationMs]));
    useEffect(() => {
      if (!project.output.burnSubtitles) { subtitleAttempt.current = ""; return; }
      if (!automatic?.autoFill || automatic.enabled || active || busy || lock.current || unconfirmed || state.inPreview
        || subtitleSourceKey === "[]" || subtitleAttempt.current === subtitleSourceKey) return;
      subtitleAttempt.current = subtitleSourceKey;
      void perform(() => transcribeTimeline(true));
    }, [project.output.burnSubtitles, automatic, active, busy, unconfirmed, state.inPreview, subtitleSourceKey]);

    useEffect(() => {
      if (!automatic?.enabled || !delivery.ready || !tasksReady || active || busy || unconfirmed || state.inPreview
        || selectedRows.some(row => !row.ready) || !selectedRows.length
        || autoChecking.current || autoChecked.current === readyKey) return;
      autoChecking.current = true;
      void automaticFilmOperation(canvas.id, selectedRows).then(async operationId => {
        if (!mounted.current || latestReadyKey.current !== readyKey || lock.current) return;
        autoChecked.current = readyKey;
        if (automatic.lastAttempt === operationId) { setAutoNotice("本轮已尝试自动导出；如需再次导出，可点击合并导出。"); return; }
        await perform(async () => {
          const next = { ...automatic, enabled: true, lastAttempt: operationId };
          await host.saveAutoExport(canvas.id, next); setAutomatic(next);
          const original = await host.findTask(operationId, canvas.id, observer.current.signal);
          if (original) { setRenderTask(original); setAutoNotice("已恢复本轮导出记录"); return; }
          if (!editingSourcesMatch(store.getState().project, selectedRows)) {
            dispatch({ op: "film.replaceTimeline", payload: fillEditingTimeline(store.getState().project, selectedRows) });
            await flush();
          }
          if (store.getState().project.output.burnSubtitles) await transcribeTimeline(true);
          if (!mounted.current) return;
          if (latestReadyKey.current !== readyKey) throw new Error("自动导出期间分镜已变化，将等待最新分镜齐全后再合并。");
          await submitComposition(false, operationId);
          setAutoNotice("本轮自动导出已提交；已设置文件夹时，完成后自动保存。");
        });
      }).catch(cause => { autoChecked.current = readyKey; if (mounted.current) setError(`自动导出失败：${cause.message}`); })
        .finally(() => {
          autoChecking.current = false;
          if (mounted.current && autoChecked.current !== latestReadyKey.current) setAutoCheckEpoch(value => value + 1);
        });
    }, [automatic, delivery.ready, tasksReady, active, busy, unconfirmed, readyKey, state.inPreview, autoCheckEpoch]);

    useEffect(() => {
      const controller = new AbortController();
      setTasksReady(false);
      Promise.all([host.listTasks(canvas.id, controller.signal), host.loadRenderIntent(canvas.id)]).then(async ([found, operationId]) => {
        if (operationId) {
          intent.current = { operationId };
          const original = await host.findTask(operationId, canvas.id, controller.signal);
          if (original) { found = [original, ...found.filter(task => task.id !== original.id)]; await host.saveRenderIntent(canvas.id, null); }
          if (!controller.signal.aborted) setUnconfirmed(!original);
        }
        if (controller.signal.aborted) return;
        setTasks(found); setRenderTask(found.find(task => host.isActive(task)) || found[0] || null); setTasksReady(true);
      }).catch(cause => { if (!controller.signal.aborted) setError(`读取导出记录失败：${cause.message}`); });
      return () => controller.abort();
    }, [canvas.id, taskEpoch]);

    useEffect(() => {
      if (!renderTask?.id) return;
      const controller = new AbortController();
      let timer;
      async function poll() {
        try {
          const task = await host.getTask(renderTask.id, controller.signal);
          if (controller.signal.aborted) return;
          setRenderTask(task);
          if (task.status === "succeeded") {
            const media = await host.taskOutput(task, controller.signal);
            if (!controller.signal.aborted) {
              setOutput({ ...media, fileName: safeFilmName(canvas.canvasTitle || canvas.title) });
              try { await delivery.deliver(task, media, controller.signal); }
              catch (cause) { if (!controller.signal.aborted) setError(`成片已生成，文件保存未全部完成：${cause.message}`); }
            }
          } else if (host.isActive(task)) timer = setTimeout(poll, 2500);
          else if (task.status === "failed" || task.status === "cancelled") setError(task.error || "本次合成未完成，请查看导出记录");
        } catch (cause) {
          if (!controller.signal.aborted) { setError(`读取原合成任务失败：${cause.message}`); timer = setTimeout(poll, 5000); }
        }
      }
      void poll();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [renderTask?.id]);

    async function perform(action) {
      if (lock.current) return;
      lock.current = true; setBusy(true); setError(""); setNotice("");
      try { await action(); }
      catch (cause) { if (mounted.current && cause.name !== "AbortError") setError(cause.message); }
      finally { lock.current = false; if (mounted.current) setBusy(false); }
    }
    const flush = () => host.flushStore(store);
    async function leave(action) { await perform(async () => { await flush(); await action(); }); }
    async function loadShotTimeline(nodes, order) {
        const timeline = reloadEditingTimeline(store.getState().project, editingTimeline(nodes, resources, order, host.resourceKey));
        dispatch({ op: "film.replaceTimeline", payload: timeline });
        state.selectClip(timeline.clips.find(clip => clip.kind === "video")?.id || null); state.setTransportMs(0); setViewOutput(false);
        await flush();
    }
    const loadShots = () => perform(() => loadShotTimeline(videos.filter(node => selected.includes(node.id)), selected));
    const updateAutomatic = patch => perform(async () => {
      const previous = automatic, next = { ...automatic, ...patch };
      setAutomatic(next); setAutoNotice("");
      if (patch.autoFill !== undefined) filledKey.current = "";
      try { await host.saveAutoExport(canvas.id, next); }
      catch (cause) { if (mounted.current) setAutomatic(previous); throw cause; }
    });
    const selectShots = excludedNodeIds => updateAutomatic({ excludedNodeIds });
    async function compose(recover = false) {
      await perform(async () => {
        if (!recover && store.getState().project.output.burnSubtitles) await transcribeTimeline(true);
        await submitComposition(recover);
      });
    }
    async function submitComposition(recover = false, automaticOperation) {
        await flush();
        const frozen = store.getState().project;
        if (recover) {
          const task = await host.findTask(intent.current.operationId, canvas.id, observer.current.signal);
          if (!task) throw new Error("尚未找到原合成任务，请稍后再查询，不会重复提交");
          await host.saveRenderIntent(canvas.id, null);
          setRenderTask(task); setUnconfirmed(false); return;
        }
        const existing = (await host.listTasks(canvas.id, observer.current.signal)).find(task => host.isActive(task));
        if (existing) { setRenderTask(existing); setNotice("已恢复正在进行的合成任务"); return; }
        const operationId = automaticOperation || `film-${crypto.randomUUID()}`;
        const deliveryConfig = await delivery.renderDelivery(observer.current.signal);
        if (JSON.stringify(store.getState().project) !== JSON.stringify(frozen)) throw new Error("提交期间剪辑稿已变化，请重新导出当前剪辑稿");
        await host.saveRenderDelivery(canvas.id, operationId, deliveryConfig);
        intent.current = { operationId };
        await host.saveRenderIntent(canvas.id, operationId);
        try {
          const task = await host.render({ projectId: canvas.id, timeline: frozen, clientOperationId: operationId });
          await host.saveRenderIntent(canvas.id, null);
          if (!mounted.current) return;
          setRenderTask(task); setRenderedSignature(JSON.stringify(frozen)); setOutput(null); setUnconfirmed(false);
          setTasks(previous => [task, ...previous.filter(item => item.id !== task.id)]);
        } catch (cause) {
          const uncertain = host.isUncertainSubmit(cause);
          if (!uncertain) await host.saveRenderIntent(canvas.id, null);
          if (mounted.current) setUnconfirmed(uncertain);
          throw cause;
        }
    }
    async function transcribe() {
      await perform(transcribeTimeline);
    }
    async function transcribeTimeline(missingOnly = false) {
        const frozen = store.getState().project;
        const sourceKey = JSON.stringify(frozen);
        const existing = missingOnly ? frozen.clips.filter(clip => clip.kind === "subtitle") : [];
        const clips = frozen.clips.filter(clip => clip.kind === "video" && (!missingOnly || !existing.some(cue =>
          cue.startMs < clip.startMs + clip.durationMs && cue.startMs + cue.durationMs > clip.startMs)));
        if (!clips.length) return;
        const entriesByClip = [existing.map(clip => ({ startMs: clip.startMs, endMs: clip.startMs + clip.durationMs, text: clip.text }))], transcripts = new Map();
        for (const [index, clip] of clips.entries()) {
          setNotice(`正在识别视频字幕 ${index + 1}/${clips.length}`);
          const key = clip.directMedia?.storageKey;
          if (!key) throw new Error(`片段 ${clip.title || index + 1} 缺少可读取的视频资源`);
          if (!transcripts.has(key)) transcripts.set(key, await host.transcribe(canvas.id, key, observer.current.signal));
          entriesByClip.push(editedSubtitleEntries(transcripts.get(key), clip));
        }
        if (!mounted.current) return;
        if (JSON.stringify(store.getState().project) !== sourceKey) throw new Error("识别期间剪辑稿已变化，请重新识别字幕；当前字幕已保留");
        dispatch({ op: "film.replaceSubtitles", payload: entriesByClip.flat().sort((a, b) => a.startMs - b.startMs) });
        await flush(); setNotice("字幕已识别，可在右侧检查和修改");
    }
    function uploadMusic(event) {
      const file = event.target.files?.[0]; event.target.value = "";
      if (file) void perform(async () => {
        const uploaded = await host.uploadAudio(file);
        if (!mounted.current) return;
        dispatch({ op: "film.music", payload: { ...uploaded, volume: music?.volume ?? 0.25 } });
        await flush(); setViewOutput(false);
      });
    }
    const setting = (label, input) => h("label", { className: "film-finish-field" }, h("span", null, label), input);
    const updateOutput = patch => dispatch({ op: "film.output", payload: patch });
    const select = (label, value, options, change) => setting(label, h("select", { "aria-label": label, value, disabled: busy,
      onChange: event => change(event.target.value) }, options.map(([id, text]) => h("option", { key: id, value: id }, text))));
    const videoTracks = project.tracks.filter(track => track.kind === "video");
    const outputControls = h("div", { className: "film-finish-fields" }, h("h2", null, "导出设置"),
      h("section", { className: "film-panel-group", "aria-label": "自动导出设置" },
        h("label", { className: "film-field film-field-toggle" }, h("span", null, "片段齐全后自动导出"), h("input", { type: "checkbox", role: "switch",
          "aria-label": "片段齐全后自动导出", checked: Boolean(automatic?.enabled), disabled: busy || !automatic,
          onChange: event => { const enabled = event.target.checked; void updateAutomatic({ enabled, ...(enabled ? { autoFill: true } : {}) }); } })),
        h("p", { className: "film-help", role: "status" }, automatic?.enabled
          ? autoNotice || `已返回 ${selectedRows.filter(row => row.ready).length}/${selectedRows.length} 段。保持剪辑台打开，所选片段齐全后按预设自动导出一次。`
          : "先配置导出参数、字幕、音乐和导出文件夹，再开启自动导出。")),
      h(ExportLocation, { delivery, busy, perform }),
      h("div", { className: "film-field-pair" },
        select("输出尺寸", `${project?.output?.width || 1280}x${project?.output?.height || 720}`,
          [...new Map([[`${project?.output?.width || 1280}x${project?.output?.height || 720}`, "当前尺寸"], ["1280x720", "横屏 720P"], ["1920x1080", "横屏 1080P"], ["720x1280", "竖屏 720P"], ["1080x1920", "竖屏 1080P"]].map(item => [item[0], item])).values()],
          value => { const [width, height] = value.split("x").map(Number); updateOutput({ width, height }); }),
        select("帧率", project?.output?.fps || 30, [[24, "24 fps"], [25, "25 fps"], [30, "30 fps"]], value => updateOutput({ fps: Number(value) }))),
      h("label", { className: "film-field film-field-toggle" }, h("span", null, "包含视频声音"), h("input", { type: "checkbox", role: "switch",
        "aria-label": "包含视频声音", checked: videoTracks.some(track => !track.muted), disabled: busy,
        onChange: event => videoTracks.forEach(track => dispatch({ op: "setTrackFlag", payload: { trackId: track.id, flag: "muted", value: !event.target.checked } })) })),
      h("section", { className: "film-panel-group", "aria-label": "背景音乐设置" },
        h("div", { className: "film-section-heading" }, h("h3", null, "背景音乐 BGM"), music ? button("移除", () => void perform(async () => {
          dispatch({ op: "film.music", payload: null }); await flush();
        }), { disabled: busy, "aria-label": "移除背景音乐" }) : null),
        music ? h("p", { className: "film-help" }, music.name || "已上传的音乐") : null,
        setting(music ? "替换音乐" : "添加音乐", h("input", { type: "file", accept: "audio/*", "aria-label": "上传背景音乐", disabled: busy, onChange: uploadMusic })),
        music ? setting(`音乐音量 ${Math.round(music.volume * 100)}%`, h("input", { type: "range", min: 0, max: 100, step: 1, "aria-label": "背景音乐音量",
          value: Math.round(music.volume * 100), disabled: busy, onChange: event => dispatch({ op: "film.music", payload: { ...music, volume: Number(event.target.value) / 100 } }) })) : null,
        music ? h("p", { className: "film-help" }, "循环铺满成片，片尾自动裁齐；预览与导出同时保留视频声音。") : null),
      h(CoverPanel, { delivery, busy, perform, signal: observer.current.signal }),
      button(h(React.Fragment, null, "字幕配置", h("span", { className: "film-help" }, project.output.burnSubtitles ? `${subtitleCount} 条 · 烧录到成片 ›` : "未开启 ›")),
        () => setTab("subtitles"), { className: "film-subtitle-summary" }),
      h("p", null, "按分镜顺序合并，保留生成视频的声音。"),
      output ? h("div", { className: "film-finished-output" },
        h("p", null, renderedSignature && renderedSignature !== signature ? "剪辑稿已更新，可重新导出；上次成片仍可另存。" : "成片已完成，可预览或另存到本地。"),
        h("div", { className: "film-inline-actions" }, button("预览成片", () => setViewOutput(true)),
          delivery.directory?.directory ? button("保存到画布目录", () => void perform(() => delivery.deliver(renderTask, output, observer.current.signal)), { disabled: busy }) : null,
          button("另存 MP4", () => void perform(() => host.saveOutput({ ...output, fileName: safeFilmName(fileName) })), { disabled: busy }))) : null,
      h("details", { className: "film-export-history" }, h("summary", null, "最近导出记录"),
        button("刷新导出记录", () => setTaskEpoch(value => value + 1), { disabled: busy }),
        tasks.length ? tasks.map(task => button(
          `${new Date(task.createdAt).toLocaleString("zh-CN")} · ${task.status === "succeeded" ? "已完成" : task.status === "failed" ? "失败" : "处理中"}`,
          () => { setRenderTask(task); setOutput(null); setViewOutput(false); setRenderedSignature(""); }, { key: task.id })) : h("p", null, "暂无导出记录")));

    const saveStatus = state.saveError ? `保存失败：${state.saveError}` : state.saving ? "正在保存剪辑稿…" : state.isDirty ? "剪辑稿待保存" : state.lastSavedAt ? "剪辑稿已保存" : "剪辑稿已载入";
    return h("main", { className: "film-workspace", "aria-label": "画布剪辑导出工作区" },
      h(PageHeader, { title: "剪辑导出", meta: canvasPicker || button([icon("PanelsTopLeft"), canvas.canvasTitle || canvas.title, icon("ChevronDown")],
        () => void leave(onBack), { className: "film-canvas-picker", "aria-label": "选择其他画布", disabled: busy, title: canvas.canvasTitle || canvas.title }),
        actions: h(React.Fragment, null, h("span", { className: "film-save-status", role: "status" }, saveStatus),
          button([icon("ArrowLeft"), "返回画布"], () => void leave(onOpenCanvas), { disabled: busy })) }),
      error ? h("div", { className: "film-finish-error", role: "alert" }, h("span", null, error), button("关闭提示", () => setError(""))) : null,
      notice ? h("div", { className: "film-finish-notice", role: "status" }, notice) : null,
      h("div", { className: "film-finish-body" },
        h("aside", { className: "film-finish-sources", "aria-label": "画布视频片段" },
          h("div", { className: "film-section-heading" }, h("h2", null, "生成分镜", h("span", { className: "film-help" }, ` ${rows.length}`)),
            button(icon("RefreshCw"), () => void perform(async () => {
              const updated = await host.refreshCanvas(canvas.id); if (updated && mounted.current) { setSourceCanvas(updated); setResourceEpoch(value => value + 1); }
            }), { disabled: busy, className: "film-icon-button", "aria-label": "刷新画布片段", title: "刷新画布片段" })),
          h("div", { className: "film-section-heading film-help" }, h("label", { className: "film-select-all" }, h("input", { type: "checkbox", "aria-label": "全选视频片段", checked: videos.length > 0 && selected.length === videos.length,
            disabled: busy || active || !automatic, onChange: event => void selectShots(event.target.checked ? [] : videos.map(node => node.id)) }), `已选 ${selected.length} 个片段`), h("span", null, "按分段编号")),
          h("div", { className: "film-finish-source-list" }, rows.length ? rows.map(row => {
            const loaded = project.clips.find(clip => clip.kind === "video" && clip.nodeId === row.nodeId);
            return h("article", { key: row.nodeId, className: "film-source-card", "data-current": Boolean(loaded && currentClip?.nodeId === row.nodeId) },
              h("div", { className: "film-source-picture" },
                button(row.ready ? h(Thumbnail, { storageKey: row.storageKey }) : h("span", { className: "film-source-placeholder" }, icon("Film")),
                  () => { if (loaded) { state.selectClip(loaded.id); state.setTransportMs(loaded.startMs); setViewOutput(false); } else setNotice("点击载入所选片段，即可连续预览"); },
                  { className: "film-source-open", "aria-label": `预览 ${row.title}`, title: row.title }),
                h("input", { type: "checkbox", checked: selected.includes(row.nodeId), "aria-label": `选用 ${row.title}`,
                  disabled: busy || active || !automatic, onChange: event => void selectShots(event.target.checked
                    ? (automatic.excludedNodeIds || []).filter(id => id !== row.nodeId) : [...automatic.excludedNodeIds || [], row.nodeId]) }),
                row.durationMs > 0 ? h("span", { className: "film-source-duration film-time" }, time(row.durationMs)) : null),
              h("div", { className: "film-source-caption" }, h("strong", { title: row.title }, row.title),
                h("span", { className: loaded && row.ready ? "film-source-loaded" : "film-help", title: row.problem || "" }, row.problem || (loaded ? "已载入" : "待载入"))));
          }) : h("p", { className: "film-help" }, "此画布暂无生成分镜")),
          h("div", { className: "film-source-actions" },
            h("label", { className: "film-field film-field-toggle" }, h("span", null, "视频返回后自动回填"), h("input", { type: "checkbox", role: "switch",
              "aria-label": "视频返回后自动回填", checked: Boolean(automatic?.autoFill), disabled: busy || active || !automatic,
              onChange: event => { const autoFill = event.target.checked; void updateAutomatic({ autoFill, ...(!autoFill ? { enabled: false } : {}) }); } })),
            button([icon("Plus"), empty ? "载入所选片段" : "重新载入所选片段"], loadShots, { disabled: busy || active || !selected.length }),
            h("p", { className: "film-help" }, automatic?.autoFill ? "按分镜编号自动回填，保留已有裁剪和导出设置。"
              : empty ? `已返回 ${rows.filter(row => row.ready).length} / ${rows.length} 段生成分镜` : "重新载入会重建剪辑稿，可撤销。"))),
        h("section", { className: "film-finish-monitor", "aria-label": "剪辑预览" },
          h("div", { className: "film-monitor-heading" }, h("h2", null, viewOutput ? "已导出成片" : "成片预览"),
            output ? button(viewOutput ? "返回分镜预览" : "查看已导出成片", () => setViewOutput(value => !value), { className: "film-text-button" })
              : h("span", { className: "film-help film-time" }, `${project.output.width} × ${project.output.height}`)),
          h("div", { className: "film-monitor-player", "data-output": viewOutput }, viewOutput && output ? h(OutputPreview, { storageKey: output.storageKey }) : h(Preview)),
          h("div", { className: "film-monitor-caption film-help" }, h("span", null, viewOutput ? "完整成片" : currentClip?.title || "点击分镜或时间轴定位"), h("span", null, "声音跟随轨道设置"))),
        h("aside", { className: "film-finish-inspector", "aria-label": "剪辑设置" },
          h("nav", { "aria-label": "剪辑设置分类" }, [["export", "导出配置"], ["subtitles", "字幕配置"]].map(([id, label]) => button(label, () => setTab(id), { key: id, "aria-pressed": tab === id }))),
          h("div", { className: "film-finish-settings", "data-panel": tab }, tab === "subtitles"
            ? h(SubtitlePanel, { state, busy, empty, transcribe: () => void transcribe(), perform, flush, onError: setError }) : outputControls),
          h("div", { className: "film-output-summary" }, h("span", { className: "film-help" }, `${videoCount} 段 · ${clock(project.durationMs)} · ${project.output.width} × ${project.output.height}`),
            renderTask ? h("p", { role: "status", className: "film-help" }, active ? `${renderTask.stage || "正在合成"} ${renderTask.progress || 0}%` : renderTask.status === "succeeded" ? "成片已取回" : renderTask.error || "本次合成已结束") : null,
            button(unconfirmed ? "查询原合成任务" : active ? "正在合成…" : "合并导出", () => void compose(unconfirmed),
              { className: "film-finish-primary", disabled: busy || active || empty || !tasksReady || !delivery.ready })))),
      h(SequenceTimeline, { state, busy, onSeek: () => setViewOutput(false) }),
      h("footer", { className: "film-workspace-footer" }, h("span", null, `${videoCount} 个视频片段 · ${subtitleCount} 条字幕 · ${clock(project.durationMs)}`),
        h("span", null, "按分镜编号合并")));
  };
}
