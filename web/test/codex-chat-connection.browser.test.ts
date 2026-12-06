import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page, type Route } from "playwright";
import type { CodexSession, CodexStatus } from "../src/services/api/codex-chat";

let browser: Browser;
let script: string;
let css: string;

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/codex-chat-skills-harness.tsx"],
        target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    css = (await Promise.all(build.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text()))).join("\n");
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
}, 30_000);

afterAll(async () => { await browser?.close(); });

const ok = (data: unknown) => ({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
const unavailable = { status: 503, contentType: "application/json", body: JSON.stringify({ code: 503, msg: "本地服务启动中" }) };
const ready: CodexStatus = {
    ready: true, executable: "local", defaultModel: "default-model",
    models: ["default-model", "picked-model"].map(model => ({ id: model, model, displayName: model, isDefault: model === "default-model" })),
};
const session: CodexSession = { messages: [{ role: "assistant", text: "已有对话" }], skills: [], busy: false, approvals: [], access: "full" };

async function openPanel(page: Page, handlers: {
    status?: (route: Route, count: number) => Promise<void>;
    session?: (route: Route, count: number) => Promise<void>;
    message?: (route: Route) => Promise<void>;
} = {}) {
    page.setDefaultTimeout(12_000);
    const state = { statusCalls: 0, sessionCalls: 0, messageCalls: 0, errors: [] as string[] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("https://chat-connection.test/**", async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/harness.js") return route.fulfill({ contentType: "application/javascript", body: script });
        if (path === "/harness.css") return route.fulfill({ contentType: "text/css", body: css });
        if (/^\/api\/(codex|workbuddy)\/status$/.test(path)) {
            state.statusCalls++;
            return handlers.status ? handlers.status(route, state.statusCalls) : route.fulfill(ok(ready));
        }
        if (/^\/api\/(codex|workbuddy)\/session$/.test(path)) {
            state.sessionCalls++;
            return handlers.session ? handlers.session(route, state.sessionCalls) : route.fulfill(ok(session));
        }
        if (path === "/api/codex/message") {
            state.messageCalls++;
            return handlers.message ? handlers.message(route) : route.fulfill(ok(session));
        }
        if (path === "/api/skills/manager") return route.fulfill(ok({
            root: "central", skills: [{ slug: "shots", name: "分镜设计", description: "镜头语言", installed: true }], directories: [],
        }));
        if (path.endsWith("/schedules")) return route.fulfill(ok([]));
        if (path === "/api/codex/image") {
            if (route.request().method() === "POST") return route.fulfill(ok({ id: "shot.png", name: "截图.png" }));
            return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=", "base64") });
        }
        return route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>' });
    });
    await page.goto("https://chat-connection.test/");
    await page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true }).waitFor();
    return state;
}

test("a real session timeout reconnects automatically and clears the stale error without losing the draft", async () => {
    const page = await browser.newPage();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        const state = await openPanel(page, { session: async (route, count) => {
            if (count === 1) await gate;
            await route.fulfill(ok(session));
        } });
        await page.getByText("正在读取 Codex 对话…", { exact: false }).waitFor();
        const composer = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await composer.fill("等待恢复时写的草稿");
        await page.getByRole("alert").getByText("读取对话超时，正在自动重试…", { exact: true }).waitFor();
        await page.getByText("正在重新连接本机 Codex…", { exact: false }).waitFor();
        expect(await page.getByText("已连接本机 Codex", { exact: false }).count()).toBe(0);
        release();
        await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
        await page.getByText("已有对话", { exact: true }).waitFor();
        expect(await page.getByRole("alert").count()).toBe(0);
        expect(await composer.inputValue()).toBe("等待恢复时写的草稿");
        expect(state.statusCalls).toBe(1);
        expect(state.sessionCalls).toBeGreaterThanOrEqual(2);
        expect(state.errors).toEqual([]);
    } finally { release(); await page.close(); }
}, 25_000);

test("an initial status failure retries automatically even when session reads succeed", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page, { status: (route, count) => route.fulfill(count === 1 ? unavailable : ok(ready)) });
        await page.getByRole("alert").getByText("本地服务启动中", { exact: true }).waitFor();
        await page.getByText("已有对话", { exact: true }).waitFor();
        expect(await page.getByText("已连接本机 Codex", { exact: false }).count()).toBe(0);
        await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
        expect(await page.getByRole("alert").count()).toBe(0);
        expect(state.statusCalls).toBe(2);
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
}, 20_000);

test("a status response with an error is retried and never displayed as connected", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page, { status: (route, count) => route.fulfill(ok(count === 1 ? { ...ready, error: "模型目录暂未就绪" } : ready)) });
        await page.getByText("Codex 尚未就绪", { exact: false }).waitFor();
        await page.getByRole("alert").getByText("模型目录暂未就绪", { exact: true }).waitFor();
        expect(await page.getByText("已连接本机 Codex", { exact: false }).count()).toBe(0);
        await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
        expect(await page.getByRole("alert").count()).toBe(0);
        expect(state.statusCalls).toBe(2);
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
}, 20_000);

test("manual reconnect keeps the draft, selected model, skills and attached image", async () => {
    const page = await browser.newPage();
    let failing = false;
    try {
        const state = await openPanel(page, { session: route => route.fulfill(failing ? unavailable : ok(session)) });
        await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
        const model = page.getByRole("combobox", { name: "Codex 模型", exact: true });
        await model.click(); await model.fill("picked-model"); await model.press("ArrowDown"); await model.press("Enter");
        const composer = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await composer.fill("/技能");
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("searchbox", { name: "搜索全部技能", exact: true }).fill("分镜");
        await dialog.getByRole("checkbox", { name: "选择 分镜设计", exact: true }).check();
        await dialog.getByRole("button", { name: "使用所选技能", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        await composer.evaluate(element => {
            const data = new DataTransfer();
            data.items.add(new File([new Uint8Array([1, 2, 3])], "截图.png", { type: "image/png" }));
            element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        });
        await page.getByRole("img", { name: "截图.png", exact: true }).waitFor();
        await composer.fill("重连后继续编辑");
        failing = true;
        await page.getByRole("alert").waitFor();
        failing = false;
        await page.getByRole("button", { name: "重试连接", exact: true }).click();
        await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
        expect(await composer.inputValue()).toBe("重连后继续编辑");
        expect(await page.getByRole("img", { name: "截图.png", exact: true }).count()).toBe(1);
        expect(await page.locator(".chat-selected-skills").innerText()).toContain("分镜设计");
        expect(await page.locator(".chat-model-select").innerText()).toContain("picked-model");
        expect(await page.getByRole("alert").count()).toBe(0);
        expect(state.statusCalls).toBe(2);
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
}, 25_000);

test("successful session polling does not dismiss a failed send or discard its draft", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page, { message: route => route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: 400, msg: "消息未提交，请重新发送" }) }) });
        await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
        const composer = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await composer.fill("保留这条未发送消息");
        await composer.press("Enter");
        await page.getByRole("alert").getByText("消息未提交，请重新发送", { exact: true }).waitFor();
        const poll = page.waitForResponse(response => new URL(response.url()).pathname === "/api/codex/session");
        await poll;
        expect(await page.getByRole("alert").innerText()).toContain("消息未提交，请重新发送");
        expect(await page.getByRole("button", { name: "重试连接", exact: true }).count()).toBe(0);
        expect(await composer.inputValue()).toBe("保留这条未发送消息");
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
}, 20_000);

test("a failed refresh after an accepted send recovers without resubmitting the message", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page, { session: (route, count) => route.fulfill(count === 2 ? unavailable : ok(session)) });
        await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
        const composer = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await composer.fill("只提交一次");
        await composer.press("Enter");
        await page.getByRole("button", { name: "重试连接", exact: true }).waitFor();
        await page.getByText("正在重新连接本机 Codex…", { exact: false }).waitFor();
        await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
        expect(await page.getByRole("alert").count()).toBe(0);
        expect(await composer.inputValue()).toBe("");
        expect(state.messageCalls).toBe(1);
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
}, 20_000);

test("a cancelled old scope read cannot overwrite the recovered current scope", async () => {
    const page = await browser.newPage();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        const state = await openPanel(page, { session: async route => {
            if (new URL(route.request().url()).searchParams.get("scope") === "workspace") {
                await gate;
                await route.fulfill(unavailable);
            } else await route.fulfill(ok({ ...session, messages: [{ role: "assistant", text: "当前画布对话" }] }));
        } });
        await page.getByRole("button", { name: "切换范围", exact: true }).click();
        await page.getByText("当前画布对话", { exact: true }).waitFor();
        release();
        // A cancelled request may not emit a response; a subsequent current-scope poll confirms stability.
        await page.waitForResponse(response => new URL(response.url()).searchParams.get("scope") === "canvas-b");
        expect(await page.getByRole("alert").count()).toBe(0);
        expect(await page.getByText("已连接本机 Codex", { exact: false }).count()).toBe(1);
        expect(state.errors).toEqual([]);
    } finally { release(); await page.close(); }
}, 20_000);
