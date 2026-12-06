import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";
import { readAppGlobalsSource } from "./helpers/app-styles";

let browser: Browser, server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/canvas-toolbar-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" }, plugins: [{ name: "alias", setup(builder) {
            builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-assets" }));
            builder.onLoad({ filter: /.*/, namespace: "test-assets" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = readAppGlobalsSource() + await Promise.all(build.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text())).then(parts => parts.join("\n"));
    server = Bun.serve({ port: 0, fetch(request) {
        if (new URL(request.url).pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        return new Response(`<!doctype html><meta charset="utf-8"><style>${css}
            body{margin:0}.canvas-main-toolbar{position:fixed;bottom:20px;left:20px;right:20px;display:flex;justify-content:center}
            .aceternity-floating-dock{display:flex;align-items:flex-end;gap:2px;padding:6px}
            .aceternity-dock-command{display:grid;place-items:center;width:100%;height:100%}.relative{position:relative}.block{display:block}
            .aceternity-dock-tooltip{position:absolute;pointer-events:none;white-space:nowrap}
            </style><div id="root"></div><script type="module" src="/harness.js"></script>`, { headers: { "Content-Type": "text/html;charset=utf-8" } });
    } });
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

test("快捷键按钮中心悬停、点击与关闭后尺寸固定，提示不反复挂载", async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } }), errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(server.url.href);
        const button = page.getByRole("button", { name: "画布快捷键", exact: true });
        const bounds = (await button.boundingBox())!;
        await page.evaluate(() => {
            const button = document.querySelector('[aria-label="画布快捷键"]')!;
            const state = { enters: 0, leaves: 0, tooltipChanges: 0 };
            (window as any).__hover = state;
            button.addEventListener('mouseenter', () => state.enters++);
            button.addEventListener('mouseleave', () => state.leaves++);
            new MutationObserver(records => { state.tooltipChanges += records.filter(record => [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element && node.matches('.aceternity-dock-tooltip'))).length; })
                .observe(button, { childList: true, subtree: true });
        });
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        // PointerEvent preserves fractional coordinates at the exact slot center.
        await button.evaluate(element => {
            const box = element.parentElement!.getBoundingClientRect();
            element.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }));
        });
        await page.waitForTimeout(700);
        expect(await button.boundingBox()).toEqual(bounds);
        await button.click();
        const panel = page.getByRole("dialog", { name: "画布快捷键", exact: true });
        await panel.waitFor();
        await page.waitForTimeout(700);
        expect(await button.boundingBox()).toEqual(bounds);
        expect(await button.getAttribute("aria-expanded")).toBe("true");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden" });
        await page.waitForTimeout(700);
        expect(await button.boundingBox()).toEqual(bounds);
        expect(await page.evaluate(() => (window as any).__hover)).toEqual({ enters: 1, leaves: 0, tooltipChanges: 3 });
        expect(errors).toEqual([]);
    } finally { await page.close(); }
});
