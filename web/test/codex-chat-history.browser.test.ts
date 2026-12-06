import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import type { ChatHistoryItem, CodexSession } from "../src/services/api/codex-chat";

let browser: Browser;
let script: string;
let css: string;

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/codex-chat-skills-harness.tsx"], target: "browser",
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
afterAll(async () => { await browser?.close(); }, 30_000);

const ok = (data: unknown) => ({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
const failure = (msg: string) => ({ status: 503, contentType: "application/json", body: JSON.stringify({ code: 503, msg }) });
const current: CodexSession = { threadId: "current-thread", model: "picked-model", messages: [{ role: "user", text: "当前的任务" }], busy: false, approvals: [], skills: [], access: "full" };
const archived: CodexSession = {
    threadId: "original-thread", model: "original-model", reasoningEffort: "xhigh", skills: ["shots"], access: "read-only", busy: false, approvals: [],
    messages: [{ role: "user", text: "原来的创作要求", images: [{ id: "reference.png", name: "原参考图.png" }] }, { role: "assistant", text: "保留下来的上下文" }],
};
const entries: ChatHistoryItem[] = [
    { id: "current", title: "当前的任务", current: true, messageCount: 1, updatedAt: "2026-11-28T01:00:00Z" },
    { id: "old", title: "原来的创作要求", current: false, messageCount: 2, updatedAt: "2026-11-27T01:00:00Z" },
];

async function openPanel(page: Page, options: { busy?: boolean; count?: number; previewGate?: Promise<void>; restoreGate?: Promise<void> } = {}) {
    page.setDefaultTimeout(10_000);
    const state = {
        active: structuredClone({ ...current, busy: Boolean(options.busy) }),
        listError: false, restoreError: false,
        reads: [] as { provider: string; scope: string; page: number }[],
        restores: [] as { provider: string; scope: string; id: string }[],
        messages: [] as Record<string, unknown>[], errors: [] as string[],
    };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("https://chat-history.test/**", async route => {
        const url = new URL(route.request().url());
        if (url.pathname === "/harness.js") return route.fulfill({ contentType: "application/javascript", body: script });
        if (url.pathname === "/harness.css") return route.fulfill({ contentType: "text/css", body: css });
        const chat = url.pathname.match(/^\/api\/(codex|workbuddy)\/(.*)$/);
        if (chat) {
            const [, provider, path] = chat;
            const scope = url.searchParams.get("scope") ?? "";
            if (path === "status") return route.fulfill(ok({ ready: true, executable: "local", defaultModel: "picked-model", models: ["picked-model", "original-model"].map(model => ({ id: model, model, displayName: model, isDefault: model === "picked-model", supportedReasoningEfforts: [{ reasoningEffort: "xhigh", description: "极高" }] })) }));
            if (path === "session") return route.fulfill(ok(scope === "canvas-b" ? { ...current, messages: [{ role: "user", text: "另一个画布的消息" }] } : state.active));
            if (path === "history") {
                const pageNumber = Number(url.searchParams.get("page"));
                state.reads.push({ provider, scope, page: pageNumber });
                if (state.listError) return route.fulfill(failure("历史暂时不可读取"));
                const items = options.count ? Array.from({ length: options.count }, (_, index) => ({ ...entries[1], id: `old-${index}`, title: `历史任务 ${index + 1}` })) : scope === "canvas-b" ? [{ ...entries[1], title: "另一画布的历史" }] : entries;
                return route.fulfill(ok({ items: items.slice((pageNumber - 1) * 20, pageNumber * 20), total: items.length, page: pageNumber, pageSize: 20 }));
            }
            if (path.startsWith("history/") && path.endsWith("/restore")) {
                const body = route.request().postDataJSON();
                state.restores.push({ provider, scope: body.scope, id: path.split("/")[1] });
                if (options.restoreGate) await options.restoreGate;
                if (state.restoreError) return route.fulfill(failure("保存当前对话失败"));
                state.active = structuredClone(archived);
                return route.fulfill(ok(state.active));
            }
            if (path.startsWith("history/")) {
                if (options.previewGate) await options.previewGate;
                return route.fulfill(ok(path === "history/current" ? state.active : archived));
            }
            if (path === "message") {
                state.messages.push(route.request().postDataJSON());
                return route.fulfill(ok(state.active));
            }
            if (path === "image") return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=", "base64") });
            if (path === "schedules") return route.fulfill(ok([]));
            return route.fulfill(failure("unexpected chat operation"));
        }
        if (url.pathname === "/api/skills/manager") return route.fulfill(ok({ root: "central", skills: [{ slug: "shots", name: "分镜设计", description: "镜头语言", installed: true }], directories: [] }));
        return route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>' });
    });
    await page.goto("https://chat-history.test/");
    await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
    return state;
}

test("preview does not switch or send, and continuing restores settings while keeping the draft", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page);
        const composer = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await composer.fill("还没发送的补充要求");
        await page.getByRole("button", { name: "历史", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "原来的创作要求", exact: false }).click();
        await dialog.getByRole("log", { name: "历史对话内容" }).getByText("保留下来的上下文", { exact: true }).waitFor();
        await dialog.getByRole("img", { name: "原参考图.png", exact: true }).waitFor();
        expect(state.restores).toEqual([]); expect(state.messages).toEqual([]);
        expect(await page.getByRole("log").first().textContent()).toContain("当前的任务");
        await dialog.getByRole("button", { name: "继续此对话", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByRole("log").getByText("保留下来的上下文", { exact: true }).waitFor();
        expect(await composer.inputValue()).toBe("还没发送的补充要求");
        expect(await page.locator(".chat-model-select").textContent()).toContain("original-model");
        expect(await page.locator(".chat-access-select").textContent()).toContain("只读访问");
        const sent = page.waitForResponse(response => new URL(response.url()).pathname === "/api/codex/message");
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await sent;
        expect(state.messages).toEqual([{ scope: "workspace", text: "还没发送的补充要求", model: "original-model", reasoningEffort: "xhigh", skills: ["shots"], access: "read-only" }]);
        expect(state.restores).toEqual([{ provider: "codex", scope: "workspace", id: "old" }]);
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

test("history can be read during a reply but switching is blocked", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page, { busy: true });
        await page.getByRole("button", { name: "历史", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "原来的创作要求", exact: false }).click();
        await dialog.getByText("保留下来的上下文", { exact: true }).waitFor();
        expect(await dialog.getByRole("button", { name: "继续此对话", exact: true }).isDisabled()).toBe(true);
        await dialog.getByText("请先停止当前回复，再切换对话。", { exact: true }).waitFor();
        expect(state.restores).toEqual([]);
    } finally { await page.close(); }
});

test("failed restore stays open and keeps both current and preview messages", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page); state.restoreError = true;
        await page.getByRole("button", { name: "历史", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "原来的创作要求", exact: false }).click();
        await dialog.getByText("保留下来的上下文", { exact: true }).waitFor();
        await dialog.getByRole("button", { name: "继续此对话", exact: true }).click();
        await dialog.getByRole("alert").getByText("保存当前对话失败", { exact: true }).waitFor();
        expect(await page.getByRole("log").first().textContent()).toContain("当前的任务");
        state.restoreError = false;
        await dialog.getByRole("button", { name: "继续此对话", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        expect(state.restores.length).toBe(2);
    } finally { await page.close(); }
});

test("read failures show an error and refresh recovers the list", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page); state.listError = true;
        await page.getByRole("button", { name: "历史", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("alert").getByText("历史暂时不可读取", { exact: true }).waitFor();
        expect(await dialog.getByText("这里还没有历史对话。", { exact: true }).count()).toBe(0);
        state.listError = false;
        await dialog.getByRole("button", { name: /^刷\s*新$/ }).click();
        await dialog.getByRole("button", { name: "原来的创作要求", exact: false }).waitFor();
        expect(await dialog.getByRole("alert").count()).toBe(0);
    } finally { await page.close(); }
});

test("pagination requests the next backend page", async () => {
    const page = await browser.newPage();
    try {
        const state = await openPanel(page, { count: 23 });
        await page.getByRole("button", { name: "历史", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "历史任务 1", exact: false }).first().waitFor();
        await dialog.getByRole("button", { name: "下一页", exact: true }).click();
        await dialog.getByRole("button", { name: "历史任务 23", exact: false }).waitFor();
        expect(state.reads.map(read => read.page)).toEqual([1, 2]);
        expect(await dialog.getByRole("listitem").count()).toBe(3);
    } finally { await page.close(); }
});

test("scope and provider switches discard a pending preview and use their own history", async () => {
    const page = await browser.newPage();
    let release!: () => void;
    const previewGate = new Promise<void>(resolve => { release = resolve; });
    try {
        const state = await openPanel(page, { previewGate });
        await page.getByRole("button", { name: "历史", exact: true }).click();
        await page.getByRole("dialog").getByRole("button", { name: "原来的创作要求", exact: false }).click();
        await page.getByRole("button", { name: "切换范围", exact: true }).evaluate(element => element.click());
        release();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.getByText("另一个画布的消息", { exact: true }).waitFor();
        await page.getByRole("button", { name: "历史", exact: true }).click();
        await page.getByRole("dialog").getByRole("button", { name: "另一画布的历史", exact: false }).waitFor();
        expect(state.reads.at(-1)).toEqual({ provider: "codex", scope: "canvas-b", page: 1 });
        await page.getByRole("dialog").getByRole("button", { name: /^关\s*闭$/ }).click();
        await page.getByRole("button", { name: "切换提供方", exact: true }).click();
        await page.getByText("已连接本机 WorkBuddy", { exact: false }).waitFor();
        await page.getByRole("button", { name: "历史", exact: true }).click();
        await page.getByRole("dialog", { name: "WorkBuddy 历史对话", exact: true }).getByRole("button", { name: "另一画布的历史", exact: false }).waitFor();
        expect(state.reads.at(-1)).toEqual({ provider: "workbuddy", scope: "canvas-b", page: 1 });
        expect(state.errors).toEqual([]);
    } finally { release(); await page.close(); }
});

test("a late restore response cannot overwrite a newly selected canvas", async () => {
    const page = await browser.newPage();
    let release!: () => void;
    const restoreGate = new Promise<void>(resolve => { release = resolve; });
    try {
        const state = await openPanel(page, { restoreGate });
        await page.getByRole("button", { name: "历史", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: "原来的创作要求", exact: false }).click();
        await dialog.getByText("保留下来的上下文", { exact: true }).waitFor();
        await dialog.getByRole("button", { name: "继续此对话", exact: true }).click();
        await page.getByRole("button", { name: "切换范围", exact: true }).evaluate(element => element.click());
        await page.getByText("另一个画布的消息", { exact: true }).waitFor();
        release();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await page.getByRole("log").textContent()).toContain("另一个画布的消息");
        expect(await page.getByText("保留下来的上下文", { exact: true }).count()).toBe(0);
        expect(state.restores).toEqual([{ provider: "codex", scope: "workspace", id: "old" }]);
    } finally { release(); await page.close(); }
});

test("history stays within a narrow window in both themes and closes with Escape", async () => {
    const page = await browser.newPage({ viewport: { width: 420, height: 740 } });
    try {
        await openPanel(page, { count: 23 });
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            await page.getByRole("button", { name: "历史", exact: true }).click();
            const dialog = page.getByRole("dialog");
            await dialog.getByRole("list", { name: "历史对话列表", exact: true }).waitFor();
            const bounds = await dialog.boundingBox();
            expect(bounds).not.toBeNull();
            expect(bounds!.x).toBeGreaterThanOrEqual(0);
            expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(420);
            expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(740);
            const scroll = await dialog.locator(".chat-history-scroll").evaluate(element => ({ height: element.clientHeight, total: element.scrollHeight }));
            expect(scroll.height).toBeGreaterThan(0);
            expect(scroll.total).toBeGreaterThan(scroll.height);
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/chat-history-narrow-${dark ? "dark" : "light"}.png` });
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
        }
    } finally { await page.close(); }
});
