import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { execFileSync } from "node:child_process";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const artifacts = process.env.FILM_WORKSPACE_ARTIFACTS;
const previewDirectory = process.env.FILM_WORKSPACE_PREVIEW_DIR;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/film-workspace-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" }, plugins: [{ name: "alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(item => item.path.endsWith(".js"))!.text();
    const dist = import.meta.dir + "/../dist/static";
    const css = readdirSync(dist).filter(name => name.endsWith(".css")).map(name => readFileSync(dist + "/" + name, "utf8")).join("\n");
    const video = process.env.FILM_WORKSPACE_PREVIEW_VIDEO ? readFileSync(process.env.FILM_WORKSPACE_PREVIEW_VIDEO)
        : execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=4", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4", "-af", "afade=t=in:st=0:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"]);
    server = Bun.serve({ port: 0, fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (url.pathname === "/api/canvas-projects") return Response.json({ code: 0, data: { projects: [
            { id: "a", title: "民谣演出" }, { id: "b", title: "第二个画布" }], total: 2, hasMore: false } });
        if (url.pathname.endsWith("/file") || url.pathname === "/sample.mp4") {
            const clip = /\/resources\/(clip-[1-6])\/file$/.exec(url.pathname)?.[1];
            const preview = previewDirectory && clip ? `${previewDirectory}/${clip}.mp4` : "";
            return new Response(preview && existsSync(preview) ? readFileSync(preview) : video, { headers: { "Content-Type": "video/mp4" } });
        }
        if (url.pathname.includes("/api/")) return Response.json({ code: 0, data: { resource: { id: "clip-1", status: "ready", durationMs: 4000 } } });
        return new Response(`<!doctype html><html class="${url.searchParams.get("theme") === "dark" ? "dark" : "light"}"><meta charset="utf-8"><style>${css}html,body,#root{height:100%;margin:0}.app-page-header{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}h1{font-size:16px;line-height:22px;font-weight:500;margin:0}.app-page-header-main{display:flex;align-items:center;gap:16px}.app-page-header>div{display:flex;gap:8px}</style><div id="root" class="app-user-workspace app-product-workspace"></div><script type="module" src="/harness.js"></script></html>`, { headers: { "Content-Type": "text/html;charset=utf-8" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(path => path && existsSync(path));
    browser = await chromium.launch({ executablePath, headless: true });
    if (artifacts) mkdirSync(artifacts, { recursive: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

async function switchCanvas(page: Page) {
    const picker = page.getByRole("button", { name: "选择其他画布", exact: true });
    const title = await picker.getAttribute("title");
    await picker.click();
    await page.waitForFunction(previous => {
        const current = document.querySelector(".film-canvas-picker")?.getAttribute("title");
        return current && current !== previous;
    }, title);
}

test("空画布预设导出后，新建并返回的生成分镜也会自动载入和导出", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href + "?empty=1");
        await page.getByLabel("输出尺寸", { exact: true }).selectOption("1920x1080");
        await page.getByRole("switch", { name: "片段齐全后自动导出", exact: true }).check();
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(0);
        await page.evaluate(() => (window as any).__finish.addSegment("new-segment", 1));
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        const timeline = await page.evaluate(() => (window as any).__finish.submitted[0].timeline);
        expect(timeline.clips.filter((clip: any) => clip.kind === "video").map((clip: any) => clip.nodeId)).toEqual(["new-segment"]);
        expect(timeline.output).toMatchObject({ width: 1920, height: 1080 });
    } finally { await page.close(); }
}, 30_000);

test("开启字幕后，视频返回自动生成实际声音字幕，无需点击识别或开启自动导出", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href + "?pendingAll=1");
        await page.getByRole("button", { name: "字幕配置", exact: true }).click();
        await page.getByRole("switch", { name: "烧录字幕", exact: true }).check();
        expect(await page.evaluate(() => (window as any).__finish.transcriptions)).toEqual([]);
        await page.evaluate(() => (window as any).__finish.finishSegment());
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.some((clip: any) => clip.kind === "subtitle"));
        expect(await page.evaluate(() => (window as any).__finish.transcriptions)).toEqual(["resource:clip-2"]);
        await page.evaluate(() => (window as any).__finish.finishSegment("resource:clip-1", "clip-1"));
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.filter((clip: any) => clip.kind === "subtitle").length === 2);
        expect(await page.evaluate(() => (window as any).__finish.transcriptions)).toEqual(["resource:clip-2", "resource:clip-1"]);
        const cues = await page.evaluate(() => (window as any).__finish.store.getState().project.clips
            .filter((clip: any) => clip.kind === "subtitle").map((clip: any) => [clip.startMs, clip.text]));
        expect(cues).toEqual([[0, "新生成声音对应的字幕"], [4000, "新生成声音对应的字幕"]]);
        expect(await page.evaluate(() => (window as any).__finish.submitted)).toEqual([]);
    } finally { await page.close(); }
}, 30_000);

test("关闭自动回填后保留手工剪辑，重开画布仍保持关闭", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href);
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.length === 2);
        await page.getByRole("switch", { name: "视频返回后自动回填", exact: true }).uncheck();
        await page.evaluate(() => (window as any).__finish.finishSegment("resource:replacement"));
        await page.getByRole("button", { name: "刷新画布片段", exact: true }).click();
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips[1].directMedia.storageKey)).toBe("resource:clip-2");
        await switchCanvas(page);
        await switchCanvas(page);
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[aria-label="视频返回后自动回填"]')?.disabled === false);
        expect(await page.getByRole("switch", { name: "视频返回后自动回填", exact: true }).isChecked()).toBe(false);
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips[1].directMedia.storageKey)).toBe("resource:clip-2");
    } finally { await page.close(); }
}, 30_000);

test("取消选中的等待片段不混入自动成片，重开后保留选择且不重复导出", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href + "?pending=1");
        await page.getByRole("checkbox", { name: "选用 视频 2", exact: true }).uncheck();
        await page.getByRole("switch", { name: "片段齐全后自动导出", exact: true }).check();
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        expect(await page.evaluate(() => (window as any).__finish.submitted[0].timeline.clips.filter((clip: any) => clip.kind === "video").map((clip: any) => clip.nodeId))).toEqual(["clip-1"]);
        await page.getByRole("button", { name: "模拟导出完成", exact: true }).click();
        await page.getByRole("button", { name: "另存 MP4", exact: true }).waitFor();
        await switchCanvas(page);
        await switchCanvas(page);
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[aria-label="选用 视频 2"]')?.disabled === false);
        expect(await page.getByRole("checkbox", { name: "选用 视频 2", exact: true }).isChecked()).toBe(false);
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(1);
    } finally { await page.close(); }
}, 30_000);

test("乱序视频返回即自动回填，齐全后按预设导出到文件夹，全程无需导入或刷新", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url.href + "?pendingAll=1");
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[aria-label="视频返回后自动回填"]')?.disabled === false);
        expect(await page.getByRole("switch", { name: "视频返回后自动回填", exact: true }).isChecked()).toBe(true);
        await page.getByRole("button", { name: "选择画布导出文件夹", exact: true }).click();
        await page.getByLabel("导出文件名", { exact: true }).fill("预设成片");
        await page.getByLabel("导出文件名", { exact: true }).blur();
        await page.getByLabel("输出尺寸", { exact: true }).selectOption("720x1280");
        await page.getByLabel("帧率", { exact: true }).selectOption("25");
        await page.getByLabel("上传背景音乐", { exact: true }).setInputFiles({ name: "音乐.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("audio-fixture") });
        await page.getByLabel("背景音乐音量", { exact: true }).fill("15");
        await page.getByRole("switch", { name: "片段齐全后自动导出", exact: true }).check();
        await page.evaluate(() => (window as any).__finish.finishSegment());
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.filter((clip: any) => clip.kind === "video").length === 1);
        expect(await page.evaluate(() => (window as any).__finish.submitted)).toEqual([]);
        await page.evaluate(() => {
            const state = (window as any).__finish.store.getState();
            const clip = state.project.clips.find((clip: any) => clip.kind === "video");
            state.dispatch({ op: "trimClip", payload: { id: clip.id, sourceStartMs: 500, durationMs: 3500 } });
            state.dispatch({ op: "film.replaceSubtitles", payload: [{ startMs: 500, endMs: 1200, text: "保留手改字幕" }] });
            (window as any).__finish.finishSegment("resource:clip-1", "clip-1");
        });
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        const payload = await page.evaluate(() => (window as any).__finish.submitted[0]);
        expect(payload.timeline.output).toMatchObject({ width: 720, height: 1280, fps: 25, burnSubtitles: true });
        expect(payload.timeline.clips.filter((clip: any) => clip.kind === "video").map((clip: any) => [clip.nodeId, clip.startMs, clip.durationMs, clip.sourceStartMs])).toEqual([
            ["clip-1", 0, 4000, 0], ["clip-2", 4000, 3500, 500],
        ]);
        expect(payload.timeline.clips.find((clip: any) => clip.text === "保留手改字幕").startMs).toBe(4500);
        expect(await page.evaluate(() => (window as any).__finish.transcriptions)).toEqual(["resource:clip-1"]);
        expect(payload.timeline.clips.filter((clip: any) => clip.kind === "audio").map((clip: any) => [clip.durationMs, clip.volume])).toEqual([[3000, .15], [3000, .15], [1500, .15]]);
        await page.getByRole("button", { name: "模拟导出完成", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.saves.length === 1);
        expect(await page.evaluate(() => (window as any).__finish.saves[0])).toEqual({ canvasId: "a", storageKey: "resource:final", fileName: "预设成片.mp4" });
        await switchCanvas(page);
        await switchCanvas(page);
        await page.getByRole("button", { name: "另存 MP4", exact: true }).waitFor();
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(1);
        expect(errors).toEqual([]);
        if (artifacts) await page.screenshot({ path: artifacts + "/workspace-autofill.png" });
    } finally { await page.close(); }
}, 50_000);

test("简版保留画面和声音两行，双列分镜与预览随窗口自适应", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href + "?theme=dark");
        await page.getByLabel("视频原声轨道", { exact: true }).waitFor();
        expect(await page.locator('.film-sequence-row[data-kind="video"]').count()).toBe(1);
        expect(await page.getByRole("navigation", { name: "剪辑设置分类" }).getByRole("button").count()).toBe(2);
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.filter((clip: any) => clip.kind === "video").length === 2);
        expect(await page.getByRole("button", { name: "播放", exact: true }).isEnabled()).toBe(true);
        expect(await page.getByRole("button", { name: "选用 原始视频" }).count()).toBe(0);
        expect(await page.locator(".film-source-card").count()).toBe(2);
        const cards = await page.locator(".film-source-card").evaluateAll(elements => elements.map(element => element.getBoundingClientRect().y));
        expect(cards[0]).toBe(cards[1]);
        await page.getByRole("button", { name: "字幕配置", exact: true }).click();
        for (const [width, height] of [[2560, 1377], [1920, 1200], [1424, 920], [1280, 720], [1024, 768]]) {
            await page.setViewportSize({ width, height });
            await page.waitForFunction(() => {
                const frame = document.querySelector(".editor-preview-frame")?.getBoundingClientRect();
                return frame && frame.width > 100 && frame.height > 100 && Math.abs(frame.width / frame.height - 16 / 9) < .02;
            });
            const box = await page.getByLabel("剪辑时间线", { exact: true }).boundingBox();
            expect(box!.y + box!.height).toBeLessThanOrEqual(height);
            const footer = await page.locator(".film-workspace-footer").boundingBox();
            expect(footer!.y + footer!.height).toBeLessThanOrEqual(height);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            const exportButton = await page.getByRole("button", { name: "合并导出", exact: true }).boundingBox();
            expect(exportButton!.y + exportButton!.height).toBeLessThanOrEqual(height);
            expect(await page.locator(".app-page-header").evaluate(element => parseInt(getComputedStyle(element).paddingLeft))).toBeGreaterThanOrEqual(20);
            if (artifacts && width === 1424) await page.screenshot({ path: artifacts + "/workspace-empty-1424.png" });
        }
        await page.setViewportSize({ width: 720, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.getByRole("button", { name: "描边白字", exact: true }).scrollIntoViewIfNeeded();
        expect(await page.getByLabel("字号", { exact: true }).isVisible()).toBe(true);
    } finally { await page.close(); }
}, 30_000);

test("从顶部切换生成分镜来源，剪辑稿独立保存且不显示项目节点卡片", async () => {
    const page = await browser.newPage({ viewport: { width: 1424, height: 920 } });
    const queries: string[] = [];
    page.on("request", request => { if (request.url().includes("/api/canvas-projects?")) queries.push(request.url()); });
    try {
        await page.goto(server.url.href + "?picker=1");
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        const picker = page.getByRole("combobox", { name: "切换剪辑画布" });
        await picker.click();
        await page.getByText("第二个画布", { exact: true }).last().click();
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.length === 1);
        expect(await page.locator(".film-source-card").count()).toBe(1);
        await picker.click();
        await page.getByText("民谣演出", { exact: true }).last().click();
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.length === 2);
        expect(await page.getByText(/个节点/).count()).toBe(0);
        expect(queries.length).toBeGreaterThan(0);
        expect(queries.every(url => new URL(url).searchParams.get("pageSize") === "12")).toBe(true);
    } finally { await page.close(); }
}, 30_000);

test("时间轴真实定位，原声波形与静音沿用视频轨道，不重复创建音轨", async () => {
    const page = await browser.newPage({ viewport: { width: 1424, height: 920 } });
    try {
        await page.goto(server.url.href + "?theme=dark");
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.locator('.film-sequence-row[data-kind="video"] button').nth(1).click();
        expect(await page.evaluate(() => (window as any).__finish.store.getState().transportMs)).toBe(4000);
        await page.getByRole("button", { name: "回到开头", exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll(".film-audio-waveform path").length === 2);
        const path = page.locator(".film-audio-waveform path").first();
        const original = await path.getAttribute("d");
        await page.evaluate(() => {
            const state = (window as any).__finish.store.getState();
            state.dispatch({ op: "trimClip", payload: { id: state.project.clips.find((clip: any) => clip.nodeId === "clip-1").id, sourceStartMs: 1000, durationMs: 3000 } });
        });
        await page.waitForFunction(previous => document.querySelector(".film-audio-waveform path")?.getAttribute("d") !== previous, original);
        await page.getByRole("button", { name: "静音视频原声", exact: true }).click();
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.tracks.find((track: any) => track.kind === "video").muted)).toBe(true);
        await page.waitForFunction(() => document.querySelector<HTMLVideoElement>(".editor-preview-frame video")?.muted === true);
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips.filter((clip: any) => clip.kind === "audio").length)).toBe(0);
    } finally { await page.close(); }
}, 30_000);

test.skipIf(!previewDirectory)("六段真实素材连续播放并保留声音，呈现简版导出工作区", async () => {
    const page = await browser.newPage({ viewport: { width: 1600, height: 940 } });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url.href + "?theme=dark&preview=1");
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.waitForFunction(() => document.querySelectorAll(".film-source-picture img").length === 6);
        await page.waitForFunction(() => document.querySelector<HTMLVideoElement>(".editor-preview-frame video")?.readyState! >= 2);
        expect(await page.locator(".film-source-card").count()).toBe(6);
        expect(await page.getByRole("button", { name: "合并导出", exact: true }).isEnabled()).toBe(true);
        expect(await page.locator(".editor-preview-frame video").evaluate((video: HTMLVideoElement) => video.muted)).toBe(false);
        const firstSource = await page.locator(".editor-preview-frame video").getAttribute("src");
        await page.getByRole("button", { name: "播放", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.store.getState().transportMs > 1900);
        await page.getByRole("button", { name: "暂停", exact: true }).click();
        expect(await page.locator(".editor-preview-frame video").getAttribute("src")).not.toBe(firstSource);
        expect(await page.locator('.film-source-card[data-current="true"] strong').textContent()).toBe("视频 2");
        expect(errors).toEqual([]);
        await page.getByRole("button", { name: "回到开头", exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.editor-preview-sourcebar [title="视频 1"]')
            && document.querySelector<HTMLVideoElement>(".editor-preview-frame video")?.readyState! >= 2);
        if (artifacts) await page.screenshot({ path: artifacts + "/workspace-real-media.png", fullPage: true });
        await page.getByLabel("上传背景音乐", { exact: true }).setInputFiles({ name: "背景音乐.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("audio-fixture") });
        await page.getByLabel("背景音乐音量", { exact: true }).waitFor();
        expect(await page.locator('.film-sequence-row[data-kind="audio"]').count()).toBe(1);
        if (artifacts) await page.screenshot({ path: artifacts + "/workspace-real-bgm.png", fullPage: true });
        await page.getByRole("button", { name: "字幕配置", exact: true }).click();
        await page.getByRole("button", { name: "识别并替换字幕（本地）" }).click();
        await page.getByRole("button", { name: /新生成声音对应的字幕/ }).first().click();
        if (artifacts) await page.screenshot({ path: artifacts + "/workspace-real-subtitles.png", fullPage: true });
    } finally { await page.close(); }
}, 30_000);

test("画布外载入、裁剪、生成字幕、导出和跨画布保存", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url.href);
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.length === 2);
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLVideoElement>(".editor-preview-viewport video")].some(video => video.readyState >= 2 && video.videoWidth > 0));
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".film-source-picture img")].some(img => img.complete && img.naturalWidth > 0));
        expect(await page.getByRole("checkbox", { name: "选用 原始视频" }).count()).toBe(0);
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips.map((clip: any) => clip.nodeId))).toEqual(["clip-1", "clip-2"]);
        await page.evaluate(() => {
            const state = (window as any).__finish.store.getState();
            state.dispatch({ op: "trimClip", payload: { id: state.project.clips.find((clip: any) => clip.nodeId === "clip-1").id, sourceStartMs: 500, durationMs: 3500 } });
        });
        await page.getByRole("button", { name: "字幕配置", exact: true }).click();
        await page.getByRole("button", { name: "识别并替换字幕（本地）" }).click();
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.some((clip: any) => clip.kind === "subtitle"));
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips.find((clip: any) => clip.kind === "subtitle").durationMs)).toBe(700);
        await page.getByRole("button", { name: /新生成声音对应的字幕/ }).first().click();
        await page.getByRole("textbox", { name: "字幕文本", exact: true }).fill("测试修改后的字幕");
        await page.getByRole("spinbutton", { name: "开始时间（秒）" }).fill("0.1");
        await page.getByRole("spinbutton", { name: "开始时间（秒）" }).blur();
        await page.evaluate(() => (window as any).__finish.store.getState().setTransportMs(200));
        await page.getByRole("img", { name: "测试修改后的字幕", exact: true }).waitFor();
        await page.getByRole("button", { name: "高亮字幕", exact: true }).click();
        await page.getByLabel("字号", { exact: true }).selectOption("42");
        await page.getByLabel("字幕位置", { exact: true }).selectOption("top");
        await page.getByLabel("字幕位置", { exact: true }).scrollIntoViewIfNeeded();
        expect(await page.getByRole("button", { name: "合并导出", exact: true }).isVisible()).toBe(true);
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips.find((clip: any) => clip.kind === "subtitle").startMs)).toBe(100);
        await page.getByRole("button", { name: "导出配置", exact: true }).click();
        await page.getByRole("button", { name: "合并导出", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        expect(await page.evaluate(() => (window as any).__finish.submitted[0].timeline.output.burnSubtitles)).toBe(true);
        expect(await page.evaluate(() => (window as any).__finish.submitted[0].timeline.output.subtitleStyle)).toEqual({ preset: "highlight", fontSize: 42, position: "top" });
        await switchCanvas(page);
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await switchCanvas(page);
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.length === 4);
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips[0].sourceStartMs)).toBe(500);
        await page.getByRole("button", { name: "模拟导出完成" }).click();
        await page.getByRole("button", { name: "导出配置", exact: true }).click();
        await page.getByRole("button", { name: "另存 MP4", exact: true }).waitFor();
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(1);
        expect(await page.evaluate(() => (window as any).__finish.source[0].nodes[2].metadata.prompt)).toBe("保留原提示词");
        expect(errors).toEqual([]);
        if (artifacts) await page.screenshot({ path: artifacts + "/workspace-light.png", fullPage: true });
    } finally { await page.close(); }
}, 60_000);

test("深色和窄窗口可操作，时间线与页底保持在界面内", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href + "?theme=dark");
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.length === 2);
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLVideoElement>(".editor-preview-viewport video")].some(video => video.readyState >= 2 && video.videoWidth > 0));
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".film-source-picture img")].some(img => img.complete && img.naturalWidth > 0));
        if (artifacts) await page.screenshot({ path: artifacts + "/workspace-dark.png", fullPage: true });
        await page.setViewportSize({ width: 720, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const top = await page.getByLabel("剪辑时间线", { exact: true }).boundingBox();
        expect(top?.height).toBeGreaterThan(120);
        if (artifacts) await page.screenshot({ path: artifacts + "/workspace-narrow.png", fullPage: true });
    } finally { await page.close(); }
}, 60_000);

test("明确拒绝可修正重试；连接中断后跨画布只查询原导出", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href);
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.getByRole("button", { name: "导出配置", exact: true }).click();
        await page.evaluate(() => { (window as any).__finish.failNextRender = 400; });
        await page.getByRole("button", { name: "合并导出", exact: true }).click();
        await page.getByRole("alert").filter({ hasText: "导出参数不正确" }).waitFor();
        expect(await page.getByRole("button", { name: "合并导出", exact: true }).isEnabled()).toBe(true);
        await page.evaluate(() => { const fixture = (window as any).__finish; fixture.failNextRender = 503; fixture.admissionVisible = false; });
        await page.getByRole("button", { name: "合并导出", exact: true }).click();
        await page.getByRole("button", { name: "查询原合成任务", exact: true }).waitFor();
        await switchCanvas(page);
        await switchCanvas(page);
        await page.getByRole("button", { name: "导出配置", exact: true }).click();
        const recover = page.getByRole("button", { name: "查询原合成任务", exact: true });
        await recover.click();
        await page.getByRole("alert").filter({ hasText: "尚未找到原合成任务" }).waitFor();
        await page.evaluate(() => { (window as any).__finish.admissionVisible = true; });
        await recover.click();
        await page.getByRole("button", { name: "正在合成…", exact: true }).first().waitFor();
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(2);
        expect(await page.evaluate(() => (window as any).__finish.tasks.length)).toBe(1);
    } finally { await page.close(); }
}, 30_000);

test("背景音乐可上传、调音量、同步试听；重新载入和导出保留音乐，移除不影响原声", async () => {
    const page = await browser.newPage({ viewport: { width: 1424, height: 920 } });
    try {
        await page.goto(server.url.href + "?theme=dark");
        await page.getByLabel("上传背景音乐", { exact: true }).setInputFiles({ name: "测试背景音乐.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("audio-fixture") });
        await page.getByLabel("背景音乐音量", { exact: true }).waitFor();
        await page.getByLabel("背景音乐音量", { exact: true }).fill("15");
        await page.getByLabel("输出尺寸", { exact: true }).selectOption("720x1280");
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.filter((clip: any) => clip.kind === "video").length === 2);
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips.filter((clip: any) => clip.kind === "audio")
            .map((clip: any) => [clip.startMs, clip.durationMs, clip.volume]))).toEqual([[0, 3000, .15], [3000, 3000, .15], [6000, 2000, .15]]);
        expect(await page.getByLabel("输出尺寸", { exact: true }).inputValue()).toBe("720x1280");
        await page.getByRole("button", { name: "播放", exact: true }).click();
        await page.waitForFunction(() => {
            const audio = document.querySelector<HTMLAudioElement>('audio[aria-label="背景音乐预览"]');
            const video = document.querySelector<HTMLVideoElement>(".editor-preview-viewport video");
            return audio && !audio.paused && audio.currentTime > .2 && video && !video.paused;
        });
        expect(await page.locator('audio[aria-label="背景音乐预览"]').evaluate((element: HTMLAudioElement) => element.volume)).toBe(.15);
        await page.getByRole("button", { name: "暂停", exact: true }).click();
        await page.waitForFunction(() => document.querySelector<HTMLAudioElement>('audio[aria-label="背景音乐预览"]')?.paused);
        await page.getByLabel("时间轴定位（秒）", { exact: true }).fill("4.5");
        await page.waitForFunction(() => Math.abs((document.querySelector<HTMLAudioElement>('audio[aria-label="背景音乐预览"]')?.currentTime || 0) - 1.5) < .25);
        await page.getByRole("button", { name: "合并导出", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        expect(await page.evaluate(() => (window as any).__finish.submitted[0].timeline.clips.filter((clip: any) => clip.kind === "audio").length)).toBe(3);
        if (artifacts) await page.screenshot({ path: artifacts + "/workspace-bgm.png" });
        await page.getByRole("button", { name: "移除背景音乐", exact: true }).click();
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips.filter((clip: any) => clip.kind === "audio").length)).toBe(0);
        expect(await page.evaluate(() => (window as any).__finish.store.getState().project.clips.filter((clip: any) => clip.kind === "video").every((clip: any) => clip.volume === 1))).toBe(true);
        expect(await page.locator('audio[aria-label="背景音乐预览"]').count()).toBe(0);
    } finally { await page.close(); }
}, 30_000);

test("最后一段返回后自动导出全部分镜、字幕和音乐；切换和刷新不重复，换新片才开下一轮", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href + "?pending=1");
        await page.getByLabel("上传背景音乐", { exact: true }).setInputFiles({ name: "背景音乐.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("audio-fixture") });
        await page.getByRole("button", { name: "字幕配置", exact: true }).click();
        await page.getByRole("switch", { name: "烧录字幕", exact: true }).check();
        await page.getByRole("button", { name: "导出配置", exact: true }).click();
        await page.getByRole("switch", { name: "片段齐全后自动导出", exact: true }).check();
        await page.getByRole("button", { name: "刷新画布片段", exact: true }).click();
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(0);
        await page.evaluate(() => (window as any).__finish.finishSegment());
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        const result = await page.evaluate(() => (window as any).__finish.submitted[0]);
        expect(result.timeline.clips.filter((clip: any) => clip.kind === "video").map((clip: any) => clip.nodeId)).toEqual(["clip-1", "clip-2"]);
        expect(result.timeline.clips.filter((clip: any) => clip.kind === "subtitle").map((clip: any) => clip.startMs)).toEqual([0, 4000]);
        expect(result.timeline.clips.filter((clip: any) => clip.kind === "audio").map((clip: any) => clip.durationMs)).toEqual([3000, 3000, 2000]);
        expect(result.clientOperationId.startsWith("film-auto-")).toBe(true);
        await switchCanvas(page);
        await page.getByRole("switch", { name: "片段齐全后自动导出", exact: true }).waitFor();
        expect(await page.getByRole("switch", { name: "片段齐全后自动导出", exact: true }).isChecked()).toBe(false);
        await switchCanvas(page);
        await page.getByRole("button", { name: "模拟导出完成", exact: true }).click();
        await page.getByRole("button", { name: "另存 MP4", exact: true }).waitFor();
        await page.getByRole("button", { name: "刷新画布片段", exact: true }).click();
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(1);
        await page.evaluate(() => (window as any).__finish.finishSegment("resource:clip-2-new"));
        await page.getByRole("button", { name: "刷新画布片段", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 2);
        expect(await page.evaluate(() => (window as any).__finish.submitted[1].timeline.clips.filter((clip: any) => clip.kind === "video")[1].directMedia.storageKey)).toBe("resource:clip-2-new");
        expect(await page.evaluate(() => (window as any).__finish.transcriptions.length)).toBe(3);
    } finally { await page.close(); }
}, 40_000);

test("自动导出被拒绝后保留错误，不循环提交，可以手动修正重试", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href);
        await page.evaluate(() => { (window as any).__finish.failNextRender = 400; });
        await page.getByRole("switch", { name: "片段齐全后自动导出", exact: true }).check();
        await page.getByRole("alert").filter({ hasText: "导出参数不正确" }).waitFor();
        await page.getByRole("button", { name: "刷新画布片段", exact: true }).click();
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(1);
        await switchCanvas(page);
        await switchCanvas(page);
        await page.getByRole("button", { name: "合并导出", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 2);
        expect(await page.evaluate(() => (window as any).__finish.tasks.length)).toBe(1);
    } finally { await page.close(); }
}, 30_000);

test("文件夹、BGM、封面模型按画布保存，成片按提交时文件名保存并等待本轮封面", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href);
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.getByRole("textbox", { name: "导出文件名", exact: true }).fill("第一集");
        await page.getByRole("button", { name: "选择画布导出文件夹", exact: true }).click();
        await page.getByText("test-exports/a", { exact: true }).waitFor();
        await page.getByLabel("上传背景音乐", { exact: true }).setInputFiles({ name: "画布A音乐.wav", mimeType: "audio/wav", buffer: Buffer.from("test audio") });
        await page.locator(".film-cover-panel > summary").click();
        await page.getByLabel("封面模型", { exact: true }).selectOption("image-a");
        await page.getByRole("switch", { name: "导出时自动生成封面", exact: true }).check();
        await switchCanvas(page);
        await page.getByRole("textbox", { name: "导出文件名", exact: true }).waitFor();
        expect(await page.getByRole("textbox", { name: "导出文件名", exact: true }).inputValue()).toBe("第二个画布");
        expect(await page.getByText("test-exports/a", { exact: true }).count()).toBe(0);
        expect(await page.getByText("画布A音乐.wav", { exact: true }).count()).toBe(0);
        await page.locator(".film-cover-panel > summary").click();
        expect(await page.getByLabel("封面模型", { exact: true }).inputValue()).toBe("");
        expect(await page.getByRole("switch", { name: "导出时自动生成封面", exact: true }).isChecked()).toBe(false);
        await switchCanvas(page);
        await page.waitForFunction(() => (document.querySelector('[aria-label="导出文件名"]') as HTMLInputElement)?.value === "第一集");
        await page.getByText("test-exports/a", { exact: true }).waitFor();
        await page.getByText("画布A音乐.wav", { exact: true }).waitFor();
        await page.locator(".film-cover-panel > summary").click();
        expect(await page.getByLabel("封面模型", { exact: true }).inputValue()).toBe("image-a");
        await page.getByRole("button", { name: "合并导出", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        expect(await page.evaluate(() => (window as any).__finish.covers[0].model)).toBe("image-a");
        await page.getByRole("textbox", { name: "导出文件名", exact: true }).fill("下一集名称");
        await page.getByRole("button", { name: "模拟导出完成", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.saves.length === 1);
        expect(await page.evaluate(() => (window as any).__finish.saves[0])).toEqual({ canvasId: "a", storageKey: "resource:final", fileName: "第一集.mp4" });
        await page.evaluate(() => (window as any).__finish.finishCover());
        await page.waitForFunction(() => (window as any).__finish.saves.length === 2);
        expect(await page.evaluate(() => (window as any).__finish.saves[1].fileName)).toBe("第一集.封面.png");
        expect(await page.evaluate(() => (window as any).__finish.covers.length)).toBe(1);
    } finally { await page.close(); }
}, 35_000);

test("新一轮视频不显示旧封面，重新生成使用当前文本；不把全画布内容交给模型", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href);
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.locator(".film-cover-panel > summary").click();
        await page.getByLabel("封面模型", { exact: true }).selectOption("image-b");
        await page.getByRole("button", { name: "生成封面", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.covers.length === 1);
        await page.evaluate(() => (window as any).__finish.finishCover());
        await page.getByAltText("当前视频生成的封面", { exact: true }).waitFor();
        await page.evaluate(() => { (window as any).__finish.finishSegment("resource:second-round"); (window as any).__finish.changeText("换片后：雪中重逢的全新故事。"); });
        await page.getByRole("button", { name: "刷新画布片段", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.store.getState().project.clips.some((clip: any) => clip.directMedia?.storageKey === "resource:second-round"));
        expect(await page.getByAltText("当前视频生成的封面", { exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: "生成封面", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.covers.length === 2);
        const requests = await page.evaluate(() => (window as any).__finish.covers);
        expect(requests[1].sourceKey).not.toBe(requests[0].sourceKey);
        expect(requests[1].prompt).toContain("雪中重逢的全新故事");
        expect(requests[1].prompt).not.toContain("保留原提示词");
    } finally { await page.close(); }
}, 30_000);

test("封面提交连接中断后重开查询原任务，不重复出图", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href);
        await page.getByRole("button", { name: /^(重新)?载入所选片段$/ }).click();
        await page.locator(".film-cover-panel > summary").click();
        await page.getByLabel("封面模型", { exact: true }).selectOption("image-a");
        await page.evaluate(() => { (window as any).__finish.failCoverSubmit = 503; });
        await page.getByRole("button", { name: "生成封面", exact: true }).click();
        await page.getByRole("alert").filter({ hasText: "封面提交连接中断" }).waitFor();
        await switchCanvas(page);
        await switchCanvas(page);
        await page.evaluate(() => (window as any).__finish.finishCover());
        await page.locator(".film-cover-panel > summary").click();
        await page.getByAltText("当前视频生成的封面", { exact: true }).waitFor();
        expect(await page.evaluate(() => (window as any).__finish.covers.length)).toBe(1);
    } finally { await page.close(); }
}, 30_000);

test("空剪辑稿开启自动封面与自动导出后，片段齐全会自动载入、出封面并合成", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href);
        await page.getByRole("button", { name: "选择画布导出文件夹", exact: true }).click();
        await page.locator(".film-cover-panel > summary").click();
        await page.getByLabel("封面模型", { exact: true }).selectOption("image-a");
        await page.getByRole("switch", { name: "导出时自动生成封面", exact: true }).check();
        await page.getByRole("switch", { name: "片段齐全后自动导出", exact: true }).check();
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        const value = await page.evaluate(() => ({ covers: (window as any).__finish.covers, submitted: (window as any).__finish.submitted }));
        expect(value.covers).toHaveLength(1);
        expect(value.covers[0].prompt).toContain("本轮片段 1：演出现场。");
        expect(value.submitted[0].timeline.clips.filter((clip: any) => clip.kind === "video")).toHaveLength(2);
        await page.getByRole("button", { name: "模拟导出完成", exact: true }).click();
        await page.evaluate(() => (window as any).__finish.finishCover());
        await page.waitForFunction(() => (window as any).__finish.saves.length === 2);
        expect(await page.evaluate(() => (window as any).__finish.saves.map((save: any) => save.canvasId))).toEqual(["a", "a"]);
    } finally { await page.close(); }
}, 30_000);

test("每画布独立话题范围和目录，一次剧本 AI 结果用于标题、封面和发布信息，重出封面复用文本任务", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url.href + "?script=1");
        await page.getByRole("button", { name: "选择画布导出文件夹", exact: true }).click();
        await page.locator(".film-cover-panel > summary").click();
        await page.getByLabel("发布信息文本模型", { exact: true }).selectOption("text-b");
        await page.getByLabel("本画布话题范围", { exact: true }).fill("民谣、音乐演出");
        await page.getByLabel("手动添加话题", { exact: true }).fill("#民谣 #现场记录 #我自己的标签");
        await page.getByLabel("封面模型", { exact: true }).selectOption("image-a");
        await page.getByRole("button", { name: "生成封面", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.covers.length === 1);
        expect(await page.getByLabel("导出文件名", { exact: true }).inputValue()).toBe("舞台上的重逢");
        const request = await page.evaluate(() => (window as any).__finish.publications[0]);
        expect(request.model).toBe("text-b");
        expect(request.prompt).toContain("民谣、音乐演出");
        expect(request.prompt).toContain("本轮整理剧本：歌手在舞台上与旧友重逢。");
        expect(request.prompt).not.toContain("本轮片段 1");
        expect(request.prompt).not.toContain("无关故事");
        await page.evaluate(() => (window as any).__finish.finishCover());
        await page.getByAltText("当前视频生成的封面", { exact: true }).waitFor();
        await page.getByRole("button", { name: "重新生成封面", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.covers.length === 2);
        expect(await page.evaluate(() => (window as any).__finish.publications.length)).toBe(1);
        await switchCanvas(page);
        await page.locator(".film-cover-panel > summary").click();
        expect(await page.getByLabel("本画布话题范围", { exact: true }).inputValue()).toBe("");
        expect(await page.getByLabel("手动添加话题", { exact: true }).inputValue()).toBe("");
        await page.getByRole("button", { name: "选择画布导出文件夹", exact: true }).click();
        await page.getByLabel("本画布话题范围", { exact: true }).fill("动画、冒险");
        await page.getByLabel("手动添加话题", { exact: true }).fill("#画布B话题");
        await page.getByLabel("手动添加话题", { exact: true }).blur();
        await switchCanvas(page);
        await page.getByText("test-exports/a", { exact: true }).waitFor();
        await page.locator(".film-cover-panel > summary").click();
        expect(await page.getByLabel("本画布话题范围", { exact: true }).inputValue()).toBe("民谣、音乐演出");
        expect(await page.getByLabel("手动添加话题", { exact: true }).inputValue()).toBe("#民谣 #现场记录 #我自己的标签");
        await page.getByRole("button", { name: "生成发布信息", exact: true }).click();
        await page.getByLabel("本轮发布信息", { exact: true }).waitFor();
        await page.getByRole("button", { name: "合并导出", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.submitted.length === 1);
        await page.getByRole("button", { name: "模拟导出完成", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.saves.length === 2 && (window as any).__finish.textSaves.length === 1);
        const saved = await page.evaluate(() => ({ media: (window as any).__finish.saves, text: (window as any).__finish.textSaves[0],
            publications: (window as any).__finish.publications.length, covers: (window as any).__finish.covers.length }));
        expect(saved.media.map((item: any) => [item.canvasId, item.fileName])).toEqual([["a", "舞台上的重逢.mp4"], ["a", "舞台上的重逢.封面.png"]]);
        expect(saved.text).toMatchObject({ canvasId: "a", fileName: "舞台上的重逢.发布信息.txt", directory: "test-exports/a" });
        expect(saved.text.text).toContain("#民谣 #演出 #现场记录 #我自己的标签");
        expect(saved.text.text).not.toContain("画布B话题");
        expect(saved.publications).toBe(1);
        expect(saved.covers).toBe(2);
        expect(errors).toEqual([]);
        for (const [theme, width] of [["light", 1500], ["dark", 1500], ["dark", 720]] as const) {
            await page.evaluate(value => { document.documentElement.className = value; }, theme);
            await page.setViewportSize({ width, height: 1000 });
            await page.getByLabel("本轮发布信息", { exact: true }).scrollIntoViewIfNeeded();
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            if (artifacts) await page.screenshot({ path: artifacts + `/workspace-publication-${theme}-${width}.png` });
        }
    } finally { await page.close(); }
}, 45_000);

test("文本 AI 等待期间剧本发生变化，旧发布信息不写回也不提交封面", async () => {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    try {
        await page.goto(server.url.href);
        await page.locator(".film-cover-panel > summary").click();
        await page.getByLabel("封面模型", { exact: true }).selectOption("image-a");
        await page.evaluate(() => { (window as any).__finish.pausePublication = true; });
        await page.getByRole("button", { name: "生成封面", exact: true }).click();
        await page.waitForFunction(() => (window as any).__finish.publications.length === 1);
        await page.evaluate(() => { (window as any).__finish.changeText("已换成另一条故事"); (window as any).__finish.finishPublication(); });
        await page.getByRole("alert").filter({ hasText: "生成期间剧本或视频已变化" }).waitFor();
        expect(await page.getByLabel("本轮发布信息", { exact: true }).count()).toBe(0);
        expect(await page.evaluate(() => (window as any).__finish.covers.length)).toBe(0);
        expect(await page.evaluate(() => (window as any).__finish.submitted.length)).toBe(0);
    } finally { await page.close(); }
}, 30_000);
