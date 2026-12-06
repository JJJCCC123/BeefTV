import { expect, test } from "bun:test";
import { currentFilmPublication, filmPublicationDelivery, filmPublicationText, parseFilmPublication,
    prepareFilmPublication, publicationCoverPrompt } from "../../plugin-packages/beeftv-plugin-film-workbench/workspace-publication.mjs";

const response = { title: "雨中重逢", coverDescription: "雨中的车站，两位旧友相望，暖色电影画面。", topics: ["老友", "重逢"] };
function fixture() {
    const calls: any[] = [], tasks = new Map<string, any>();
    const input = { canvasId: "canvas-a", source: { identity: "current-round", size: "9:16", scriptText: "整理剧本：老友在车站重逢。", text: "不要使用分镜草稿" },
        preference: { topicScope: "情感、重逢", manualTopics: "#本地生活 #重逢", publicationModel: "" } };
    const host = { defaultPublicationModel: () => "text-a", findTask: async (operation: string, canvas: string) => tasks.get(canvas + operation),
        generatePublication: async (request: any) => { calls.push(request); const task = { id: "text-" + calls.length };
            tasks.set(request.canvasId + request.operationId, task); return task; },
        publicationText: async () => JSON.stringify(response) };
    return { input, host, calls };
}

test("一次文本任务生成名称、封面描述和话题；重开及修改手动话题只取回原结果", async () => {
    const { input, host, calls } = fixture();
    const first = await prepareFilmPublication(input, host);
    input.preference.manualTopics = "#另一个手动话题";
    const again = await prepareFilmPublication(structuredClone(input), host);
    expect(again).toEqual(first);
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toContain(input.source.scriptText);
    expect(calls[0].prompt).toContain("情感、重逢");
    expect(calls[0].prompt).not.toContain("不要使用分镜草稿");
    const cover = publicationCoverPrompt(input.source, first);
    expect(cover).toContain(response.coverDescription);
    expect(cover).toContain(response.title);
    expect(cover).not.toContain(input.source.scriptText);
});

test("剧本、话题范围或文本模型变化时使用对应新任务，旧结果不会被当作本轮信息", async () => {
    const { input, host, calls } = fixture();
    const first = await prepareFilmPublication(input, host);
    expect(currentFilmPublication({ ...input.preference, publication: first }, first.sourceKey, "text-a")).toEqual(first);
    const variants = [
        { ...input, source: { ...input.source, identity: "new-round" } },
        { ...input, preference: { ...input.preference, topicScope: "校园" } },
        { ...input, preference: { ...input.preference, publicationModel: "text-b" } },
    ];
    for (const variant of variants) {
        const result = await prepareFilmPublication(variant, host);
        expect(result.requestKey).not.toBe(first.requestKey);
        expect(currentFilmPublication({ ...variant.preference, publication: first }, result.sourceKey, "text-a")).toBeNull();
    }
    expect(new Set(calls.map(call => call.operationId)).size).toBe(4);
});

test("AI 标题可作为文件名，手动标题优先，手动话题即使在自动范围外也保留并去重", () => {
    expect(filmPublicationDelivery({}, response, "画布名").fileName).toBe("雨中重逢");
    const delivery = filmPublicationDelivery({ fileName: "我的第1集", manualTopics: "#重逢，#本地生活；老友 #本地生活" }, response, "画布名");
    expect(delivery.fileName).toBe("我的第1集");
    expect(delivery.topics).toEqual(["老友", "重逢", "本地生活"]);
    expect(filmPublicationText(delivery)).toContain("视频名称：我的第1集");
    expect(filmPublicationText(delivery)).toContain("#老友 #重逢 #本地生活");
    expect(filmPublicationText(delivery)).toContain(response.coverDescription);
});

test("无效 AI 返回明确失败，再次取回不重复购买文本任务", async () => {
    for (const text of ["这不是 JSON", JSON.stringify({ title: "标题", topics: [] }), JSON.stringify({ ...response, topics: [123] })]) {
        const { input, host, calls } = fixture();
        host.publicationText = async () => text;
        await expect(prepareFilmPublication(input, host)).rejects.toThrow("发布信息");
        await expect(prepareFilmPublication(input, host)).rejects.toThrow("发布信息");
        expect(calls).toHaveLength(1);
    }
    expect(parseFilmPublication("```json\n" + JSON.stringify(response) + "\n```")).toEqual(response);
});
