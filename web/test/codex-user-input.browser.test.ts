import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import type { ChatUserInput, CodexSession } from "../src/services/api/codex-chat";

let browser: Browser;
let script: string;
let css: string;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/codex-user-input-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(builder) { builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) })); } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    css = (await Promise.all(build.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text()))).join("\n");
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
}, 30_000);
afterAll(() => browser?.close());

function input(name: string): ChatUserInput {
    return { id: "77", threadId: "native-thread", turnId: "turn", itemId: "choice", isBlocking: true,
        questions: [{ id: "face", header: name, question: `确认${name}的候选形象？`, isOther: true,
            options: [{ label: "确认此形象", description: `固定这张脸 ![${name}候选](resource:face-${name === "父亲" ? "a" : "b"})` }, { label: "换一个", description: "重新准备本人物候选" }] }],
    };
}

async function open(page: Page, options: { failFirst?: boolean; gate?: Promise<void>; brokenImage?: boolean } = {}) {
    const sessions: Record<string, CodexSession> = {
        workspace: { conversationId: "conversation-a", busy: true, access: "full", messages: [], approvals: [], userInputs: [input("父亲")] },
        "canvas-b": { conversationId: "conversation-b", busy: true, access: "full", messages: [], approvals: [], userInputs: [input("母亲")] },
    };
    const replies: { scope: string; conversationId: string; id: string; answers: Record<string, { answers: string[] }> }[] = [];
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const ok = (data: unknown) => ({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
    await page.route("https://codex-input.test/**", async route => {
        const url = new URL(route.request().url());
        if (url.pathname === "/harness.js") return route.fulfill({ contentType: "application/javascript", body: script });
        if (url.pathname === "/harness.css") return route.fulfill({ contentType: "text/css", body: css });
        if (url.pathname === "/api/codex/status") return route.fulfill(ok({ ready: true, executable: "local", defaultModel: "configured", models: [] }));
        if (url.pathname === "/api/codex/session") return route.fulfill(ok(sessions[url.searchParams.get("scope") || "workspace"]));
        if (url.pathname === "/api/skills/manager") return route.fulfill(ok({ root: "central", skills: [] }));
        if (url.pathname.startsWith("/api/resources/")) return options.brokenImage ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="400"><rect width="320" height="400" fill="#c9ac7b"/><circle cx="160" cy="140" r="60" fill="#765b42"/></svg>' });
        if (url.pathname === "/api/codex/user-input") {
            const reply = route.request().postDataJSON();
            replies.push(reply);
            if (options.failFirst && replies.length === 1) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: 503, msg: "暂时无法回传，请重试" }) });
            if (reply.scope === "workspace") await options.gate;
            const state = sessions[reply.scope];
            state.messages.push({ role: "user", text: "选择：" + reply.answers.face.answers[0], userInput: { questions: state.userInputs![0].questions, answers: reply.answers } });
            state.userInputs = []; state.busy = false;
            return route.fulfill(ok(state));
        }
        return route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>' });
    });
    await page.goto("https://codex-input.test/");
    await page.getByRole("dialog", { name: "确认本次选择" }).waitFor();
    return { sessions, replies, errors };
}

test("image choice waits for input, reopens, preserves failed answers and records the original choice", async () => {
    const page = await browser.newPage();
    try {
        const state = await open(page, { failFirst: true });
        const dialog = page.getByRole("dialog");
        expect(await dialog.getByRole("button", { name: "提交选择并继续" }).isDisabled()).toBe(true);
        expect(await dialog.getByRole("radio", { checked: true }).count()).toBe(0);
        const picture = dialog.getByRole("img", { name: "父亲候选" });
        await picture.waitFor();
        await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.chat-choice-images img')?.naturalWidth === 320);
        await dialog.getByRole("radio", { name: /确认此形象/ }).check();
        await dialog.getByRole("button", { name: "稍后选择" }).click();
        await page.getByRole("button", { name: "查看并选择" }).click();
        expect(await dialog.getByRole("radio", { name: /确认此形象/ }).isChecked()).toBe(true);
        await dialog.getByRole("button", { name: "提交选择并继续" }).click();
        await dialog.getByText("暂时无法回传，请重试").waitFor();
        expect(await dialog.getByRole("radio", { name: /确认此形象/ }).isChecked()).toBe(true);
        await dialog.getByRole("button", { name: "提交选择并继续" }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByText("选择：确认此形象", { exact: true }).waitFor();
        expect(state.replies).toHaveLength(2);
        expect(state.replies[1]).toEqual({ scope: "workspace", conversationId: "conversation-a", id: "77", answers: { face: { answers: ["确认此形象"] } } });
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
}, 30_000);

test("switching canvas during submission keeps the answer and late response on the original conversation", async () => {
    const page = await browser.newPage();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        const state = await open(page, { gate });
        await page.getByRole("radio", { name: "其他／补充要求" }).check();
        await page.getByRole("textbox", { name: "父亲的答复" }).fill("换一个，瘦一点");
        const pending = page.waitForRequest(request => new URL(request.url()).pathname === "/api/codex/user-input");
        await page.getByRole("button", { name: "提交选择并继续" }).click(); await pending;
        await page.getByRole("button", { name: "收起弹窗" }).click();
        await page.getByRole("button", { name: "切换画布" }).click();
        await page.getByText("确认母亲的候选形象？", { exact: true }).waitFor();
        release();
        await page.getByRole("radio", { name: "换一个" }).check();
        await page.getByRole("button", { name: "提交选择并继续" }).click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(state.replies.map(reply => [reply.scope, reply.conversationId, reply.answers.face.answers[0]])).toEqual([
            ["workspace", "conversation-a", "换一个，瘦一点"], ["canvas-b", "conversation-b", "换一个"],
        ]);
        expect(state.sessions.workspace.messages.at(-1)?.text).toBe("选择：换一个，瘦一点");
        expect(state.errors).toEqual([]);
    } finally { release(); await page.close(); }
}, 30_000);

test("choice dialog protects selected canvas nodes from Delete and Backspace, and restores shortcuts when closed", async () => {
    const page = await browser.newPage();
    try {
        await open(page);
        for (const key of ["Backspace", "Delete"]) {
            await page.getByRole("radio", { name: "其他／补充要求" }).check();
            const field = page.getByRole("textbox", { name: "父亲的答复" });
            await field.fill("修改"); await field.press(key);
            await page.getByRole("button", { name: "提交选择并继续" }).focus(); await page.keyboard.press(key);
            await page.getByRole("dialog").locator("legend").click(); await page.keyboard.press(key);
        }
        expect(await page.getByTestId("selected-node").textContent()).toContain("删除次数：0");
        await page.getByRole("button", { name: "稍后选择" }).click();
        await page.getByTestId("selected-node").click(); await page.keyboard.press("Delete");
        expect(await page.getByTestId("selected-node").textContent()).toContain("删除次数：1");
    } finally { await page.close(); }
}, 30_000);

test("narrow window and both themes retain readable choices, scrolling and visible image failures", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 640 } });
    try {
        await open(page, { brokenImage: true });
        await page.getByText("候选图读取失败，请回画布核对").waitFor();
        for (const dark of [false, true]) {
            if (dark) {
                await page.getByRole("button", { name: "稍后选择" }).click();
                await page.getByRole("button", { name: "切换主题" }).click();
                await page.getByRole("button", { name: "查看并选择" }).click();
            }
            const layout = await page.getByRole("dialog").evaluate(element => {
                const rect = element.getBoundingClientRect();
                const text = element.querySelector(".chat-choice-text")!;
                const color = getComputedStyle(text).color;
                const background = getComputedStyle(element.querySelector(".ant-modal-container")!).backgroundColor;
                return { left: rect.left, right: rect.right, viewport: innerWidth, color, background, overflow: getComputedStyle(element.querySelector(".ant-modal-body")!).overflowY };
            });
            expect(layout.left).toBeGreaterThanOrEqual(0); expect(layout.right).toBeLessThanOrEqual(layout.viewport);
            expect(layout.color).not.toBe(layout.background); expect(layout.overflow).toBe("auto");
            await page.getByRole("radio", { name: "换一个" }).check();
            expect(await page.getByRole("button", { name: "提交选择并继续" }).isEnabled()).toBe(true);
        }
    } finally { await page.close(); }
}, 30_000);
