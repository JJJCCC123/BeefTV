import { filmCoverSource, filmSourceKey, coverFileName } from "./workspace-cover-model.mjs";
import { safeFilmName } from "./workspace-model.mjs";
import { prepareFilmPublication, currentFilmPublication, filmCoverRequestKey, publicationCoverPrompt, filmPublicationDelivery, filmPublicationText } from "./workspace-publication.mjs";

export function createFilmDelivery(host) {
  const { React } = host, { createElement: h, useEffect, useRef, useState } = React;
  const button = (label, onClick, props = {}) => h("button", { type: "button", onClick, ...props }, label);

  function useDelivery({ canvas, sourceCanvas, store, project, onError, onNotice }) {
    const [preference, setPreference] = useState(null), [directory, setDirectory] = useState(null);
    const [fileName, setFileName] = useState(safeFilmName(canvas.canvasTitle || canvas.title));
    const [receipt, setReceipt] = useState(null), [cover, setCover] = useState(null), [sourceHash, setSourceHash] = useState(null);
    const [coverHash, setCoverHash] = useState(null);
    const source = filmCoverSource(sourceCanvas, project, host.resourceKey);
    const key = sourceHash && sourceHash.identity === source.identity ? sourceHash.key : "";
    const latestSource = useRef(source.identity); latestSource.current = source.identity;
    const preferenceRef = useRef(null), preferenceWrites = useRef(Promise.resolve());
    const mounted = useRef(true);
    useEffect(() => {
      mounted.current = true;
      Promise.all([host.loadFilmPreference(canvas.id), host.loadDirectory(canvas.id), host.loadCoverIntent(canvas.id)])
        .then(([settings, folder, intent]) => { if (mounted.current) {
          preferenceRef.current = settings; setPreference(settings); setDirectory(folder); setReceipt(intent);
          if (settings.fileName) setFileName(settings.fileName);
        } }).catch(cause => { if (mounted.current) onError(`读取画布导出配置失败：${cause.message}`); });
      return () => { mounted.current = false; };
    }, [canvas.id]);
    useEffect(() => {
      let disposed = false;
      if (source.identity) void filmSourceKey(source.identity).then(value => { if (!disposed) setSourceHash({ identity: source.identity, key: value }); });
      return () => { disposed = true; };
    }, [source.identity]);
    useEffect(() => {
      if (!key || receipt?.sourceKey !== key) return;
      const controller = new AbortController();
      let timer;
      async function poll() {
        try {
          const task = await host.findTask(receipt.operationId, canvas.id, controller.signal);
          if (controller.signal.aborted) return;
          const value = { sourceKey: key, task, uncertain: !task };
          if (task?.status === "succeeded") value.image = await host.coverOutput(task.id, controller.signal);
          if (controller.signal.aborted) return;
          setCover(value);
          if (!task || host.isActive(task)) timer = setTimeout(poll, 2500);
        } catch (cause) {
          if (!controller.signal.aborted) { onError(`读取封面任务失败：${cause.message}`); timer = setTimeout(poll, 5000); }
        }
      }
      void poll();
      return () => { controller.abort(); clearTimeout(timer); };
    }, [canvas.id, key, receipt?.operationId]);

    const publication = currentFilmPublication(preference, key, host.defaultPublicationModel());
    const coverIdentity = publication && JSON.stringify([key, publication.requestKey, preference.coverModel]);
    useEffect(() => {
      let disposed = false;
      if (coverIdentity) void filmCoverRequestKey(key, publication, preference.coverModel).then(value => {
        if (!disposed) setCoverHash({ identity: coverIdentity, key: value });
      });
      return () => { disposed = true; };
    }, [coverIdentity]);
    const currentCover = key && cover?.sourceKey === key && coverHash?.identity === coverIdentity
      && receipt?.coverKey === coverHash.key ? cover : null;
    useEffect(() => {
      if (preference) setFileName(preference.fileName || publication?.title || safeFilmName(canvas.canvasTitle || canvas.title));
    }, [key, publication?.requestKey, preference?.fileName]);
    async function savePreference(patch) {
      if (!preferenceRef.current) throw new Error("导出设置尚未读完，请稍后再试");
      const previous = preferenceRef.current, next = { ...previous, ...patch };
      preferenceRef.current = next;
      if (mounted.current) setPreference(next);
      const save = preferenceWrites.current.catch(() => {}).then(() => host.saveFilmPreference(canvas.id, next));
      preferenceWrites.current = save;
      try { await save; }
      catch (cause) {
        if (preferenceRef.current === next) { preferenceRef.current = previous; if (mounted.current) setPreference(previous); }
        throw cause;
      }
    }
    async function chooseDirectory() {
      const next = await host.chooseDirectory(canvas.id);
      if (mounted.current && !next.cancelled) { setDirectory(next); onNotice("此画布的导出位置已保存"); }
    }
    async function preparePublication(signal, frozen) {
      await preferenceWrites.current;
      const fresh = frozen ? null : await host.refreshCanvas(canvas.id);
      if (!frozen && !fresh) throw new Error("当前画布不可读取");
      const basis = frozen || filmCoverSource(fresh, store.getState().project, host.resourceKey);
      if (basis.problem) throw new Error(basis.problem);
      const settings = preferenceRef.current;
      const value = await prepareFilmPublication({ canvasId: canvas.id, source: basis, preference: settings }, host, signal);
      signal.throwIfAborted();
      const latest = await host.refreshCanvas(canvas.id);
      if (!latest || filmCoverSource(latest, store.getState().project, host.resourceKey).identity !== basis.identity)
        throw new Error("生成期间剧本或视频已变化，请使用本轮内容重新生成发布信息");
      if (!mounted.current || latestSource.current !== basis.identity) throw new Error("生成期间剧本或视频已变化，请使用本轮内容重新生成发布信息");
      if (settings.topicScope !== preferenceRef.current.topicScope || settings.publicationModel !== preferenceRef.current.publicationModel)
        throw new Error("生成期间话题范围或文本模型已变化，请重新生成发布信息");
      await savePreference({ publication: value });
      if (!preferenceRef.current.fileName) setFileName(value.title);
      return value;
    }
    async function prepareCover(signal, regenerate = false) {
      if (!preference) throw new Error("封面设置尚未读完");
      const expected = filmCoverSource(sourceCanvas, store.getState().project, host.resourceKey);
      if (expected.problem) throw new Error(expected.problem);
      const fresh = await host.refreshCanvas(canvas.id);
      if (!fresh) throw new Error("当前画布不可读取");
      const frozen = filmCoverSource(fresh, store.getState().project, host.resourceKey);
      if (frozen.problem) throw new Error(frozen.problem);
      if (expected.identity !== frozen.identity) throw new Error("画布文本或视频已变化，请刷新片段后生成封面");
      if (!preferenceRef.current.coverModel) throw new Error("请先为此画布选择封面模型");
      const sourceKey = await filmSourceKey(frozen.identity);
      const publication = await preparePublication(signal, frozen);
      const coverKey = await filmCoverRequestKey(sourceKey, publication, preferenceRef.current.coverModel);
      let previous = await host.loadCoverIntent(canvas.id);
      if (previous?.sourceKey === sourceKey && previous.coverKey === coverKey) {
        const existing = await host.findTask(previous.operationId, canvas.id, signal);
        if (!existing) throw new Error("封面提交结果尚未确认，请查询原任务，不会重复提交");
        if (host.isActive(existing) || !regenerate) {
          if (["failed", "cancelled"].includes(existing.status)) throw new Error(existing.error || "本轮封面任务未完成，可重新生成封面");
          return { taskId: existing.id, sourceKey };
        }
      }
      const intent = { sourceKey, coverKey, operationId: regenerate ? `film-cover-${crypto.randomUUID()}` : `film-cover-${coverKey}` };
      await host.saveCoverIntent(canvas.id, intent);
      if (mounted.current) { setReceipt(intent); setCover(null); }
      try {
        const task = await host.generateCover({ canvasId: canvas.id, sourceKey, operationId: intent.operationId,
          model: preferenceRef.current.coverModel, size: frozen.size, prompt: publicationCoverPrompt(frozen, publication) }, signal);
        if (mounted.current && latestSource.current === frozen.identity) setCover({ sourceKey, task });
        return { taskId: task.id, sourceKey };
      } catch (cause) {
        if (!host.isUncertainSubmit(cause) && cause.name !== "AbortError") {
          await host.saveCoverIntent(canvas.id, null);
          if (mounted.current) setReceipt(null);
        }
        throw cause;
      }
    }
    async function renderDelivery(signal) {
      await preferenceWrites.current;
      let cover = null;
      if (preferenceRef.current?.automaticCover) cover = await prepareCover(signal);
      const fresh = await host.refreshCanvas(canvas.id);
      const basis = fresh && filmCoverSource(fresh, store.getState().project, host.resourceKey);
      const sourceKey = basis?.identity ? await filmSourceKey(basis.identity) : "";
      const current = preferenceRef.current;
      const result = currentFilmPublication(current, sourceKey, host.defaultPublicationModel());
      if (cover && cover.sourceKey !== sourceKey) throw new Error("生成期间剧本或视频已变化，请使用本轮内容重新导出");
      if (!cover && result) {
        const receipt = await host.loadCoverIntent(canvas.id);
        const coverKey = await filmCoverRequestKey(sourceKey, result, current.coverModel);
        if (receipt?.sourceKey === sourceKey && receipt.coverKey === coverKey) {
          const task = await host.findTask(receipt.operationId, canvas.id, signal);
          if (task && !["failed", "cancelled"].includes(task.status)) cover = { taskId: task.id, sourceKey };
        }
      }
      return { ...filmPublicationDelivery(current, result, canvas.canvasTitle || canvas.title), ...(cover ? { coverTaskId: cover.taskId, sourceKey: cover.sourceKey } : {}) };
    }
    async function deliver(task, output, signal) {
      if (!task.clientOperationId) return;
      const config = await host.loadRenderDelivery(canvas.id, task.clientOperationId);
      if (!config) return;
      const folder = await host.loadDirectory(canvas.id);
      if (!folder.directory) return;
      signal.throwIfAborted();
      const saved = await host.saveToDirectory(canvas.id, output.storageKey, `${config.fileName}.mp4`, folder.directory);
      if (mounted.current) onNotice(`成片已保存：${saved.savedPath}`);
      const actualStem = saved.savedPath.split(/[\\/]/).pop().replace(/\.mp4$/i, "");
      if (config.topics?.length || config.coverDescription) {
        await host.savePublicationText(canvas.id, `${actualStem}.发布信息.txt`, filmPublicationText(config), saved.directory);
      }
      if (config.coverTaskId && config.sourceKey) {
        await host.waitCover(config.coverTaskId, signal);
        const image = await host.coverOutput(config.coverTaskId, signal);
        signal.throwIfAborted();
        const coverSaved = await host.saveToDirectory(canvas.id, image.storageKey, coverFileName(actualStem, image.mimeType), saved.directory);
        if (mounted.current) onNotice(`成片和封面已保存到：${coverSaved.directory}`);
      }
    }
    return { canvasId: canvas.id, ready: Boolean(preference && directory), preference, directory, fileName, setFileName, savePreference, chooseDirectory,
      source, publication, cover: currentCover, preparePublication, prepareCover, renderDelivery, deliver,
      saveFileName: () => {
        if (!preferenceRef.current?.fileName && fileName === (publication?.title || safeFilmName(canvas.canvasTitle || canvas.title))) return;
        return savePreference({ fileName: fileName.trim() ? safeFilmName(fileName) : "" }).catch(cause => { if (mounted.current) onError(`保存文件名失败：${cause.message}`); });
      } };
  }

  function ExportLocation({ delivery, busy, perform }) {
    return h("section", { className: "film-panel-group", "aria-label": "画布导出位置" },
      h("label", { className: "film-finish-field" }, h("span", null, "文件名称"), h("input", { value: delivery.fileName, "aria-label": "导出文件名", disabled: busy || !delivery.ready,
        onChange: event => delivery.setFileName(event.target.value), onBlur: () => void delivery.saveFileName() })),
      h("div", { className: "film-section-heading" }, h("h3", null, "导出位置"),
        button(delivery.directory?.directory ? "更改文件夹" : "选择文件夹", () => void perform(delivery.chooseDirectory),
          { disabled: busy || !delivery.directory?.supported, "aria-label": "选择画布导出文件夹" })),
      h("p", { className: "film-help" }, delivery.directory?.directory || (delivery.directory?.supported ? "此画布尚未指定；合成后可手动另存。" : "桌面客户端支持固定导出文件夹；网页版可手动另存。")));
  }

  function PublicationField({ label, field, delivery, busy }) {
    const value = delivery.preference?.[field] || "";
    const [draft, setDraft] = useState(value), [error, setError] = useState("");
    useEffect(() => { setDraft(value); }, [delivery.canvasId, value]);
    useEffect(() => { setError(""); }, [delivery.canvasId]);
    return h("label", { className: "film-finish-field" }, h("span", null, label),
      h("textarea", { value: draft, rows: 2, "aria-label": label, disabled: busy || !delivery.ready,
        onChange: event => setDraft(event.target.value), onBlur: () => {
          if (draft !== value) void delivery.savePreference({ [field]: draft }).then(() => setError(""), cause => setError(cause.message));
        } }), error ? h("span", { role: "alert" }, error) : null);
  }

  function CoverPanel({ delivery, busy, perform, signal }) {
    const { cover, preference } = delivery;
    const active = cover?.task && host.isActive(cover.task);
    return h("details", { className: "film-panel-group film-cover-panel" }, h("summary", null, "视频封面", cover?.image ? " · 已生成" : active ? " · 生成中" : ""),
      h("div", { className: "film-cover-controls" },
        h(host.PublicationModel, { value: preference?.publicationModel || "", disabled: busy || !delivery.ready,
          onChange: publicationModel => void perform(() => delivery.savePreference({ publicationModel })) }),
        h(PublicationField, { label: "本画布话题范围", field: "topicScope", delivery, busy }),
        h(PublicationField, { label: "手动添加话题", field: "manualTopics", delivery, busy }),
        h("p", { className: "film-help" }, "根据本轮整理剧本，一次生成视频名称、封面描述和范围内的话题；手动话题始终保留。"),
        button("生成发布信息", () => void perform(() => delivery.preparePublication(signal)),
          { disabled: busy || !delivery.ready || Boolean(delivery.source.problem) }),
        delivery.publication ? h("div", { className: "film-publication-result", "aria-label": "本轮发布信息" },
          h("p", null, `视频名称：${delivery.publication.title}`), h("p", null, `封面描述：${delivery.publication.coverDescription}`),
          h("p", null, `自动话题：${delivery.publication.topics.map(topic => `#${topic}`).join(" ")}`)) : null,
        h(host.CoverModel, { value: preference?.coverModel || "", disabled: busy || !delivery.ready,
          onChange: coverModel => void perform(() => delivery.savePreference({ coverModel })) }),
        h("label", { className: "film-field film-field-toggle" }, h("span", null, "导出时自动生成封面"), h("input", { type: "checkbox", role: "switch", "aria-label": "导出时自动生成封面",
          checked: Boolean(preference?.automaticCover), disabled: busy || !delivery.ready,
          onChange: event => { const automaticCover = event.target.checked; void perform(() => delivery.savePreference({ automaticCover })); } })),
        delivery.source.problem ? h("p", { className: "film-help" }, delivery.source.problem) : h("details", null, h("summary", null, "本轮封面文本"), h("pre", { className: "film-cover-text" }, delivery.source.scriptText || delivery.source.text)),
        button(cover?.image || ["failed", "cancelled"].includes(cover?.task?.status) ? "重新生成封面" : "生成封面", () => void perform(() => delivery.prepareCover(signal, Boolean(cover?.task && !active))),
          { disabled: busy || !delivery.ready || Boolean(delivery.source.problem) || active || cover?.uncertain }),
        cover?.task ? h("p", { role: "status", className: "film-help" }, active ? `${cover.task.stage || "封面生成中"} ${cover.task.progress || 0}%` : cover.task.error || (cover.image ? "封面已取回，随成片保存到此画布目录。" : "正在读取封面…")) : null,
        cover?.uncertain ? h("p", { role: "status", className: "film-help" }, "正在查询原封面任务，不会重复提交。") : null,
        cover?.image ? h(React.Fragment, null, h(host.CoverPreview, { storageKey: cover.image.storageKey }),
          button("保存封面", () => void perform(async () => {
            const name = coverFileName(safeFilmName(delivery.fileName), cover.image.mimeType);
            if (delivery.directory?.directory) await host.saveToDirectory(delivery.canvasId, cover.image.storageKey, name);
            else await host.saveCover(cover.image.storageKey, name);
          }), { disabled: busy })) : null));
  }
  return { useDelivery, ExportLocation, CoverPanel };
}
