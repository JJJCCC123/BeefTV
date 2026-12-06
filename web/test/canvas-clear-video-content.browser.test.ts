import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-clear-video-content-harness.tsx"],
        target: "browser",
        plugins: [{ name: "canvas-clear-fixture", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            builder.onLoad({ filter: /local-workspace-sync\.ts$/ }, () => ({ contents: `export async function syncLocalCanvasSnapshot(id, patch) { localStorage.setItem("cleared-canvas", JSON.stringify(patch)); return patch; }`, loader: "js" }));
            builder.onLoad({ filter: /\.(css|svg|png|jpe?g|gif|webp|woff2?)$/ }, () => ({ contents: "export default ''", loader: "js" }));
        } }],
        define: {
            "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"false"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '""', "process.env.NODE_ENV": '"production"',
        },
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs[0].text();
    server = Bun.serve({ port: 0, fetch(request) {
        if (new URL(request.url).pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        return new Response('<div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60_000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

for (const mode of ["light", "dark"]) {
    test(`视频设置可以清除内容，重新打开后保持空节点（${mode}）`, async () => {
        const context = await browser.newContext({ viewport: { width: mode === "dark" ? 660 : 1200, height: 800 } });
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        try {
            await page.goto(`http://127.0.0.1:${server.port}/?theme=${mode}`);
            await page.getByRole("button", { name: "视频设置", exact: true }).click();
            await page.getByRole("menuitem", { name: "清除视频内容", exact: true }).click();
            await page.getByText("视频内容已清除", { exact: true }).waitFor();
            expect(await page.evaluate(() => (window as any).__cancelled)).toBe(true);
            expect(await page.evaluate(() => (window as any).__clearVideo.acceptsOld())).toBe(false);
            await page.reload();
            await page.getByText("视频内容已清除", { exact: true }).waitFor();
            expect(await page.evaluate(() => (window as any).__clearVideo.nodes[0].metadata)).toMatchObject({ prompt: "保留人物的提示词", model: "video-model", generationDetached: true, nodeRole: "generator" });
            expect(await page.evaluate(() => JSON.parse(localStorage.getItem("cleared-canvas")!).connections)).toHaveLength(1);
            expect(await page.getByRole("menuitem", { name: "清除视频内容", exact: true }).count()).toBe(0);
            expect(errors).toEqual([]);
        } catch (error) {
            throw new Error(`${String(error)}\nPage errors: ${errors.join("\n")}\nPage: ${await page.locator("body").innerText()}`);
        } finally { await context.close(); }
    }, 30_000);
}
