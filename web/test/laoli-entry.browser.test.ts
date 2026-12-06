import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { applyLaoliTemplate } from "../../plugin-packages/beeftv-plugin-laoli-flow/template.mjs";
import { laoliModeForCanvas } from "../../plugin-packages/beeftv-plugin-laoli-flow/modes.mjs";
import { topics } from "../../plugin-packages/beeftv-plugin-laoli-flow/test/fixture.mjs";
import { automaticFields, configureBenchmark } from "../../plugin-packages/beeftv-plugin-laoli-flow/benchmark-config.mjs";
import type { CanvasProject } from "../src/stores/canvas/use-canvas-store";

let browser: Browser, server: ReturnType<typeof Bun.serve>;
const trigger = (page: Page) => page.getByRole("button", { name: "老李模式入口", exact: true });
const panel = (page: Page) => page.locator('.laoli-entry-panel:visible, .laoli-workflow:visible');
const modePanel = (page: Page, label: string) => page.getByRole("region", { name: label, exact: true });
const labelsOfModes = ["原创", "改编", "对标爆款", "热点速成"];
const canvases = new Map<string, CanvasProject>();
const commands: { id: string; action: string; stage?: string }[] = [];
async function open(page: Page) {
    await page.waitForFunction(() => document.querySelector<HTMLButtonElement>('[aria-label="老李模式入口"]')?.disabled === false, undefined, { timeout: 4000 });
    if (await trigger(page).getAttribute("aria-expanded") !== "true") {
        await page.locator('[data-canvas-root]').hover();
        await trigger(page).hover();
    }
    await panel(page).waitFor();
}
async function chooseMode(page: Page, label: string) {
    const picker = modePanel(page, '老李模式');
    if (!await picker.isVisible()) await trigger(page).click();
    await picker.getByRole('button', { name: label, exact: true }).click();
    await modePanel(page, label).waitFor();
}
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/laoli-entry-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" }, plugins: [{ name: "alias", setup(builder) {
            builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-assets" }));
            builder.onLoad({ filter: /.*/, namespace: "test-assets" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = ["laoli", "redraw"].map(name => readFileSync(`${import.meta.dir}/../../plugin-packages/beeftv-plugin-${name}-flow/style.css`, "utf8")).join("\n");
    server = Bun.serve({ port: 0, async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        const id = path.endsWith('/stop') ? path.split('/').at(-2)! : path.split("/").at(-1)!;
        if (path.startsWith("/api/canvas-projects/")) {
            if (request.method === "PUT") {
                const { project } = await request.json() as { project: CanvasProject };
                if (canvases.has(id)) return Response.json({ code: 409, msg: "版本冲突" }, { status: 409 });
                canvases.set(id, { ...project, revision: 1 });
            }
            const project = canvases.get(id);
            return project ? Response.json({ code: 0, data: { project } })
                : Response.json({ code: 404, msg: "画布不存在" }, { status: 404 });
        }
        if (request.method === "POST" && path.startsWith("/api/plugins/redraw-flow/")) {
            const requestBody = await request.json() as { action: string; stage?: string; kind?: string; value?: { path: string; completedAction: string; content: string } & Record<string, unknown> };
            const action = path.endsWith('/stop') ? 'stop' : requestBody.action;
            commands.push({ id, action, stage: requestBody.stage });
            const doc = canvases.get(id);
            if (!doc) return Response.json({ code: 404, msg: "画布不存在" }, { status: 404 });
            if (action === "load") {
                Object.assign(doc, applyLaoliTemplate(doc, laoliModeForCanvas(id)!.key));
                doc.revision = (doc.revision || 0) + 1;
            }
            const controller = doc.nodes.find(node => node.metadata?.redrawWorkflow);
            if (action === 'configure' && requestBody.kind === 'source') {
                const source = doc.nodes.find(node => node.metadata?.laoliStage === 'source')!;
                source.metadata!.content = requestBody.value!.content;
                doc.revision = (doc.revision || 0) + 1;
            }
            if (action === 'configure' && ['setup', 'approve'].includes(requestBody.kind!) && controller) {
                const previous = controller.metadata!.pluginData!.redrawMode;
                controller.metadata!.pluginData!.redrawMode = requestBody.kind === 'setup' && laoliModeForCanvas(id)!.key === 'benchmark'
                    ? configureBenchmark(previous, requestBody.value)
                    : { ...previous, ...(requestBody.kind === 'setup' ? requestBody.value : {
                    topicChoice: requestBody.value!.choice, topicRoute: requestBody.value!.route,
                }) };
                if (requestBody.kind === 'approve') controller.metadata!.pluginData!.redrawRun = { status: 'stopped', steps: {} };
                Object.assign(doc, applyLaoliTemplate(doc, laoliModeForCanvas(id)!.key));
                doc.revision = (doc.revision || 0) + 1;
            }
            if (action === 'configure' && requestBody.kind === 'directory' && controller) {
                doc.sourceDirectory = requestBody.value!.path;
                controller.metadata!.pluginData!.redrawMode = { ...controller.metadata!.pluginData!.redrawMode, completedAction: requestBody.value!.completedAction };
                doc.revision = (doc.revision || 0) + 1;
                return Response.json({ code: 0, data: { running: false, result: { directory: doc.sourceDirectory, count: 2 } } });
            }
            if (action === 'run' && controller) {
                controller.metadata!.pluginData!.redrawRun = { status: 'running', steps: { [requestBody.stage || 'registration']: { status: 'running' } } };
                doc.revision = (doc.revision || 0) + 1;
            }
            if (action === 'stop' && controller) {
                controller.metadata!.pluginData!.redrawRun = { status: 'stopped', steps: {} };
                doc.revision = (doc.revision || 0) + 1;
            }
            return Response.json({ code: 0, data: { running: action === 'run' } });
        }
        if (request.method === 'GET' && path.startsWith('/api/plugins/redraw-flow/')) {
            const controller = canvases.get(id)?.nodes.find(node => node.metadata?.redrawWorkflow);
            return Response.json({ code: 0, data: { running: controller?.metadata?.pluginData?.redrawRun?.status === 'running' } });
        }
        if (path.startsWith("/api/")) return Response.json({ code: 0, data: { running: false, canvasIds: [] } });
        return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
        :root{--user-ink:#1d1d21;--user-ink-muted:#595962;--user-ink-soft:#73737d;--user-border:#d3d3da;--user-surface:#fff;--user-action-bg:#171717;--user-action-foreground:#fff;--status-error:#b91c1c;--status-success:#15803d;--status-warning:#a16207;--r-lg:12px;--r-md:6px;--z-canvas-overlay-active:150}
        ${new URL(request.url).searchParams.get('theme') === 'dark' ? ':root{--user-ink:#f4f4f5;--user-ink-muted:#b3b3bd;--user-ink-soft:#9292a0;--user-border:#45454e;--user-surface:#202025;--user-action-bg:#e5e5e8;--user-action-foreground:#18181b;--status-error:#ff8080;--status-success:#4ade80;--status-warning:#fbbf24}body{background:#151519}' : ''}
        body{margin:0;font:14px/22px system-ui,sans-serif}.harness-header{display:flex;gap:12px;padding:24px}.harness-canvas{height:220px;margin:24px;border:1px solid #ccc}.harness-toolbar{display:flex;position:fixed;bottom:24px;left:50%;transform:translateX(-50%)}${css}
        </style><div id="root"></div><script type="module" src="/harness.js"></script>`, { headers: { "Content-Type": "text/html;charset=utf-8" } });
    } });
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

for (const theme of ['light', 'dark']) test(`素材弹窗暂停流程浮层，关闭恢复且保护画布删除（${theme}）`, async () => {
    const page = await browser.newPage({ viewport: { width: 912, height: 559 } });
    try {
        await page.goto(server.url.href + '?theme=' + theme); await open(page); await chooseMode(page, '对标爆款');
        const flow = modePanel(page, '对标爆款');
        await flow.getByRole('button', { name: '加载模式', exact: true }).click();
        await flow.getByRole('button', { name: '重新加载', exact: true }).waitFor();
        for (const [name, kind] of [['人物参考', 'image'], ['音色参考', 'audio']]) {
            await flow.getByRole('button', { name: new RegExp(name!) }).click();
            const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '添加素材', exact: true }) });
            await dialog.waitFor();
            await flow.waitFor({ state: 'hidden', timeout: 2000 });
            expect(await dialog.locator('input[type="file"]').getAttribute('accept')).toBe(kind + '/*');
            const url = dialog.getByLabel('在线素材地址', { exact: true });
            await url.fill('https://example.com/reference.' + (kind === 'image' ? 'png' : 'wav'));
            expect(await dialog.getByRole('button', { name: '添加链接', exact: true }).isEnabled()).toBe(true);
            await page.keyboard.press('Backspace'); await page.keyboard.press('Delete');
            await dialog.getByRole('heading', { name: '添加素材' }).click();
            await page.keyboard.press('Backspace'); await page.keyboard.press('Delete');
            expect(await page.getByLabel('画布删除次数').textContent()).toBe('0');
            await dialog.getByRole('button', { name: /取\s*消/, exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
            await flow.waitFor();
        }
        await page.keyboard.press('Escape'); await flow.waitFor({ state: 'hidden' });
        await page.locator('[data-canvas-root]').click(); await page.keyboard.press('Delete');
        await page.waitForFunction(() => document.querySelector('output')?.textContent === '1');
    } finally { await page.close(); canvases.clear(); commands.splice(0); }
});

for (const theme of ['light', 'dark']) test(`对标开工配置默认自动跟随，可固定单项且重开保留（${theme}）`, async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
    try {
        await page.goto(server.url.href + '?theme=' + theme); await open(page); await chooseMode(page, '对标爆款');
        const flow = modePanel(page, '对标爆款');
        await flow.getByRole('button', { name: '加载模式', exact: true }).click();
        await flow.getByRole('button', { name: '重新加载', exact: true }).waitFor();
        await flow.getByRole('button', { name: '开工配置', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '开工配置', exact: true });
        await dialog.waitFor();
        expect(await dialog.getByLabel('画风设置', { exact: true }).inputValue()).toBe('auto');
        for (const label of ['画幅', '段缝衔接', '人物图板式', '场景站位方案']) expect(await dialog.getByLabel(label, { exact: true }).inputValue()).toBe('auto');
        expect(await dialog.getByRole('status').count()).toBe(5);
        await dialog.getByLabel('确认方式', { exact: true }).selectOption('full');
        await dialog.getByRole('button', { name: /保\s*存/ }).click();
        await dialog.waitFor({ state: 'hidden' });
        const id = (await page.locator('[data-canvas-root]').getAttribute('data-canvas-root'))!;
        const settings = () => canvases.get(id)!.nodes.find(node => node.metadata?.redrawWorkflow)!.metadata!.pluginData!.redrawMode;
        expect(settings().autoFields).toEqual(automaticFields);
        expect(settings().style).toBeUndefined();
        await flow.getByRole('button', { name: '开工配置', exact: true }).click();
        await dialog.waitFor();
        await dialog.getByLabel('画风设置', { exact: true }).selectOption('manual');
        await dialog.getByRole('textbox', { name: '画风', exact: true }).fill('手工固定水墨');
        await dialog.getByLabel('画幅', { exact: true }).selectOption('9:16');
        const directory = import.meta.dir + '/../../.local/laoli-auto-adapt-20261203';
        mkdirSync(directory, { recursive: true });
        await dialog.screenshot({ path: directory + '/setup-' + theme + '.png' });
        expect(await dialog.evaluate(element => element.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true);
        await dialog.getByRole('button', { name: /保\s*存/ }).click(); await dialog.waitFor({ state: 'hidden' });
        expect(settings().style).toBe('手工固定水墨'); expect(settings().ratio).toBe('9:16');
        expect(settings().autoFields).toEqual(['transition', 'characterBoard', 'sceneLayout']);
        await flow.getByRole('button', { name: '开工配置', exact: true }).click(); await dialog.waitFor();
        expect(await dialog.getByRole('textbox', { name: '画风', exact: true }).inputValue()).toBe('手工固定水墨');
        expect(await dialog.getByLabel('画幅', { exact: true }).inputValue()).toBe('9:16');
        expect(await dialog.getByLabel('场景站位方案', { exact: true }).inputValue()).toBe('auto');
    } finally { await page.close(); canvases.clear(); commands.length = 0; }
});

test("外部入口切换四个独立流程，面板不重复显示模式切换；加载前不建画布不执行", async () => {
    const page = await browser.newPage(), writes: string[] = [];
    page.on("request", request => { if (!["GET", "HEAD"].includes(request.method())) writes.push(request.url()); });
    try {
        await page.goto(server.url.href + '?entry=reserved');
        await trigger(page).waitFor();
        expect(await trigger(page).getAttribute('aria-disabled')).toBe('true');
        await trigger(page).hover(); await trigger(page).focus(); await page.keyboard.press('Enter');
        const bounds = (await trigger(page).boundingBox())!;
        await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        expect(await panel(page).count()).toBe(0);
        expect(writes).toEqual([]);
        await page.goto(server.url.href); await open(page);
        expect(await panel(page).getByRole("button").allTextContents()).toEqual(labelsOfModes);
        const directory = import.meta.dir + '/../../.local/laoli-benchmark-flow-20261203';
        mkdirSync(directory, { recursive: true });
        await panel(page).screenshot({ path: directory + '/external-entry.png' });
        for (const label of labelsOfModes) {
            await chooseMode(page, label);
            const flow = modePanel(page, label);
            await flow.getByRole("button", { name: "加载模式", exact: true }).waitFor();
            expect(await flow.getByRole("button", { name: "一键开始" }).isDisabled()).toBe(true);
            for (const step of ["来源登记", "IP与角色", "正式剧本", "资产出图", "导演分镜", "分镜视频", "剪辑导出"]) {
                expect(await flow.getByRole("button", { name: step, exact: true }).isVisible()).toBe(true);
            }
            expect(await flow.getByLabel("资产线路").getByRole("button").allTextContents()).toEqual(["资产提示词", "资产出图"]);
            expect(await flow.getByLabel("分镜线路").getByRole("button").allTextContents()).toEqual(["导演决策", "导演分镜", "投喂组装", "出稿质检"]);
            await flow.getByRole("button", { name: "正式剧本", exact: true }).click();
            expect(await flow.getByRole("button", { name: "正式剧本", exact: true }).getAttribute("aria-pressed")).toBe("true");
            expect(await flow.getByRole("button", { name: "执行本步", exact: true }).isDisabled()).toBe(true);
            expect(await flow.getByRole("button", { name: "定位节点", exact: true }).isDisabled()).toBe(true);
            if (label === "对标爆款") {
                expect(await flow.getByRole("button", { name: "导入目录", exact: true }).isDisabled()).toBe(true);
                for (const step of ['当前视频', '切分识别']) expect(await flow.getByRole('button', { name: step, exact: true }).isVisible()).toBe(true);
            }
            expect(await flow.getByRole("group", { name: "创作方向" }).count()).toBe(0);
            expect(await flow.locator('header strong').textContent()).toBe(label);
            for (const modeLabel of labelsOfModes) expect(await flow.getByRole('button', { name: modeLabel, exact: true }).count()).toBe(0);
            expect(await flow.getByRole("button", { name: "切换模式" }).count()).toBe(0);
            expect(await flow.getByRole("button", { name: "对标情报", exact: true }).count()).toBe(label === "对标爆款" ? 1 : 0);
            expect(await flow.getByRole("button", { name: "选题候选", exact: true }).count()).toBe(label === "热点速成" ? 1 : 0);
        }
        expect(writes).toEqual([]);
        expect(canvases.size).toBe(0);
    } finally { await page.close(); }
});
test('爆款目录保存到当前画布，真实识别步骤可单独执行', async () => {
    const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
    try {
        await page.goto(server.url.href); await open(page); await chooseMode(page, '对标爆款');
        const flow = modePanel(page, '对标爆款');
        await flow.getByRole('button', { name: '加载模式', exact: true }).click();
        await flow.getByRole('button', { name: '重新加载', exact: true }).waitFor();
        const canvasId = (await page.locator('[data-canvas-root]').getAttribute('data-canvas-root'))!;
        for (const content of ['参考原片节奏，改成古装，保留反转结构', '']) {
            await flow.getByRole('button', { name: '补充要求（选填）', exact: true }).click();
            const requirements = page.getByRole('dialog', { name: '补充要求（选填）', exact: true });
            await requirements.waitFor();
            const input = requirements.getByRole('textbox', { name: '补充要求（选填）', exact: true });
            expect(await input.getAttribute('placeholder')).toContain('可留空');
            await input.fill(content);
            await requirements.getByRole('button', { name: /保.*存/ }).click();
            await requirements.waitFor({ state: 'hidden' });
            expect(canvases.get(canvasId)!.nodes.find(node => node.metadata?.laoliStage === 'source')?.metadata?.content).toBe(content);
            expect(commands.filter(command => command.action === 'run').length).toBe(0);
        }
        await flow.getByRole('button', { name: '导入目录', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '导入目录', exact: true }); await dialog.waitFor();
        await dialog.getByLabel('本地视频目录').fill('D:/test-videos');
        await dialog.getByLabel('原片处理方式').selectOption('keep');
        await dialog.getByRole('button', { name: /确.*定|OK/ }).click(); await dialog.waitFor({ state: 'hidden' });
        await flow.getByRole('button', { name: '导入目录 · 2个视频', exact: true }).waitFor();
        const id = (await page.locator('[data-canvas-root]').getAttribute('data-canvas-root'))!;
        expect(canvases.get(id)!.sourceDirectory).toBe('D:/test-videos');
        expect(canvases.get(id)!.nodes.find(n => n.metadata?.laoliStage === 'recognition')?.metadata?.generationExecutor).toEqual({ pluginId: 'local-laoli-flow', id: 'stage' });
        await flow.getByRole('button', { name: '切分识别', exact: true }).click();
        await flow.getByRole('button', { name: '执行本步', exact: true }).click();
        await flow.locator('[aria-label="切分识别"][data-state="running"]').waitFor();
        expect(commands.at(-1)?.stage).toBe('recognition');
        expect(commands.filter(command => command.action === 'run').length).toBe(1);
        await flow.getByRole('button', { name: '停止执行', exact: true }).click();
        await flow.getByRole('button', { name: '继续执行', exact: true }).waitFor();
        expect(await page.evaluate(() => (window as unknown as { startNativeLaoliNode: (id: string) => Promise<boolean> })
            .startNativeLaoliNode('laoli-benchmark-recon'))).toBe(true);
        await flow.locator('[aria-label="对标情报"][data-state="running"]').waitFor();
        expect(commands.at(-1)?.stage).toBe('recon');
        await flow.getByRole('button', { name: '停止执行', exact: true }).click();
        await flow.getByRole('button', { name: '继续执行', exact: true }).waitFor();
        const directory = import.meta.dir + '/../../.local/laoli-benchmark-flow-20261203';
        mkdirSync(directory, { recursive: true }); await flow.screenshot({ path: directory + '/benchmark-loaded.png' });
    } finally { await page.close(); canvases.clear(); commands.splice(0); }
});

test("入口选择按画布隔离并持久保存", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href); await open(page);
        await chooseMode(page, '改编');
        await page.waitForFunction(() => document.querySelector('[aria-label="老李模式入口"]')?.getAttribute('aria-busy') === 'false');
        await page.keyboard.press("Escape"); await open(page);
        expect(await modePanel(page, "改编").isVisible()).toBe(true);
        await page.keyboard.press("Escape"); await page.getByRole("button", { name: "画布B", exact: true }).click(); await open(page);
        expect(await panel(page).locator('[aria-pressed="true"]').count()).toBe(0);
        await page.keyboard.press("Escape"); await page.getByRole("button", { name: "画布A", exact: true }).click(); await open(page);
        expect(await modePanel(page, "改编").isVisible()).toBe(true);
        await page.reload(); await open(page);
        expect(await modePanel(page, "改编").isVisible()).toBe(true);
        await trigger(page).click();
        expect(await modePanel(page, '老李模式').getByRole('button', { name: '改编', exact: true }).getAttribute('aria-pressed')).toBe('true');
        await chooseMode(page, '改编');
        expect(await modePanel(page, "改编").isVisible()).toBe(true);
    } finally { await page.close(); }
});
test("已加载爆款流程隐藏 Jcw，空白画布保留模式入口", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href);
        await trigger(page).waitFor();
        await page.getByRole('button', { name: '切换已加载流程' }).click();
        expect(await page.getByRole('button', { name: '爆款转绘', exact: true }).isVisible()).toBe(true);
        expect(await trigger(page).count()).toBe(0);
        await page.getByRole("button", { name: "爆款转绘", exact: true }).hover();
        await page.getByRole("region", { name: "当前画布流程" }).getByRole("button", { name: /导入目录/ }).waitFor();
        await page.getByRole('button', { name: '画布B', exact: true }).click();
        await open(page);
        expect(await panel(page).getByRole('button').allTextContents()).toEqual(labelsOfModes);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: '画布A', exact: true }).click();
        await trigger(page).waitFor({ state: 'hidden' });
        expect(await trigger(page).count()).toBe(0);
    } finally { await page.close(); }
});
test("四份独立加载完整面板，切回使用原画布和已改规则", async () => {
    const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
    try {
        await page.goto(server.url.href);
        await open(page);
        const ids: string[] = [];
        for (const label of labelsOfModes) {
            await chooseMode(page, label);
            const flow = modePanel(page, label);
            await flow.getByRole("button", { name: "加载模式", exact: true }).click();
            await flow.getByRole("button", { name: "重新加载", exact: true }).waitFor();
            for (const name of [/人物参考/, /音色参考/, "资产提示词", "导演分镜", "分镜视频", "剪辑台", "一键开始"]) {
                await flow.getByRole("button", { name, exact: typeof name === "string" }).waitFor({ timeout: 3000 });
            }
            const id = await page.locator("[data-canvas-root]").getAttribute("data-canvas-root");
            ids.push(id!);
            const doc = canvases.get(id!)!;
            expect(doc.workspaceProjectId).toBe("canvas-a");
            expect(doc.sourceDirectory).toBeUndefined();
            expect(doc.nodes.some(node => node.id === "selected")).toBe(false);
            const script = doc.nodes.find(node => node.metadata?.laoliStage === "script")!;
            expect(script.metadata?.composerContent).toBeTruthy();
            script.metadata!.composerContent = label + "单独修改";
            doc.revision = (doc.revision || 0) + 1;
            expect(await flow.locator('header strong').textContent()).toBe(label);
            expect(await flow.getByRole("group", { name: "创作方向" }).count()).toBe(0);
        }
        expect(new Set(ids).size).toBe(4);
        await chooseMode(page, '原创');
        const flow = modePanel(page, "原创");
        await flow.getByRole("button", { name: "正式剧本", exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector('[aria-label="正式剧本"]')?.getAttribute("title")?.includes("原创单独修改"));
        await flow.getByRole("button", { name: "正式剧本", exact: true }).click();
        expect(await flow.getByRole("button", { name: "执行本步", exact: true }).isEnabled()).toBe(true);
        expect(await flow.getByRole("button", { name: "定位节点", exact: true }).isEnabled()).toBe(true);
        expect(await page.locator("[data-canvas-root]").getAttribute("data-canvas-root")).toBe(ids[0]!);
        expect(commands.filter(command => command.action === "load").map(command => command.id)).toEqual(ids);
        expect(commands.some(command => command.action === "run")).toBe(false);
        await page.keyboard.press("Escape"); await open(page);
        expect(await flow.isVisible()).toBe(true);
    } finally {
        await page.close(); canvases.clear(); commands.splice(0);
    }
}, 45_000);

test("悬停爆保留 Jcw，移到 Jcw 隐藏爆和面板，移开恢复入口", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
        await page.goto(server.url.href);
        const redraw = page.getByRole("button", { name: "爆款转绘", exact: true });
        const redrawPanel = page.getByRole("region", { name: "当前画布流程" });
        await redraw.hover(); await redrawPanel.waitFor();
        expect(await trigger(page).isVisible()).toBe(true);
        const before = await trigger(page).boundingBox();
        await trigger(page).hover(); await panel(page).waitFor();
        expect(await trigger(page).boundingBox()).toEqual(before);
        expect(await redraw.isVisible()).toBe(false);
        expect(await redrawPanel.isVisible()).toBe(false);
        await panel(page).getByRole("button", { name: "原创", exact: true }).hover();
        await page.waitForTimeout(350);
        expect(await panel(page).isVisible()).toBe(true);
        await page.locator("[data-canvas-root]").hover();
        await panel(page).waitFor({ state: "hidden" }); await redraw.waitFor();
        expect(await redrawPanel.isVisible()).toBe(false);
        await redraw.hover(); await redrawPanel.waitFor();
    } finally { await page.close(); }
});

test('单步按钮发送所选节点，运行亮绿灯并可停止', async () => {
    const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
    try {
        await page.goto(server.url.href); await open(page);
        await chooseMode(page, '原创');
        const flow = modePanel(page, '原创');
        await flow.getByRole('button', { name: '加载模式', exact: true }).click();
        await flow.getByRole('button', { name: '重新加载', exact: true }).waitFor();
        await flow.getByRole('button', { name: '正式剧本', exact: true }).click();
        await flow.getByRole('button', { name: '执行本步', exact: true }).click();
        await flow.locator('[aria-label="正式剧本"][data-state="running"]').waitFor();
        expect(commands.at(-1)?.stage).toBe('script');
        expect(await flow.locator('[aria-label="正式剧本"] i').evaluate(element => getComputedStyle(element).backgroundColor)).toBe('rgb(21, 128, 61)');
        expect(await flow.getByRole('button', { name: '执行本步', exact: true }).isDisabled()).toBe(true);
        await flow.getByRole('button', { name: '停止执行', exact: true }).click();
        await flow.getByRole('button', { name: '继续执行', exact: true }).waitFor();
        expect(commands.at(-1)?.action).toBe('stop');
    } finally { await page.close(); canvases.clear(); commands.splice(0); }
});
for (const [label, key, sourceLabel] of [['原创', 'original', '创作需求'], ['改编', 'adaptation', '改编原文'], ['热点速成', 'hotspot', '热点资料']]) test(`${label}完整入口可填素材，画布节点和快捷栏执行同一真实步骤`, async () => {
    const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
    try {
        await page.goto(server.url.href); await open(page); await chooseMode(page, label!);
        const flow = modePanel(page, label!);
        await flow.getByRole('button', { name: '加载模式', exact: true }).click();
        await flow.getByRole('button', { name: '重新加载', exact: true }).waitFor();
        const id = (await page.locator('[data-canvas-root]').getAttribute('data-canvas-root'))!;
        await flow.getByRole('button', { name: sourceLabel, exact: true }).click();
        const source = page.getByRole('dialog', { name: sourceLabel, exact: true });
        await source.getByRole('textbox', { name: '完整输入', exact: true }).fill(label + '完整素材，小明：“我回来了。”');
        await page.keyboard.press('Delete');
        expect(await page.getByLabel('画布删除次数').textContent()).toBe('0');
        await source.getByRole('button', { name: /保.*存/ }).click(); await source.waitFor({ state: 'hidden' });
        expect(canvases.get(id)!.nodes.find(node => node.metadata?.laoliStage === 'source')?.metadata?.content).toContain('我回来了');
        if (key === 'adaptation') {
            await flow.getByRole('button', { name: '开工配置', exact: true }).click();
            const setup = page.getByRole('dialog', { name: '开工配置', exact: true });
            await setup.getByLabel('画风', { exact: true }).fill('水墨动画');
            for (const [field, value] of [['画幅', '9:16'], ['段缝衔接', '换机位硬切'], ['人物图板式', '四格'], ['场景站位方案', 'C+'], ['确认方式', 'full'], ['原文类型', 'script']]) {
                await setup.getByLabel(field!, { exact: true }).selectOption(value!);
            }
            await setup.getByRole('button', { name: /保.*存/ }).click(); await setup.waitFor({ state: 'hidden' });
            expect(await flow.getByRole('button', { name: 'IP与角色', exact: true }).count()).toBe(0);
            const inactiveError = await page.evaluate(async () => {
                try { await (window as unknown as { startNativeLaoliNode: (id: string) => Promise<boolean> }).startNativeLaoliNode('laoli-adaptation-ip'); }
                catch (cause) { return (cause as Error).message; }
            });
            expect(inactiveError).toContain('不属于当前模式');
            await flow.getByRole('button', { name: '外来剧本润色', exact: true }).click();
        } else await flow.getByRole('button', { name: '正式剧本', exact: true }).click();
        expect(await page.evaluate(key => (window as unknown as { startNativeLaoliNode: (id: string) => Promise<boolean> })
            .startNativeLaoliNode(`laoli-${key}-script`), key)).toBe(true);
        expect(commands.filter(command => command.action === 'run').map(command => command.stage)).toEqual(['script']);
        await flow.getByRole('button', { name: '停止执行', exact: true }).click();
        await flow.getByRole('button', { name: '继续执行', exact: true }).waitFor();
        if (key === 'hotspot') {
            const doc = canvases.get(id)!, controller = doc.nodes.find(node => node.metadata?.redrawWorkflow)!;
            doc.nodes.find(node => node.metadata?.laoliStage === 'topics')!.metadata!.content = JSON.stringify(topics);
            controller.metadata!.pluginData!.redrawRun = { status: 'waiting', steps: {}, waiting: { kind: 'approval', stage: 'topics', message: '请选择本批选题' } };
            doc.revision = (doc.revision || 0) + 1;
            await flow.getByRole('button', { name: '重新加载', exact: true }).click();
            await flow.getByRole('button', { name: '打开确认', exact: true }).click();
            const approval = page.getByRole('dialog', { name: '确认选题候选', exact: true });
            await approval.getByLabel('选题方向', { exact: true }).selectOption('T01');
            await approval.getByLabel('接续路径', { exact: true }).selectOption('original');
            await approval.getByRole('button', { name: /接受本批结果/ }).click(); await approval.waitFor({ state: 'hidden' });
            expect(await flow.getByRole('button', { name: '选题情报', exact: true }).count()).toBe(0);
            expect(canvases.get(id)!.nodes.find(node => node.metadata?.redrawWorkflow)?.metadata?.pluginData?.redrawMode?.topicChoice).toBe('T01');
        }
    } finally { await page.close(); canvases.clear(); commands.splice(0); }
});

test('进入旧模式自动升级完整节点，保留原规则而无需手动补齐', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href); await open(page); await chooseMode(page, '原创');
        const flow = modePanel(page, '原创');
        await flow.getByRole('button', { name: '加载模式', exact: true }).click();
        await flow.getByRole('button', { name: '重新加载', exact: true }).waitFor();
        const id = (await page.locator('[data-canvas-root]').getAttribute('data-canvas-root'))!;
        const doc = canvases.get(id)!, controller = doc.nodes.find(node => node.metadata?.redrawWorkflow)!;
        controller.metadata!.redrawWorkflow!.version = 1;
        doc.nodes.find(node => node.metadata?.laoliStage === 'script')!.metadata!.composerContent = '保留我的完整规则';
        doc.nodes = doc.nodes.filter(node => node.metadata?.laoliStage !== 'ip'); doc.revision = (doc.revision || 0) + 1;
        const upgraded = page.waitForResponse(response => response.url().endsWith('/api/plugins/redraw-flow/' + id)
            && response.request().method() === 'POST' && response.request().postDataJSON()?.action === 'load');
        await chooseMode(page, '改编'); await chooseMode(page, '原创'); await upgraded;
        await page.waitForFunction(() => document.querySelector('[aria-label="正式剧本"]')?.getAttribute('title')?.includes('保留我的完整规则'));
        expect(canvases.get(id)!.nodes.some(node => node.metadata?.laoliStage === 'ip')).toBe(true);
        expect(commands.filter(command => command.action === 'load' && command.id === id).length).toBe(2);
        expect(commands.some(command => command.action === 'run')).toBe(false);
    } finally { await page.close(); canvases.clear(); commands.splice(0); }
});

for (const theme of ["light", "dark"]) test(`${theme}窄窗口保留入口，展开时保护删除并可关闭`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
        await page.goto(server.url.href + "?theme=" + theme); await open(page);
        await page.keyboard.press("Backspace"); await page.keyboard.press("Delete");
        expect(await page.getByLabel("画布删除次数").textContent()).toBe("0");
        const bounds = await panel(page).boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
        await chooseMode(page, '热点速成');
        const flow = modePanel(page, "热点速成");
        await flow.getByRole("button", { name: "导演分镜", exact: true }).click();
        const flowBounds = await flow.boundingBox();
        expect(flowBounds!.x).toBeGreaterThanOrEqual(0);
        expect(flowBounds!.x + flowBounds!.width).toBeLessThanOrEqual(390);
        expect(await flow.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await page.keyboard.press("Delete");
        expect(await page.getByLabel("画布删除次数").textContent()).toBe("0");
        await page.keyboard.press("Escape"); await flow.waitFor({ state: "hidden" });
        await page.locator(".ant-popover:visible").waitFor({ state: "hidden" });
        await page.locator("[data-canvas-root]").click(); await page.keyboard.press("Delete");
        await page.waitForFunction(() => document.querySelector("output")?.textContent === "1", undefined, { timeout: 2000 });
    } finally { await page.close(); }
});

for (const theme of ["light", "dark"]) test(`${theme}桌面导航保持紧凑，预览步骤不会发起操作`, async () => {
    const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
    const writes: string[] = [];
    page.on("request", request => { if (request.method() === "POST") writes.push(request.url()); });
    try {
        await page.goto(server.url.href + "?theme=" + theme); await open(page);
        for (const [index, label] of labelsOfModes.entries()) {
            await chooseMode(page, label);
            const flow = modePanel(page, label);
            await flow.getByRole("button", { name: "导演分镜", exact: true }).click();
            const bounds = await flow.boundingBox();
            expect(bounds!.height).toBeLessThan(350);
            expect(await flow.evaluate(element => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)).toBe(true);
            expect(writes).toEqual([]);
            const directory = import.meta.dir + "/../../.local/laoli-benchmark-flow-20261203";
            mkdirSync(directory, { recursive: true });
            await flow.screenshot({ path: `${directory}/${["original", "adaptation", "benchmark", "hotspot"][index]}-${theme}.png` });
        }
    } finally { await page.close(); }
});
