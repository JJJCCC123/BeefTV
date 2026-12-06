import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const artifacts = process.env.FILM_WORKBENCH_ARTIFACTS;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/film-workbench-harness.tsx"], target: "browser", define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(builder) { builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) })); } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = readFileSync(import.meta.dir + "/../../plugin-packages/beeftv-plugin-film-workbench/workbench.css", "utf8");
    server = Bun.serve({ port: 0, fetch(request) {
        if (new URL(request.url).pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        const dark = new URL(request.url).searchParams.get("theme") === "dark";
        return new Response(`<!doctype html><meta charset="utf-8"><style>:root{--user-ink:${dark ? "#f3f3f5" : "#1d1d21"};--user-ink-muted:${dark ? "#b4b4bc" : "#686872"};--user-border:${dark ? "#45454e" : "#d3d3da"};--user-surface:${dark ? "#161616" : "#fff"};--user-surface-hover:${dark ? "#2d2d36" : "#eeeef3"};--user-action-bg:#25252c;--user-action-foreground:#fff;--radius-sm:6px}body{font-family:system-ui,sans-serif;margin:0;background:var(--user-surface);color:var(--user-ink)}${css}</style><div id="root"></div><script type="module" src="/harness.js"></script>`, { headers: { "Content-Type": "text/html;charset=utf-8" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
    if (artifacts) mkdirSync(artifacts, { recursive: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

test("导出台等待全部片段，单次合成，切换画布后恢复同一任务", async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url.href);
        await page.getByRole("button", { name: "打开导出台" }).click();
        expect(await page.getByRole("button", { name: "合并成片", exact: true }).isDisabled()).toBe(true);
        expect(await page.locator(".film-input-row").count()).toBe(3);
        expect(await page.locator(".film-input-row strong").allTextContents()).toEqual(["01", "04-A", "04-B"]);
        await page.getByRole("button", { name: "关闭导出台", exact: true }).click();
        await page.getByRole("button", { name: "模拟视频返回" }).click();
        await page.getByRole("button", { name: "打开导出台" }).click();
        const compose = page.getByRole("button", { name: "合并成片", exact: true });
        await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).some(button => button.textContent === "合并成片" && !button.disabled));
        if (artifacts) await page.screenshot({ path: artifacts + "/light.png", fullPage: true });
        await compose.click();
        await page.waitForFunction(() => (window as any).__film.submitCount === 1);
        await page.getByRole("button", { name: "关闭导出台", exact: true }).click();
        await page.getByRole("button", { name: "切换画布" }).click();
        await page.getByRole("button", { name: "模拟合成完成" }).click();
        await page.getByRole("button", { name: "切换画布" }).click();
        await page.waitForFunction(() => (window as any).__film.data.output?.storageKey === "resource:final");
        expect(await page.evaluate(() => (window as any).__film.regular.metadata)).toEqual({ prompt: "保留原提示词", model: "chosen-model", content: "", seconds: "5" });
        expect(await page.evaluate(() => (window as any).__film.submitCount)).toBe(1);
        await page.reload();
        await page.waitForFunction(() => (window as any).__film.data.output?.taskId === "render-1");
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 60_000);

test("字幕编辑与空白处不会删除画布节点，关闭后恢复快捷键，深色窄窗可操作", async () => {
    const page = await browser.newPage({ viewport: { width: 700, height: 850 } });
    try {
        await page.goto(server.url.href + "?theme=dark");
        await page.getByRole("button", { name: "模拟视频返回" }).click();
        await page.getByRole("button", { name: "打开导出台" }).click();
        await page.getByRole("button", { name: "字幕", exact: true }).click();
        const input = page.getByRole("textbox", { name: "SRT 字幕" });
        await input.fill("1\n00:00:00,100 --> 00:00:00,600\n保留字幕");
        await input.press("Backspace");
        expect(await page.locator("output").textContent()).toBe("0");
        await page.getByRole("button", { name: "导入 SRT", exact: true }).focus();
        await page.keyboard.press("Delete");
        await page.locator(".film-preview-caption").click();
        await page.keyboard.press("Backspace");
        expect(await page.locator("output").textContent()).toBe("0");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (artifacts) await page.screenshot({ path: artifacts + "/dark-narrow.png", fullPage: true });
        await page.getByRole("button", { name: "关闭导出台", exact: true }).click();
        await page.locator("[data-canvas-root]").click();
        await page.keyboard.press("Delete");
        await page.waitForFunction(() => document.querySelector("output")?.textContent === "1");
    } finally { await page.close(); }
}, 60_000);
