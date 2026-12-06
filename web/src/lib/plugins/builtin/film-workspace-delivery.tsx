import * as React from "react";
import { ModelPicker } from "@/components/model-picker";
import { useEffectiveConfig, useConfigStore, configuredModelMatchesCapability } from "@/stores/use-config-store";
import { submitBackendGenerationTask, parseBackendGenerationResult } from "@/services/api/generation-task";
import { queryGenerationTask, waitForGenerationTask } from "@/services/api/task-center";
import { getResource, resourceIdFromStorageKey, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { downloadOwnedOrBrowserMedia } from "@/services/desktop-media-save";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { resolveMediaUrl } from "@/services/file-storage";
import { filmSourceKey } from "../../../../../plugin-packages/beeftv-plugin-film-workbench/workspace-cover-model.mjs";

function CoverModel({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled: boolean }) {
    const config = useEffectiveConfig();
    return <div aria-label="封面模型" aria-disabled={disabled} inert={disabled || undefined}>
        <ModelPicker config={config} value={value} onChange={onChange} capability="image" fullWidth placeholder="选择封面出图模型" />
    </div>;
}

function PublicationModel({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled: boolean }) {
    const config = useEffectiveConfig();
    return <div aria-label="发布信息文本模型" aria-disabled={disabled} inert={disabled || undefined}>
        <ModelPicker config={config} value={value || config.textModel} onChange={onChange} capability="text" fullWidth placeholder="选择发布信息文本模型" />
    </div>;
}

function CoverPreview({ storageKey }: { storageKey: string }) {
    const [image, setImage] = React.useState({ url: "", error: "" });
    React.useEffect(() => {
        let disposed = false;
        setImage({ url: "", error: "" });
        void resolveMediaUrl(storageKey, "", { renderable: true }).then(url => {
            if (!disposed) setImage({ url: url || "", error: url ? "" : "封面资源不可读取" });
        }).catch(cause => { if (!disposed) setImage({ url: "", error: cause.message }); });
        return () => { disposed = true; };
    }, [storageKey]);
    return image.url ? <img className="film-cover-image" src={image.url} alt="当前视频生成的封面" />
        : <p role={image.error ? "alert" : "status"}>{image.error || "正在读取封面…"}</p>;
}

export const filmWorkspaceDeliveryHost = {
    CoverModel, CoverPreview, PublicationModel,
    defaultPublicationModel: () => useConfigStore.getState().config.textModel || "",
    generatePublication: async (input: { canvasId: string; model: string; prompt: string; operationId: string; sourceKey: string }, signal: AbortSignal) => {
        const config = useConfigStore.getState().config;
        if (!configuredModelMatchesCapability(config, input.model, "text")) throw new Error("请为此画布选择可用的发布信息文本模型");
        return submitBackendGenerationTask({ projectId: input.canvasId, mode: "text", prompt: input.prompt,
            config: { ...config, model: input.model, textModel: input.model }, signal,
            clientOperationId: input.operationId, metadata: { source: "film-publication", filmSourceKey: input.sourceKey } });
    },
    publicationText: async (id: string, signal: AbortSignal) => {
        const task = await waitForGenerationTask(id, { signal, intervalMs: 2500, timeoutMs: 30 * 60 * 1000 });
        const text = parseBackendGenerationResult(task).text;
        if (!text) throw new Error(task.error || "发布信息任务没有返回文本");
        return text;
    },
    savePublicationText: async (canvasId: string, fileName: string, text: string, expectedDirectory: string) => {
        const identity = await filmSourceKey(JSON.stringify([canvasId, fileName, text]));
        const resource = await uploadResourceFile(new Blob([text], { type: "text/plain;charset=utf-8" }), "file",
            { fileName, idempotencyKey: `film-publication-file-${identity}` });
        return filmWorkspaceDeliveryHost.saveToDirectory(canvasId, resourceStorageKey(resource.id), fileName, expectedDirectory);
    },
    loadDirectory: async (canvasId: string) => {
        const binding = getDesktopAppBinding();
        return binding?.CanvasExportDirectory ? { ...await binding.CanvasExportDirectory(canvasId), supported: true }
            : { directory: "", supported: false };
    },
    chooseDirectory: async (canvasId: string) => {
        const choose = getDesktopAppBinding()?.ChooseCanvasExportDirectory;
        if (!choose) throw new Error("请在更新后的桌面客户端中选择画布导出文件夹");
        return { ...await choose(canvasId), supported: true };
    },
    saveToDirectory: async (canvasId: string, storageKey: string, fileName: string, expectedDirectory = "") => {
        const save = getDesktopAppBinding()?.SaveCanvasExportMedia;
        if (!save) throw new Error("当前客户端不支持保存到画布文件夹，请更新客户端");
        const resourceId = resourceIdFromStorageKey(storageKey);
        if (!resourceId) throw new Error("导出资源尚未保存到工作区");
        return save(canvasId, resourceId, fileName, expectedDirectory);
    },
    generateCover: async (input: { canvasId: string; model: string; size: string; prompt: string; operationId: string; sourceKey: string }, signal: AbortSignal) => {
        const config = useConfigStore.getState().config;
        if (!configuredModelMatchesCapability(config, input.model, "image")) throw new Error("请为这张画布选择可用的封面出图模型");
        return submitBackendGenerationTask({ projectId: input.canvasId, mode: "image", prompt: input.prompt,
            config: { ...config, model: input.model, size: input.size, count: "1", canvasImageCount: "1" }, signal,
            clientOperationId: input.operationId, metadata: { source: "film-cover", filmSourceKey: input.sourceKey } });
    },
    waitCover: (id: string, signal: AbortSignal) => waitForGenerationTask(id, { signal, intervalMs: 2500, timeoutMs: 30 * 60 * 1000 }),
    coverOutput: async (id: string, signal: AbortSignal) => {
        const task = await queryGenerationTask(id, { signal });
        const image = parseBackendGenerationResult(task).images?.[0];
        if (!image?.storageKey) throw new Error(task.error || "封面尚未返回可读取的本地图片");
        const resource = await getResource(resourceIdFromStorageKey(image.storageKey), { signal });
        return { storageKey: image.storageKey, mimeType: resource.mimeType };
    },
    saveCover: (storageKey: string, fileName: string) => downloadOwnedOrBrowserMedia({ fileName, resourceId: resourceIdFromStorageKey(storageKey) }),
};
