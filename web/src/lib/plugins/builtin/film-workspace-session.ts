import { createEditorCommandRegistry } from "@/lib/timeline/editor-commands";
import { normalizeTimelineProject } from "@/lib/timeline/timeline-tracks";
import { createEditorStore } from "@/stores/editor/editor-store";
import { persistCanvasTimeline } from "@/services/local-workspace-repository";
import { replaceEditingSubtitles, replaceEditingMusic } from "../../../../../plugin-packages/beeftv-plugin-film-workbench/workspace-model.mjs";
import type { TimelineProject, SrtEntry } from "@/types/timeline";

export function createFilmEditorStore(canvasId: string, timeline?: TimelineProject, save = persistCanvasTimeline) {
    const registry = createEditorCommandRegistry();
    registry.register("film.replaceTimeline", (_previous, value) => normalizeTimelineProject(value as Partial<TimelineProject>));
    registry.register("film.output", (previous, value) => ({ ...previous, output: { ...previous.output, ...(value as object) } }));
    registry.register("film.replaceSubtitles", (previous, value) => replaceEditingSubtitles(previous, value as SrtEntry[]));
    registry.register("film.music", (previous, value) => normalizeTimelineProject(replaceEditingMusic(previous, value)));
    const store = createEditorStore({ registry, saveTimeline: project => save(canvasId, project) });
    store.getState().load(normalizeTimelineProject({ ...timeline, output: {
        width: 1280, height: 720, fps: 30, sampleRate: 44100, burnSubtitles: false, ...timeline?.output,
    } }));
    return store;
}

export async function flushFilmEditor(store: ReturnType<typeof createFilmEditorStore>) {
    if (store.getState().inPreview) throw new Error("请先完成当前拖拽操作");
    await store.getState().flushSave();
    const state = store.getState();
    if (state.isDirty || state.saving || state.saveError) throw new Error(state.saveError || "剪辑稿尚未保存，请重试");
}
