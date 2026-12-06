import { expect, test } from "bun:test";
import { filmCoverSource, filmSourceKey, coverFileName } from "../../plugin-packages/beeftv-plugin-film-workbench/workspace-cover-model.mjs";

function fixture() {
    const source = { id: "source", type: "video", metadata: { storageKey: "resource:original" } };
    const controller = { id: "recognition", type: "text", metadata: { referenceNodeIds: ["source"],
        content: "不要把所有识别原稿都塞进封面", shotAnalysisState: { sourceResourceId: "original", executionId: "round-1" } } };
    const node = { id: "segment", type: "video", title: "01", metadata: { storageKey: "resource:generated", prompt: "节点提示词草稿",
        videoSegmentPlan: { videoLabel: "01", videoMotionPrompt: "本轮：红衣主角在雨中送别。" },
        redrawOutput: { controllerNodeId: "recognition", executionId: "round-1" } } };
    const canvas = { id: "a", nodes: [source, controller, node,
        { id: "old-script", type: "text", metadata: { content: "上一条视频内容不能进封面" } }], connections: [] };
    const timeline = { clips: [{ nodeId: "segment", kind: "video", startMs: 0, directMedia: { storageKey: "resource:generated" } }], output: { width: 1080, height: 1920 } };
    return { canvas, timeline, source, controller, node };
}
const resourceKey = (node: any) => node.metadata.storageKey;

test("封面只使用当前剪辑分镜文本，比例跟随成片；不扫描全画布正文", () => {
    const { canvas, timeline } = fixture();
    const actual = filmCoverSource(canvas, timeline, resourceKey);
    expect(actual.problem).toBeUndefined();
    expect(actual.prompt).toContain("本轮：红衣主角在雨中送别。");
    expect(actual.prompt).not.toContain("上一条视频内容");
    expect(actual.prompt).not.toContain("不要把所有识别原稿");
    expect(actual.prompt).not.toContain("节点提示词草稿");
    expect(actual.size).toBe("9:16");
});

test("换原片、换轮次、混用旧资源时拒绝沿用旧封面文本", () => {
    for (const change of [
        (f: ReturnType<typeof fixture>) => { f.source.metadata.storageKey = "resource:new-original"; },
        (f: ReturnType<typeof fixture>) => { f.controller.metadata.shotAnalysisState.executionId = "round-2"; },
        (f: ReturnType<typeof fixture>) => { f.node.metadata.storageKey = "resource:new-generated"; },
    ]) {
        const value = fixture(); change(value);
        const actual = filmCoverSource(value.canvas, value.timeline, resourceKey);
        expect(actual.problem).toBeTruthy();
        expect(actual.text).toBeUndefined();
    }
});

test("封面绑定正文和实际分镜资源；换正文后旧回执不会匹配", async () => {
    const value = fixture();
    const first = filmCoverSource(value.canvas, value.timeline, resourceKey);
    value.node.metadata.videoSegmentPlan.videoMotionPrompt = "第二轮：人物在雪中重逢。";
    const second = filmCoverSource(value.canvas, value.timeline, resourceKey);
    expect(await filmSourceKey(first.identity)).not.toBe(await filmSourceKey(second.identity));
    expect(coverFileName("本集", "image/jpeg")).toBe("本集.封面.jpg");
    expect(() => coverFileName("本集", "video/mp4")).toThrow();
});

test("发布信息读取绑定的本轮整理剧本，拆开的同一片段不重复正文", async () => {
    const value = fixture();
    Object.assign(value.controller.metadata, { redrawWorkflow: { executionId: "round-1", steps: [{ stage: "script", nodeId: "script" }] } });
    value.canvas.nodes.push({ id: "script", type: "text", metadata: { content: "整理剧本：多年后，两人在雨中重逢。" } } as any);
    value.timeline.clips.push({ ...value.timeline.clips[0], startMs: 2000 });
    const first = filmCoverSource(value.canvas, value.timeline, resourceKey);
    expect(first.scriptText).toBe("整理剧本：多年后，两人在雨中重逢。");
    expect(first.text.match(/红衣主角/g)).toHaveLength(1);
    (value.canvas.nodes.find(node => node.id === "script")!.metadata as any).content = "整理剧本：这次是雪中告别。";
    const changed = filmCoverSource(value.canvas, value.timeline, resourceKey);
    expect(await filmSourceKey(first.identity)).not.toBe(await filmSourceKey(changed.identity));
});

test("绑定剧本缺失、尚在生成或流程已经换轮时，不用旧正文生成发布信息", () => {
    for (const condition of ["missing", "generating", "round"]) {
        const value = fixture();
        Object.assign(value.controller.metadata, { redrawWorkflow: { executionId: condition === "round" ? "round-2" : "round-1",
            steps: [{ stage: "script", nodeId: "script" }] } });
        if (condition !== "missing") value.canvas.nodes.push({ id: "script", type: "text", metadata: { content: "上次剧本",
            ...(condition === "generating" ? { taskId: "new-script", taskOutcome: { phase: "running" } } : {}) } } as any);
        expect(filmCoverSource(value.canvas, value.timeline, resourceKey).problem).toBeTruthy();
    }
});
