import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import { readAppGlobalsSource } from "./helpers/app-styles";
let browser: Browser, server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/h3-schemes-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(builder) {
            builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
            builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = readAppGlobalsSource() + "\n" + (await Promise.all(build.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text()))).join("\n");
    server = Bun.serve({ port: 0, fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        return new Response('<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script></html>', { headers: { "Content-Type": "text/html; charset=utf-8" } });
    } });
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });
async function open(page: Page, query = "") {
    const errors: string[] = []; page.on("pageerror", e => errors.push(e.message)); page.setDefaultTimeout(8_000);
    await page.goto(server.url + query); await page.locator("main").waitFor(); return errors;
}
const picker = (page: Page) => page.locator('button.canvas-composer-model-picker');
async function settings(page: Page) { await picker(page).click(); await page.getByRole("button", { name: /^视频通道设置/ }).click(); await page.getByRole("radiogroup", { name: "生成通道" }).waitFor(); }
const selectedRoute = (page: Page) => page.getByRole("radiogroup", { name: "生成通道" }).locator("input:checked").inputValue();
const chooseRoute = (page: Page, route: string) => page.getByRole("radio", { name: ({ api: "API 云端", local: "本地引擎", client: "CLI" } as Record<string, string>)[route], exact: true }).check();

test('Tela shares the local engine selector and reopens with its own model without changing ComfyUI settings', async () => {
    const page = await browser.newPage({ viewport: { width: 600, height: 850 } });
    try {
        await open(page); await settings(page); await chooseRoute(page, 'local');
        await page.getByLabel('通道与模型').selectOption('tela::h3Tela');
        expect(await page.getByRole('switch', { name: '720p 二采精修' }).count()).toBe(0);
        await confirm(page).click(); await page.getByRole('dialog').waitFor({ state: 'hidden' });
        expect(await page.getByLabel('当前视频模型').textContent()).toBe('tela::h3Tela');
        await settings(page);
        expect(await selectedRoute(page)).toBe('local');
        expect(await page.getByLabel('通道与模型').inputValue()).toBe('tela::h3Tela');
        expect(await page.evaluate(() => (window as any).__routes.saves)).toEqual([{ canvasId: 'A', value: { model: 'tela::h3Tela' } }]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.close(); }
}, 20_000);
const confirm = (page: Page) => page.getByRole("dialog").getByRole("button", { name: /确.*定|OK/ });

test("switching a canvas to the client uses the preset workflow instead of the first definition", async () => {
    const page = await browser.newPage();
    try {
        await open(page, '?client-preset'); await settings(page); await chooseRoute(page, 'client');
        await page.getByLabel('CLI 工作流').waitFor();
        expect(await page.getByLabel('CLI 工作流').inputValue()).toBe('full-raw');
        await confirm(page).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        expect(await page.getByLabel('当前视频模型').textContent()).toBe('app-h3::full-raw');
        expect(await page.evaluate(() => (window as any).__routes.canvases.B.metadata.model)).toBe('comfy::h3');
    } finally { await page.close(); }
});

test("missing preset client workflow cannot silently save a different workflow", async () => {
    const page = await browser.newPage();
    try {
        await open(page, '?client-preset&missing-preset'); await settings(page); await chooseRoute(page, 'client');
        await page.getByRole('alert').filter({ hasText: '预设的全能无增强工作流暂不可用' }).waitFor();
        expect(await confirm(page).isEnabled()).toBe(false);
        expect(await page.evaluate(() => (window as any).__routes.saves)).toEqual([]);
        expect(await page.getByLabel('当前视频模型').textContent()).toBe('api::h3');
    } finally { await page.close(); }
});

test("provider menu includes the external client and opens its workflow without changing the canvas until saved", async () => {
    const page = await browser.newPage();
    try {
        await open(page); await picker(page).click();
        await page.getByRole("button", { name: /默认供应商/ }).click();
        expect(await page.getByRole("menuitemradio").allTextContents()).toEqual(["API连接", "ComfyUI连接", "CLI"]);
        await page.getByRole("menuitemradio", { name: "CLI", exact: true }).click();
        await page.getByLabel("CLI 工作流").waitFor();
        expect(await selectedRoute(page)).toBe("client");
        expect(await page.getByLabel("当前视频模型").textContent()).toBe("api::h3");
        expect(await page.evaluate(() => (window as any).__routes.saves)).toEqual([]);
        await page.getByRole("dialog").getByRole("button", { name: /取.*消|Cancel/ }).click();
        expect(await page.getByLabel("当前视频模型").textContent()).toBe("api::h3");
        await picker(page).click(); await page.getByRole("button", { name: /默认供应商/ }).click();
        await page.getByRole("menuitemradio", { name: "CLI", exact: true }).click();
        await page.getByLabel("CLI 工作流").waitFor(); await confirm(page).click();
        await page.getByRole("dialog").waitFor({ state: "hidden" }); await picker(page).click();
        expect(await page.getByRole("button", { name: /默认供应商/ }).textContent()).toContain("CLI");
        await page.getByRole("button", { name: /默认供应商/ }).click();
        expect(await page.getByRole("menuitemradio", { checked: true }).textContent()).toBe("CLI");
        await page.getByRole("menuitemradio", { name: "ComfyUI连接" }).click();
        await page.getByRole("option", { name: /本地H3/ }).click();
        expect(await page.getByLabel("当前视频模型").textContent()).toBe("comfy::h3");
    } finally { await page.close(); }
}, 30_000);

test("client provider remains available without any native channels", async () => {
    const page = await browser.newPage();
    try {
        await open(page, "?empty"); await picker(page).click(); await page.getByRole("button", { name: /默认供应商/ }).click();
        await page.getByRole("menuitemradio", { name: "CLI", exact: true }).click();
        await page.getByLabel("CLI 工作流").waitFor(); expect(await selectedRoute(page)).toBe("client");
        expect(await confirm(page).isEnabled()).toBe(true);
    } finally { await page.close(); }
}, 20_000);

for (const theme of ["light", "dark"]) test(`channel choices use distinct readable colors and retain keyboard selection (${theme})`, async () => {
    const page = await browser.newPage({ viewport: { width: theme === "light" ? 1200 : 360, height: 850 } });
    try {
        await open(page, "?theme=" + theme); await settings(page);
        const colors = await page.locator(".redraw-flow-channel-choice").evaluateAll(labels => labels.map(label => {
            const style = getComputedStyle(label), canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
            const rgb = (color: string) => { context.fillStyle = color; context.fillRect(0, 0, 1, 1); return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3); };
            const luminance = (color: number[]) => color.map(v => { const n = v / 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
            const fg = luminance(rgb(style.color)), bg = luminance(rgb(style.backgroundColor));
            return { color: style.color, contrast: (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05), clipped: label.scrollWidth > label.clientWidth };
        }));
        expect(new Set(colors.map(item => item.color)).size).toBe(3);
        for (const item of colors) { expect(item.contrast).toBeGreaterThanOrEqual(4.5); expect(item.clipped).toBe(false); }
        const typography = await page.locator('.redraw-flow-video-settings').evaluate(root => {
            const legend = getComputedStyle(root.querySelector('legend')!), label = getComputedStyle(root.querySelector(':scope > label')!);
            const note = root.querySelector('p')!, noteStyle = getComputedStyle(note);
            return { legendSize: legend.fontSize, labelSize: label.fontSize, legendBorder: legend.borderBottomWidth, legendLine: legend.lineHeight, labelLine: label.lineHeight,
                noteCount: root.querySelectorAll('p').length, noteLines: note.getBoundingClientRect().height / parseFloat(noteStyle.lineHeight) };
        });
        expect(typography).toEqual({ legendSize: '12px', labelSize: '12px', legendBorder: '0px', legendLine: '18px', labelLine: '18px', noteCount: 1, noteLines: 1 });
        await page.getByRole("radio", { name: "API 云端", exact: true }).focus(); await page.keyboard.press("ArrowRight");
        expect(await selectedRoute(page)).toBe("local");
        expect(await page.getByLabel("通道与模型").inputValue()).toBe("comfy::h3");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: "../.local/hirun-api-test-20261202/video-route-colors-" + theme + ".png" });
    } finally { await page.close(); }
}, 20_000);
test("model menu selection uses the workflow route owner and settings immediately agree", async () => {
    const page = await browser.newPage();
    try {
        await open(page); await picker(page).click();
        await page.getByRole("button", { name: /默认供应商/ }).click();
        await page.getByRole("menuitemradio", { name: "ComfyUI连接" }).click();
        await page.getByRole("option", { name: /本地H3/ }).click();
        expect(await page.getByLabel("当前视频模型").textContent()).toBe("comfy::h3");
        expect(await page.evaluate(() => (window as any).__routes.saves)).toEqual([{ canvasId: "A", value: { model: "comfy::h3" } }]);
        await settings(page);
        expect(await selectedRoute(page)).toBe("local");
        expect(await page.getByLabel("通道与模型").inputValue()).toBe("comfy::h3");
        expect(await page.getByRole("dialog").getByText('新分镜使用所选通道，已有任务从原通道取回。').isVisible()).toBe(true);
    } finally { await page.close(); }
}, 20_000);

test("ordinary video model selection remains a node edit", async () => {
    const page = await browser.newPage();
    try {
        await open(page, "?ordinary"); await picker(page).click();
        await page.getByRole("button", { name: /默认供应商/ }).click();
        await page.getByRole("menuitemradio", { name: "ComfyUI连接" }).click();
        await page.getByRole("option", { name: /本地H3/ }).click();
        expect(await page.getByLabel("当前视频模型").textContent()).toBe("comfy::h3");
        expect(await page.evaluate(() => (window as any).__routes.saves)).toEqual([]);
    } finally { await page.close(); }
}, 20_000);
for (const theme of ["light", "dark"]) test(`three routes remain per canvas and both model/menu settings reflect the template (${theme})`, async () => {
    const page = await browser.newPage({ viewport: { width: theme === "light" ? 1200 : 600, height: 850 } });
    try {
        const errors = await open(page, "?theme=" + theme); await settings(page);
        expect(await selectedRoute(page)).toBe("api");
        expect(await page.evaluate(() => (window as any).__routes.clientReads)).toBe(0);
        await chooseRoute(page, "local"); await confirm(page).click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await page.getByLabel("当前视频模型").textContent()).toBe("comfy::h3");
        await page.getByRole("button", { name: "画布B", exact: true }).click(); await settings(page);
        expect(await selectedRoute(page)).toBe("local");
        await chooseRoute(page, "api"); await confirm(page).click(); await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "画布C", exact: true }).click(); await settings(page);
        await page.getByLabel("CLI 工作流").waitFor(); expect(await selectedRoute(page)).toBe("client");
        expect(await page.getByRole("dialog").getByRole("radio").count()).toBe(3);
        expect(await page.getByRole("dialog").getByRole("combobox").count()).toBe(1);
        expect(await page.getByRole("dialog").getByText('新分镜使用所选通道，已有任务从原通道取回。').isVisible()).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: "../.local/hirun-api-test-20261202/video-routes-" + theme + ".png" });
        await confirm(page).click(); await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await page.evaluate(() => Object.fromEntries(Object.entries((window as any).__routes.canvases).map(([id,n]:any) => [id,n.metadata.model])))).toEqual({ A: "comfy::h3", B: "api::h3", C: "app-h3::official" });
        expect(await page.evaluate(() => (window as any).__routes.saves.map((s:any) => s.canvasId))).toEqual(["A", "B", "C"]);
        expect(await page.evaluate(() => (window as any).__routes.saves.map((s:any) => Object.keys(s.value)))).toEqual([["model", "secondPass"], ["model"], ["workflow"]]);
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 40_000);
test("save failure retains input, blocks duplicate save and cannot update a different canvas", async () => {
    const page = await browser.newPage();
    try {
        await open(page); await settings(page); await chooseRoute(page, "local");
        await page.evaluate(() => { (window as any).__routes.failSave = true; }); await confirm(page).click();
        await page.getByRole("alert").filter({ hasText: "配置保存失败" }).waitFor(); expect(await selectedRoute(page)).toBe("local");
        await page.evaluate(() => { (window as any).__routes.failSave = false; (window as any).__routes.saveDelay = 300; });
        await confirm(page).click(); expect(await confirm(page).isDisabled()).toBe(true);
        await page.getByRole("button", { name: "画布B", exact: true }).click();
        await page.waitForFunction(() => (window as any).__routes.saves.length === 1);
        expect(await page.getByLabel("当前视频模型").textContent()).toBe("comfy::h3");
        expect(await page.evaluate(() => (window as any).__routes.saves[0].canvasId)).toBe("A");
        expect(await page.getByRole("dialog").count()).toBe(0);
    } finally { await page.close(); }
}, 20_000);
test("client errors are visible and retryable while API settings never open the client", async () => {
    const page = await browser.newPage();
    try {
        await open(page); await settings(page); await page.evaluate(() => { (window as any).__routes.failClient = true; });
        await chooseRoute(page, "client"); await page.getByRole("alert").filter({ hasText: "客户端未连接" }).waitFor();
        expect(await confirm(page).isDisabled()).toBe(true);
        await page.evaluate(() => { (window as any).__routes.failClient = false; }); await page.getByRole("button", { name: "重新读取", exact: true }).click();
        await page.getByLabel("CLI 工作流").waitFor(); expect(await confirm(page).isEnabled()).toBe(true);
    } finally { await page.close(); }
}, 20_000);
test("image nodes keep their own model menu without the video route action", async () => {
    const page = await browser.newPage();
    try {
        await open(page, "?mode=image"); await picker(page).click(); expect(await page.getByRole("button", { name: /^视频通道设置/ }).count()).toBe(0);
        await page.getByRole("button", { name: /默认供应商/ }).click();
        expect(await page.getByRole("menuitemradio", { name: "CLI" }).count()).toBe(0);
    }
    finally { await page.close(); }
}, 20_000);

for (const theme of ['light', 'dark']) test(`local refinement defaults off, saves independently per canvas, and cancels without saving (${theme})`, async () => {
    const page = await browser.newPage({ viewport: { width: theme === 'dark' ? 360 : 1200, height: 850 } });
    try {
        const errors = await open(page, '?theme=' + theme); await settings(page);
        const refinement = page.getByRole('switch', { name: '720p 二采精修' });
        expect(await refinement.count()).toBe(0);
        await chooseRoute(page, 'local'); expect(await refinement.getAttribute('aria-checked')).toBe('false');
        await refinement.click(); expect(await refinement.getAttribute('aria-checked')).toBe('true');
        await chooseRoute(page, 'api'); expect(await refinement.count()).toBe(0);
        await chooseRoute(page, 'local'); expect(await refinement.getAttribute('aria-checked')).toBe('true');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.getByRole('dialog').screenshot({ path: '../.local/hirun-api-test-20261202/second-pass-setting-' + theme + '.png' });
        await confirm(page).click(); await page.getByRole('dialog').waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__routes.saves.at(-1))).toEqual({ canvasId: 'A', value: { model: 'comfy::h3', secondPass: true } });
        await settings(page); expect(await refinement.getAttribute('aria-checked')).toBe('true');
        await refinement.click();
        await page.getByRole('dialog').getByRole('button', { name: /取.*消|Cancel/ }).click();
        await settings(page); expect(await refinement.getAttribute('aria-checked')).toBe('true');
        await refinement.click(); await confirm(page).click(); await page.getByRole('dialog').waitFor({ state: 'hidden' });
        await settings(page); expect(await refinement.getAttribute('aria-checked')).toBe('false');
        await page.getByRole('dialog').getByRole('button', { name: /取.*消|Cancel/ }).click();
        await page.getByRole('button', { name: '画布B', exact: true }).click(); await settings(page);
        expect(await refinement.getAttribute('aria-checked')).toBe('false');
        expect(await page.evaluate(() => (window as any).__routes.canvases.B.metadata.providerOptions)).toBeUndefined();
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30_000);

test("the H3 cloud prompt polish switch belongs to H3 cloud models, keeps its choice across routes and saves with the model", async () => {
    const page = await browser.newPage();
    try {
        const errors = await open(page, '?polish'); await settings(page);
        const polish = page.getByRole('switch', { name: '官方提示词润色' });
        expect(await polish.getAttribute('aria-checked')).toBe('false');
        await polish.click(); expect(await polish.getAttribute('aria-checked')).toBe('true');
        await chooseRoute(page, 'local'); expect(await polish.count()).toBe(0);
        await chooseRoute(page, 'api'); expect(await polish.getAttribute('aria-checked')).toBe('true');
        await confirm(page).click(); await page.getByRole('dialog').waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__routes.saves.at(-1))).toEqual({ canvasId: 'A', value: { model: 'api::h3', polish: true } });
        await settings(page); expect(await polish.getAttribute('aria-checked')).toBe('true');
        await polish.click(); await confirm(page).click(); await page.getByRole('dialog').waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__routes.saves.at(-1))).toEqual({ canvasId: 'A', value: { model: 'api::h3', polish: false } });
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 20_000);

test("manual memory release is local only, blocks duplicate clicks and displays real errors without saving the route", async () => {
    const page = await browser.newPage();
    try {
        const errors = await open(page); await settings(page);
        expect(await page.getByRole('button', { name: '释放显存', exact: true }).count()).toBe(0);
        await chooseRoute(page, 'local');
        await page.evaluate(() => { (window as any).__routes.releaseDelay = 300; (window as any).__routes.releaseError = 'ComfyUI 仍有任务运行或排队'; });
        await page.getByRole('button', { name: '释放显存', exact: true }).click();
        expect(await page.getByRole('button', { name: '正在释放…' }).isDisabled()).toBe(true);
        expect(await confirm(page).isDisabled()).toBe(true);
        await page.getByRole('alert').filter({ hasText: '仍有任务' }).waitFor();
        expect(await page.getByText('已请求释放显存', { exact: true }).count()).toBe(0);
        await page.evaluate(() => { (window as any).__routes.releaseDelay = 0; (window as any).__routes.releaseError = ''; });
        await page.getByRole('button', { name: '释放显存', exact: true }).click();
        await page.getByText('已请求释放显存', { exact: true }).waitFor();
        expect(await page.evaluate(() => (window as any).__routes.releases)).toEqual(['comfy::h3', 'comfy::h3']);
        expect(await page.evaluate(() => (window as any).__routes.saves.length)).toBe(0);
        expect(await page.getByLabel('当前视频模型').textContent()).toBe('api::h3');
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 20_000);

test('cloud first selection defaults to Prism while saved models and other canvases retain their own choices', async () => {
    const page = await browser.newPage();
    try {
        const errors = await open(page, '?prism'); await settings(page);
        expect(await page.getByLabel('通道与模型').inputValue()).toBe('api::h3');
        await page.getByRole('dialog').getByRole('button', { name: /取.*消|Cancel/ }).click();
        await page.getByRole('button', { name: '画布B', exact: true }).click(); await settings(page);
        await chooseRoute(page, 'api');
        expect(await page.getByLabel('通道与模型').inputValue()).toBe('api::prism');
        const readsBeforeSave = await page.evaluate(() => (window as any).__routes.nativeReads);
        await confirm(page).click(); await page.getByRole('dialog').waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__routes.nativeReads)).toBe(readsBeforeSave);
        await page.getByRole('button', { name: '画布A', exact: true }).click(); await settings(page);
        expect(await page.getByLabel('通道与模型').inputValue()).toBe('api::h3');
        expect(await page.evaluate(() => (window as any).__routes.canvases.B.metadata.model)).toBe('api::prism');
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 20_000);
