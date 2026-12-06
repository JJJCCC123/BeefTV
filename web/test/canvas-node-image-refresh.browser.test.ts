import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";

let browser: Browser, server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/canvas-node-image-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            builder.onLoad({ filter: /\.css$/ }, () => ({ contents: "export default ''", loader: "js" }));
        } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.js") return new Response(script, { headers: { "Content-Type": "application/javascript" } });
        if (path.includes("/asset/")) return new Response(png, { headers: { "Content-Type": "image/png" } });
        return new Response('<div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

test("resource-backed image survives repeated content hydration and status refresh without remounting", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href);
        await page.locator('img[alt="人物资产"]').waitFor();
        const result = await page.evaluate(async () => {
            const original = document.querySelector('img[alt="人物资产"]')!;
            let removed = 0;
            const observer = new MutationObserver(records => { for (const record of records) for (const item of record.removedNodes) if (item === original || item.contains(original)) removed++; });
            observer.observe(document.getElementById("root")!, { childList: true, subtree: true });
            for (let i = 0; i < 20; i++) {
                (window as any).__images.refresh(i % 2 ? "/api/resources/first/file" : "");
                await new Promise(requestAnimationFrame);
            }
            observer.disconnect();
            return { removed, same: document.querySelector('img[alt="人物资产"]') === original, src: original.getAttribute("src") };
        });
        expect(result.removed).toBe(0);
        expect(result.same).toBe(true);
        expect(result.src).toContain("/resources/first/asset/");
        await page.evaluate(() => (window as any).__images.replace());
        await page.waitForFunction(() => document.querySelector('img[alt="人物资产"]')?.getAttribute("src")?.includes("/resources/second/asset/"));
    } finally { await page.close(); }
}, 15_000);
