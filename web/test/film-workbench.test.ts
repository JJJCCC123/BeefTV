import { expect, test } from "bun:test";
import { buildFilmTimeline, defaultSettings, inputRows, orderedVideos, parseFilmSrt, renderSignature, validateCues } from "../../plugin-packages/beeftv-plugin-film-workbench/model.mjs";

const node = (id: string, number = 1, part = 1) => ({ id, type: "video", title: id, metadata: { storageKey: `resource:${id}`, seconds: "99", videoSegmentPlan: { sourceVideoNumber: number, subsegmentIndex: part } } });
const resource = (durationMs = 700) => ({ status: "ready", durationMs, width: 1280, height: 720 });
const rows = () => inputRows([node("a"), node("b", 2)], { "resource:a": resource(), "resource:b": resource(500) });

test("乱序返回仍按视频编号和 A/B 顺序合并，未改源节点", () => {
    const nodes = [node("4b", 4, 2), node("2", 2), node("4a", 4, 1)];
    const original = structuredClone(nodes);
    expect(orderedVideos(nodes).map(item => item.id)).toEqual(["2", "4a", "4b"]);
    expect(nodes).toEqual(original);
    expect(orderedVideos(nodes, ["4b", "4a", "2"]).map(item => item.id)).toEqual(["4b", "4a", "2"]);
});

test("片段尚未返回时保留占位，不能只合并已完成部分", () => {
    const pending = inputRows([node("a"), node("b", 2)], { "resource:a": resource() });
    expect(pending).toHaveLength(2);
    expect(pending[1].ready).toBe(false);
    expect(() => buildFilmTimeline(pending, defaultSettings())).toThrow("尚有 1 段视频未就绪");
});

test("使用真实资源时长，镜头声音和用户画布时间线不被覆盖", () => {
    const settings = { ...defaultSettings(), originalVolume: 0 };
    const result = buildFilmTimeline(rows(), settings);
    expect(result.durationMs).toBe(1200);
    expect(result.clips.map(clip => clip.startMs)).toEqual([0, 700]);
    expect(result.clips[0].volume).toBe(0);
    expect(result.clips[0].directMedia.storageKey).toBe("resource:a");
    expect(result.output).toMatchObject({ width: 1280, height: 720, burnSubtitles: false });
});

test("重新生成仍在取回时不拿旧媒体合成", () => {
    const source = { ...node("a"), metadata: { ...node("a").metadata, taskOutcome: { phase: "fetching" } } };
    expect(inputRows([source], { "resource:a": resource() })[0].ready).toBe(false);
});

test("生成补足时长在剪辑时裁掉，保留真实源片长并保持分镜节奏", () => {
    const sources = [2, .4].map((durationSeconds, i) => ({ ...node(String(i)), metadata: {
        ...node(String(i)).metadata, videoSegmentPlan: { sourceVideoNumber: 1, subsegmentIndex: i + 1, durationSeconds },
    } }));
    const sourceRows = inputRows(sources, { "resource:0": resource(3041), "resource:1": resource(3041) });
    const result = buildFilmTimeline(sourceRows, defaultSettings());
    expect(result.durationMs).toBe(2400);
    expect(result.clips.map(clip => [clip.startMs, clip.durationMs, clip.sourceDurationMs])).toEqual([[0, 2000, 3041], [2000, 400, 3041]]);
    expect(result.clips[1].directMedia.durationMs).toBe(3041);
    const tooShort = inputRows([sources[0]], { "resource:0": resource(1000) });
    expect(tooShort[0].ready).toBe(false);
    expect(() => buildFilmTimeline(tooShort, defaultSettings())).toThrow("未就绪");
});

test("换片、顺序、音量与字幕变化均使旧成片失效", () => {
    const settings = defaultSettings(), source = rows();
    const original = renderSignature(source, settings);
    expect(renderSignature([...source].reverse(), settings)).not.toBe(original);
    expect(renderSignature([{ ...source[0], storageKey: "resource:new" }, source[1]], settings)).not.toBe(original);
    expect(renderSignature(source, { ...settings, originalVolume: 0.5 })).not.toBe(original);
});

test("原导出台 SRT 可导入多行字幕并按毫秒交给本地渲染", () => {
    const settings = defaultSettings();
    settings.subtitles = { enabled: true, srt: "1\n00:00:00,100 --> 00:00:00,600\n第一行\n第二行" };
    const result = buildFilmTimeline(rows(), settings);
    expect(result.clips.at(-1)).toMatchObject({ kind: "subtitle", startMs: 100, durationMs: 500, text: "第一行\n第二行" });
    expect(result.output.burnSubtitles).toBe(true);
});

test("字幕格式、重叠、超长及空字幕明确报错", () => {
    expect(() => parseFilmSrt("1\n00:61:00,000 --> 00:62:00,000\n错误")).toThrow();
    expect(() => validateCues([{ start: 0, end: 1, text: "a" }, { start: 0.5, end: 1.2, text: "b" }], 2)).toThrow();
    expect(() => validateCues([{ start: 0, end: 3, text: "a" }], 2)).toThrow();
    expect(() => buildFilmTimeline(rows(), { ...defaultSettings(), subtitles: { enabled: true, srt: "" } })).toThrow("请先导入");
});

test("背景音乐按真实长度循环或只放一遍，最后一段准确裁切", () => {
    const settings = { ...defaultSettings(), music: { storageKey: "resource:music", name: "音乐", durationMs: 500 } };
    const looped = buildFilmTimeline(rows(), settings).clips.filter(clip => clip.kind === "audio");
    expect(looped.map(clip => [clip.startMs, clip.durationMs])).toEqual([[0, 500], [500, 500], [1000, 200]]);
    expect(buildFilmTimeline(rows(), { ...settings, musicLoop: false }).clips.filter(clip => clip.kind === "audio")).toHaveLength(1);
});

test("非视频输入不会混进成片，缺失资源不会伪装成功", () => {
    expect(inputRows([{ ...node("a"), type: "image" }], {})).toEqual([]);
    const deleted = inputRows([node("a")], { "resource:a": { error: "素材已删除" } });
    expect(deleted[0].problem).toBe("素材已删除");
    expect(() => buildFilmTimeline(deleted, defaultSettings())).toThrow();
});
