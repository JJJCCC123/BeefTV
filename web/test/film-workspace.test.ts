import { expect, test } from "bun:test";
import { editingVideoChoices, editingTimeline, editedSubtitleEntries, replaceEditingSubtitles,
    editingMusic, reloadEditingTimeline, automaticFilmOperation, fillEditingTimeline, editingSourcesMatch } from "../../plugin-packages/beeftv-plugin-film-workbench/workspace-model.mjs";
import { inputRows } from "../../plugin-packages/beeftv-plugin-film-workbench/model.mjs";
import { notChargedTaskOutcome } from "../src/lib/task-outcome";
import { createFilmEditorStore, flushFilmEditor } from "../src/lib/plugins/builtin/film-workspace-session";
import type { TimelineProject } from "../src/types/timeline";

const video = (id: string, number?: number) => ({ id, type: "video", title: id,
    metadata: { storageKey: `resource:${id}`, ...(number ? { videoSegmentPlan: { sourceVideoNumber: number } } : {}) } });
const a = video("new-a", 1), b = video("new-b", 2);
const resources = { "resource:new-a": { status: "ready", durationMs: 14000, width: 1344, height: 768 },
    "resource:new-b": { status: "ready", durationMs: 6000, width: 1344, height: 768 } };
const timeline = () => editingTimeline([a, b], resources, [a.id, b.id], node => node.metadata.storageKey) as TimelineProject;

test("剪辑片段架只显示生成分镜，排除原片、拉片、成片和无关节点", () => {
    const splitA = { ...video("split-a", 4), metadata: { videoSegmentPlan: { sourceVideoNumber: 4, subsegmentIndex: 1, videoLabel: "04-A" } } };
    const splitB = { ...video("split-b", 4), metadata: { videoSegmentPlan: { sourceVideoNumber: 4, subsegmentIndex: 2, videoLabel: "04-B" } } };
    const choices = editingVideoChoices({ nodes: [video("upload-source"), video("shot-source"), b, splitB, a, splitA,
        { ...video("final"), metadata: { resultOrigin: "timeline" } }, { ...a, id: "image", type: "image" }] });
    expect(choices.filter(item => item.selected).map(item => item.node.id)).toEqual([a.id, b.id, "split-a", "split-b"]);
    expect(editingVideoChoices({ nodes: [video("upload-source")] })).toEqual([]);
});

test("剪辑使用真实片段及返回音轨；未取回的片段不能悄悄略过", () => {
    expect(timeline().clips.map(clip => [clip.nodeId, clip.startMs, clip.durationMs, clip.volume])).toEqual([
        [a.id, 0, 14000, 1], [b.id, 14000, 6000, 1],
    ]);
    expect(() => editingTimeline([a, b], { "resource:new-a": resources["resource:new-a"] }, [], node => node.metadata.storageKey)).toThrow("尚有 1 段");
});

test("字幕按剪掉的片头及新时间线起点换算，并裁掉片尾外内容", () => {
    const entries = editedSubtitleEntries([
        { startMs: 0, endMs: 1200, text: "已剪掉" },
        { startMs: 1500, endMs: 2700, text: "跨越片头" },
        { startMs: 3000, endMs: 6000, text: "正文" },
        { startMs: 6500, endMs: 9000, text: "跨越片尾" },
        { startMs: 8500, endMs: 10000, text: "已剪掉" },
    ], { sourceStartMs: 2000, startMs: 10000, durationMs: 5000 });
    expect(entries.map(item => [item.startMs, item.endMs, item.text])).toEqual([
        [10000, 10700, "跨越片头"], [11000, 14000, "正文"], [14500, 15000, "跨越片尾"],
    ]);
});

test("重新识别字幕替换旧字幕；失败前不改变已有时间线", () => {
    const original = timeline();
    const first = replaceEditingSubtitles(original, [{ startMs: 0, endMs: 1000, text: "旧字幕" }]);
    const next = replaceEditingSubtitles(first, [{ startMs: 500, endMs: 1200, text: "新字幕" }]);
    expect(next.clips.filter(clip => clip.kind === "subtitle").map(clip => clip.text)).toEqual(["新字幕"]);
    expect(original.clips).toHaveLength(2);
    expect(next.output?.burnSubtitles).toBe(true);
});

test("不同画布分别保存；载入、裁剪和字幕操作可以撤销，不写源节点", async () => {
    const saved = new Map<string, TimelineProject>();
    const save = async (id: string, value: TimelineProject) => { saved.set(id, structuredClone(value)); };
    const first = createFilmEditorStore("canvas-a", undefined, save);
    const second = createFilmEditorStore("canvas-b", undefined, save);
    first.getState().dispatch({ op: "film.replaceTimeline", payload: timeline() });
    first.getState().dispatch({ op: "trimClip", payload: { id: "video-0", sourceStartMs: 2000, durationMs: 12000 } });
    await flushFilmEditor(first);
    second.getState().dispatch({ op: "film.replaceTimeline", payload: { ...timeline(), clips: [timeline().clips[1]] } });
    await flushFilmEditor(second);
    expect(saved.get("canvas-a")?.clips[0].sourceStartMs).toBe(2000);
    expect(saved.get("canvas-b")?.clips).toHaveLength(1);
    first.getState().undo();
    expect(first.getState().project?.clips[0].sourceStartMs).toBe(0);
    await flushFilmEditor(first);
    expect(a.metadata.storageKey).toBe("resource:new-a");
});

test("保存失败必须阻止导出或离开；不能显示已保存", async () => {
    const editor = createFilmEditorStore("failed-canvas", timeline(), async () => { throw new Error("磁盘写入失败"); });
    editor.getState().dispatch({ op: "film.output", payload: { fps: 24 } });
    await expect(flushFilmEditor(editor)).rejects.toThrow("磁盘写入失败");
    expect(editor.getState().isDirty).toBe(true);
    expect(editor.getState().lastSavedAt).toBe(null);
});

test("音乐可提前添加；重载分镜保留音乐与输出配置，裁齐片尾，不再用旧字幕", async () => {
    const editor = createFilmEditorStore("music", undefined, async () => {});
    editor.getState().dispatch({ op: "film.music", payload: { storageKey: "resource:bgm", name: "背景音乐", durationMs: 7000, volume: 0.15 } });
    editor.getState().dispatch({ op: "film.output", payload: { width: 720, height: 1280, burnSubtitles: true } });
    const next = reloadEditingTimeline(editor.getState().project, timeline());
    expect(next.output).toMatchObject({ width: 720, height: 1280, burnSubtitles: true });
    expect(next.clips.filter(clip => clip.kind === "audio").map(clip => [clip.startMs, clip.durationMs, clip.volume])).toEqual([
        [0, 7000, 0.15], [7000, 7000, 0.15], [14000, 6000, 0.15],
    ]);
    expect(next.clips.filter(clip => clip.kind === "video").every(clip => clip.volume === 1)).toBe(true);
    editor.getState().dispatch({ op: "film.replaceTimeline", payload: next });
    editor.getState().dispatch({ op: "film.music", payload: null });
    expect(editingMusic(editor.getState().project)).toBe(null);
    expect(editor.getState().project.clips.filter(clip => clip.kind === "video")).toHaveLength(2);
    editor.getState().undo();
    expect(editingMusic(editor.getState().project)?.storageKey).toBe("resource:bgm");
    await flushFilmEditor(editor);
});

test("同批分镜重开仍使用相同导出身份，画布或结果改变后才产生新身份", async () => {
    const rows = inputRows([a, b], resources);
    const original = await automaticFilmOperation("canvas", rows);
    expect(await automaticFilmOperation("canvas", structuredClone(rows))).toBe(original);
    expect(await automaticFilmOperation("other-canvas", rows)).not.toBe(original);
    expect(await automaticFilmOperation("canvas", [{ ...rows[0], storageKey: "resource:new-result" }, rows[1]])).not.toBe(original);
    const failed = { ...a, metadata: { ...a.metadata, taskOutcome: notChargedTaskOutcome() } };
    expect(inputRows([failed], resources)[0].ready).toBe(false);
});

test("分镜乱序返回自动插入编号位置，已有裁剪字幕与音乐随片段移动，预设保持", async () => {
    const editor = createFilmEditorStore("autofill", undefined, async () => {});
    const allRows = inputRows([b, a], resources);
    editor.getState().dispatch({ op: "film.output", payload: { width: 720, height: 1280, fps: 25 } });
    editor.getState().dispatch({ op: "film.music", payload: { storageKey: "resource:bgm", name: "音乐", durationMs: 7000, volume: .15 } });
    const partial = fillEditingTimeline(editor.getState().project, [{ ...allRows[0], ready: false }, allRows[1]]);
    expect(partial.clips.filter(clip => clip.kind === "video").map(clip => clip.nodeId)).toEqual([b.id]);
    editor.getState().dispatch({ op: "film.replaceTimeline", payload: partial });
    const id = partial.clips.find(clip => clip.kind === "video")!.id;
    editor.getState().dispatch({ op: "trimClip", payload: { id, sourceStartMs: 1000, durationMs: 4000 } });
    editor.getState().dispatch({ op: "film.replaceSubtitles", payload: [{ startMs: 500, endMs: 1500, text: "手改字幕" }] });
    const complete = fillEditingTimeline(editor.getState().project, allRows);
    expect(complete.clips.filter(clip => clip.kind === "video").map(clip => [clip.nodeId, clip.startMs, clip.durationMs, clip.sourceStartMs])).toEqual([
        [a.id, 0, 14000, 0], [b.id, 14000, 4000, 1000],
    ]);
    expect(complete.clips.find(clip => clip.kind === "subtitle")).toMatchObject({ startMs: 14500, text: "手改字幕", durationMs: 1000 });
    expect(complete.clips.filter(clip => clip.kind === "audio").map(clip => [clip.startMs, clip.durationMs, clip.volume])).toEqual([
        [0, 7000, .15], [7000, 7000, .15], [14000, 4000, .15],
    ]);
    expect(complete.output).toMatchObject({ width: 720, height: 1280, fps: 25, burnSubtitles: true });
    expect(fillEditingTimeline(complete, allRows)).toBe(complete);
    editor.getState().dispatch({ op: "film.replaceTimeline", payload: complete });
    await flushFilmEditor(editor);
    expect(editor.getState().project.durationMs).toBe(18000);
});

test("重生成期间保留旧片占位，新片返回只替换对应片段并清除对应旧字幕", () => {
    const original = replaceEditingSubtitles(timeline(), [
        { startMs: 1000, endMs: 2000, text: "第一段字幕" }, { startMs: 15000, endMs: 16000, text: "第二段旧字幕" },
    ]);
    const rows = inputRows([a, b], resources);
    expect(fillEditingTimeline(original, [rows[0], { ...rows[1], ready: false }])).toBe(original);
    const updated = fillEditingTimeline(original, [rows[0], { ...rows[1], storageKey: "resource:new-round", durationMs: 8000, sourceDurationMs: 8000 }]);
    expect(updated.clips.filter(clip => clip.kind === "video").map(clip => clip.directMedia?.storageKey)).toEqual(["resource:new-a", "resource:new-round"]);
    expect(updated.clips.filter(clip => clip.kind === "subtitle").map(clip => clip.text)).toEqual(["第一段字幕"]);
    expect(new Set(updated.clips.map(clip => clip.id)).size).toBe(updated.clips.length);
    expect(original.clips[1].directMedia?.storageKey).toBe("resource:new-b");
});

test("自动回填保留同一源视频已经拆开的片段，不把切好的片段合回原片", async () => {
    const editor = createFilmEditorStore("split", timeline(), async () => {});
    editor.getState().dispatch({ op: "splitClip", payload: { id: "video-0", splitAtMs: 5000 } });
    const original = editor.getState().project;
    const rows = inputRows([a, b], resources);
    expect(fillEditingTimeline(original, rows)).toBe(original);
    expect(editingSourcesMatch(original, rows)).toBe(true);
    const next = fillEditingTimeline(original, [...rows, { ...rows[1], nodeId: "new-c", storageKey: "resource:c" }]);
    expect(next.clips.filter(clip => clip.nodeId === a.id).map(clip => [clip.durationMs, clip.sourceStartMs])).toEqual([[5000, 0], [9000, 5000]]);
    await flushFilmEditor(editor);
});
