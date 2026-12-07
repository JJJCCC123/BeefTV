import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { readAppGlobalsSource } from "./helpers/app-styles";
import { checkFlowLayout } from "./helpers/redraw-flow-layout";

let browser: Browser, server: ReturnType<typeof Bun.serve>;
const artifacts = process.env.REDRAW_ARTIFACTS;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/redraw-flow-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(b) { b.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) })); } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(o => o.path.endsWith(".js"))!.text();
    const baseCss = readAppGlobalsSource();
    const css = readFileSync(import.meta.dir + "/../../plugin-packages/beeftv-plugin-redraw-flow/style.css", "utf8");
    server = Bun.serve({ port: 0, fetch(request) {
        if (new URL(request.url).pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        const dark = new URL(request.url).searchParams.get("theme") === "dark";
        return new Response(`<!doctype html><meta charset="utf-8"><style>${baseCss}:root{--user-ink:${dark ? "#f3f3f5" : "#1d1d21"};--user-ink-muted:${dark ? "#b4b4bc" : "#595962"};--user-ink-soft:${dark ? "#9999a3" : "#666670"};--user-border:${dark ? "#45454e" : "#d3d3da"};--user-surface:${dark ? "#161616" : "#fff"};--user-action-bg:#555;--user-action-foreground:#fff;--palette-status-loading:${dark ? "#60a5fa" : "#2563eb"};--bg:${dark ? "#141414" : "#fff"};--status-success:#18813c;--status-error:${dark ? "#ff4d4d" : "#dc2626"};--status-warning:${dark ? "#fbbf24" : "#d97706"};--r-md:6px;--r-lg:10px;--shadow-lg:0 6px 24px #0003}body{font-family:system-ui,sans-serif;margin:0;background:var(--user-surface);color:var(--user-ink)}${css}</style><div id="root"></div><script type="module" src="/harness.js"></script>`, { headers: { "Content-Type": "text/html;charset=utf-8" } });
    } });
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
    if (artifacts) mkdirSync(artifacts, { recursive: true });
}, 60_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

test('流程按钮有足够点击面积，窄窗和运行计数不相互覆盖', async () => {
    for (const theme of ['light', 'dark']) for (const width of [360, 760, 1100, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        try {
            await page.goto(server.url.href + '?theme=' + theme);
            await page.getByRole('button', { name: '模拟云端队列', exact: true }).click();
            await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
            await page.locator('.redraw-flow-panel').waitFor();
            const errors = await page.locator('.redraw-flow-lines').evaluate(checkFlowLayout);
            expect(errors).toEqual([]);
            const step = page.getByRole('button', { name: '分段剧本', exact: true });
            await step.click({ position: { x: 3, y: 3 } });
            expect(await step.getAttribute('aria-pressed')).toBe('true');
            const last = page.getByRole('button', { name: '剪辑', exact: true });
            await last.click({ position: { x: 3, y: 3 } });
            expect(await last.getAttribute('aria-pressed')).toBe('true');
            await step.click();
            if (artifacts && width === 1100) await page.screenshot({ path: artifacts + '/flow-layout-' + theme + '.png' });
        } finally { await page.close(); }
    }
}, 60_000);

for (const theme of ['light', 'dark']) test(`故事改写的关闭、轻度、激进切换真实输入并保留正文与任务：${theme}`, async () => {
    const page = await browser.newPage({ viewport: { width: 760, height: 820 } });
    try {
        await page.goto(server.url.href + '?theme=' + theme);
        await page.evaluate(() => (window as any).__redraw.setCanvas((canvas: any) => ({ ...canvas,
            nodes: canvas.nodes.map((node: any) => node.id === 'rewrite' ? { ...node, metadata: { ...node.metadata,
                content: '已有改写正文', taskId: 'original-rewrite' } } : node) })));
        const dock = page.getByRole('button', { name: '爆款转绘', exact: true });
        await dock.click();
        const group = page.getByRole('group', { name: '故事改写方式' });
        const choice = (name: string) => group.getByRole('button', { name, exact: true });
        expect(await choice('激进').getAttribute('aria-pressed')).toBe('true');
        await choice('关闭').click();
        await page.getByRole('alert').filter({ hasText: '配置未保存' }).waitFor();
        expect(await choice('激进').getAttribute('aria-pressed')).toBe('true');
        await page.getByRole('button', { name: '允许保存', exact: true }).click();
        await dock.hover(); await choice('关闭').click();
        await page.waitForFunction(() => (window as any).__redraw.canvas.nodes.find((n: any) => n.id === 'recognition').metadata.pluginData?.redrawMode?.rewriteEnabled === false);
        expect(await choice('关闭').getAttribute('aria-pressed')).toBe('true');
        await page.getByRole('button', { name: '故事改写', exact: true }).click();
        expect(await page.getByRole('button', { name: '执行故事改写', exact: true }).isDisabled()).toBe(true);
        const state = await page.evaluate(() => {
            const doc = (window as any).__redraw.canvas;
            return { rewrite: doc.nodes.find((n: any) => n.id === 'rewrite').metadata,
                script: doc.connections.filter((e: any) => e.toNodeId === 'script').map((e: any) => e.fromNodeId) };
        });
        expect(state.rewrite.content).toBe('已有改写正文'); expect(state.rewrite.taskId).toBe('original-rewrite');
        expect(state.script).toEqual(['recognition']);
        await choice('轻度').click();
        await page.waitForFunction(() => (window as any).__redraw.canvas.nodes.find((n: any) => n.id === 'recognition').metadata.pluginData?.redrawMode?.rewriteMode === 'light');
        expect(await choice('轻度').getAttribute('aria-pressed')).toBe('true');
        expect(await page.evaluate(() => (window as any).__redraw.canvas.connections.filter((e: any) => e.toNodeId === 'script').map((e: any) => e.fromNodeId))).toEqual(['rewrite']);
        if (artifacts) await page.screenshot({ path: `${artifacts}/story-rewrite-${theme}.png` });
        await page.getByRole('button', { name: '模拟云端队列', exact: true }).click();
        await dock.hover(); expect(await choice('激进').isDisabled()).toBe(true);
    } finally { await page.close(); }
}, 20_000);

for (const theme of ['light', 'dark']) test(`分段时长按计费档位保存，自定义填写后保存：${theme}`, async () => {
    const page = await browser.newPage({ viewport: { width: 760, height: 820 } });
    try {
        await page.goto(server.url.href + '?theme=' + theme);
        await page.getByRole('button', { name: '允许保存', exact: true }).click();
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        const group = page.getByRole('group', { name: '分段时长' });
        expect(await group.getByRole('button', { name: '按秒 10—15秒', exact: true }).getAttribute('aria-pressed')).toBe('true');
        await group.getByRole('button', { name: '按次 15—30秒', exact: true }).click();
        const length = () => page.evaluate(() => (window as any).__redraw.canvas.nodes.find((n: any) => n.id === 'recognition').metadata.pluginData?.redrawMode?.segmentLength);
        await page.waitForFunction(() => (window as any).__redraw.canvas.nodes.find((n: any) => n.id === 'recognition').metadata.pluginData?.redrawMode?.segmentLength?.preset === 'perCall');
        await group.getByRole('button', { name: '自定义', exact: true }).click();
        await page.getByRole('spinbutton', { name: '每段最短秒数' }).fill('8');
        await page.getByRole('spinbutton', { name: '每段最长秒数' }).fill('12');
        await page.getByRole('button', { name: '保存', exact: true }).click();
        await page.waitForFunction(() => (window as any).__redraw.canvas.nodes.find((n: any) => n.id === 'recognition').metadata.pluginData?.redrawMode?.segmentLength?.preset === 'custom');
        expect(await length()).toEqual({ preset: 'custom', min: '8', max: '12' });
        expect(await group.getByRole('button', { name: '自定义 8—12秒', exact: true }).getAttribute('aria-pressed')).toBe('true');
        const errors = await page.locator('.redraw-flow-lines').evaluate(checkFlowLayout);
        expect(errors).toEqual([]);
        if (artifacts) await page.screenshot({ path: `${artifacts}/segment-length-${theme}.png` });
    } finally { await page.close(); }
}, 20_000);

test('回执不明图片重试先确认，取消不执行，确认只携带本轮失败任务身份', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href);
        await page.evaluate(() => (window as any).__redraw.setCanvas((canvas: any) => {
            const nodes = canvas.nodes.map((node: any) => node.id === 'characterPlan' ? { ...node, metadata: { ...node.metadata,
                redrawAssetHandoff: { nodeIds: ['failed-picture'], count: 1 } } } : node);
            nodes.push({ id: 'failed-picture', title: '人物1 · 推车男孩', type: 'image', position: { x: 0, y: 0 }, metadata: {
                taskId: 'uncertain-original', status: 'error', taskOutcome: { phase: 'failed', regenerate: 'confirm' },
                redrawAssetItem: { controllerNodeId: 'recognition', executionId: 'round', stage: 'characterImages' },
            } });
            return { ...canvas, nodes };
        }));
        const dock = page.getByRole('button', { name: '爆款转绘', exact: true });
        await dock.hover();
        await page.getByRole('button', { name: '人物出图', exact: true }).click();
        const retry = page.getByRole('button', { name: '执行人物出图', exact: true });
        expect(await retry.textContent()).toContain('重试失败项');
        await retry.click();
        const dialog = page.getByRole('dialog', { name: '重新提交失败图片' });
        await dialog.waitFor();
        expect(await dialog.textContent()).toContain('可能再次计费');
        expect(await dialog.textContent()).toContain('推车男孩');
        expect(await page.evaluate(() => (window as any).__redraw.executions.length)).toBe(0);
        await page.keyboard.press('Delete');
        expect(await page.locator('output').textContent()).toBe('0');
        await dialog.getByRole('button', { name: /取\s*消/, exact: true }).click();
        expect(await page.evaluate(() => (window as any).__redraw.executions.length)).toBe(0);
        await dock.hover(); await retry.click();
        await dialog.getByRole('button', { name: '确认重新提交', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__redraw.executions)).toEqual(['characterImages']);
        expect(await page.evaluate(() => (window as any).__redraw.retryRequest)).toEqual({ retryTasks: [{ nodeId: 'failed-picture', taskId: 'uncertain-original' }] });
    } finally { await page.close(); }
}, 20_000);

test('慢读取不锁住其他通道，迟到的返回不覆盖用户已选择的通道', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href + '?route=api');
        await page.evaluate(() => { (window as any).__redraw.holdNative = true; });
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        await page.getByRole('button', { name: '视频通道设置', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByText('正在读取视频通道…', { exact: true }).waitFor();
        await dialog.getByRole('radio', { name: 'CLI', exact: true }).check({ timeout: 2000 });
        await dialog.getByLabel('CLI 工作流').waitFor();
        await page.evaluate(() => { (window as any).__redraw.resolveNative?.(); });
        expect(await dialog.getByRole('radio', { name: 'CLI', exact: true }).isChecked()).toBe(true);
        expect(await dialog.getByLabel('CLI 工作流').inputValue()).toBe('test-cloud');
        expect(await page.evaluate(() => (window as any).__redraw.clientReads)).toBe(1);
    } finally { await page.close(); }
}, 20_000);

test('客户端读取失败后结束加载，允许重读和直接切换本地', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href);
        await page.evaluate(() => { (window as any).__redraw.clientError = '客户端未连接'; });
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        await page.getByRole('button', { name: '视频通道设置', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('alert').filter({ hasText: '客户端未连接' }).waitFor();
        expect(await dialog.getByText('正在读取 CLI 工作流…', { exact: true }).count()).toBe(0);
        await page.evaluate(() => { (window as any).__redraw.clientError = ''; });
        await dialog.getByRole('button', { name: '重新读取', exact: true }).click();
        await dialog.getByLabel('CLI 工作流').waitFor();
        expect(await page.evaluate(() => (window as any).__redraw.clientReads)).toBe(2);
        await dialog.getByRole('radio', { name: '本地引擎', exact: true }).check();
        await dialog.getByLabel('通道与模型').waitFor();
        await dialog.getByLabel('通道与模型').selectOption('local::h3');
        expect(await dialog.getByRole('alert').count()).toBe(0);
        expect(await dialog.getByRole('button', { name: /确.*定|OK/ }).isEnabled()).toBe(true);
    } finally { await page.close(); }
}, 20_000);

test('运行中切换本地通道可保存到视频模板，保留运行状态', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href + '?route=api');
        await page.getByRole('button', { name: '允许保存' }).click();
        await page.getByRole('button', { name: '模拟云端队列' }).click();
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        await page.getByRole('button', { name: '视频通道设置', exact: true }).click();
        await page.getByLabel('通道与模型').waitFor();
        await page.getByRole('radio', { name: '本地引擎', exact: true }).check();
        await page.getByLabel('通道与模型').selectOption('local::h3');
        await page.getByRole('dialog').getByRole('button', { name: /确.*定|OK/ }).click();
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__redraw.canvas.nodes.find((n:any) => n.id === 'video').metadata.model)).toBe('local::h3');
        await page.getByRole('button', { name: '爆款转绘', exact: true }).hover();
        expect(await page.getByRole('button', { name: '停止执行', exact: true }).isVisible()).toBe(true);
        expect(await page.getByRole('button', { name: '执行资产线', exact: true }).isDisabled()).toBe(true);
    } finally { await page.close(); }
}, 20_000);

for (const route of ['local', 'api']) test(`切换到${route}后不把历史 CLI 队列显示成当前通道`, async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.href + '?route=' + route);
        await page.getByRole('button', { name: '模拟云端队列' }).click();
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        expect(await page.getByLabel('CLI 共享队列').count()).toBe(0);
    } finally { await page.close(); }
});

test("共享通道显示真实占用，视频设置支持三类通道并可定位模板", async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    try {
        await page.goto(server.url.href);
        await page.getByRole('button', { name: '模拟云端队列' }).click();
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        expect(await page.getByLabel('CLI 共享队列').textContent()).toBe('CLI 2/3 · 等待 4');
        await page.getByRole('button', { name: '停止执行', exact: true }).click();
        await page.getByRole('button', { name: '分镜视频', exact: true }).click();
        await page.getByRole('button', { name: '分镜视频设置', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('CLI 工作流').waitFor();
        expect(await dialog.getByRole('radio', { name: 'CLI', exact: true }).isChecked()).toBe(true);
        await dialog.getByRole('radio', { name: 'API 云端', exact: true }).check();
        await dialog.getByLabel('通道与模型').waitFor();
        await dialog.getByRole('radio', { name: 'CLI', exact: true }).check();
        await dialog.getByLabel('CLI 工作流').waitFor();
        expect(await dialog.getByLabel('CLI 工作流').inputValue()).toBe('test-cloud');
        await dialog.getByRole('button', { name: '定位视频模板' }).click();
        await dialog.waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__redraw.focus)).toBe('video');
        expect(await page.evaluate(() => (window as any).__redraw.saves)).toEqual([]);
    } finally { await page.close(); }
}, 60_000);

test("流程默认折叠，两条线路投影实时节点，单步和整套执行参数正确", async () => {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }), errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    try {
        await page.goto(server.url.href);
        expect(await page.getByRole("region", { name: "当前画布流程" }).count()).toBe(0);
        await page.getByRole("button", { name: "爆款转绘" }).click();
        expect(await page.locator(".redraw-flow-line").count()).toBe(2);
        await page.getByRole("button", { name: "修改节点" }).click();
        const step = page.getByRole("button", { name: "分段剧本", exact: true });
        expect(await step.getAttribute("title")).toContain("Google-new");
        expect(await step.getAttribute("title")).toContain("用户修改后的完整规则");
        await step.click();
        await page.getByRole("button", { name: "定位节点", exact: true }).click();
        expect(await page.evaluate(() => (window as any).__redraw.focus)).toBe("script");
        await page.getByRole("button", { name: "执行分段剧本" }).click();
        expect(await page.evaluate(() => (window as any).__redraw.executions)).toEqual(["script"]);
        expect(await page.locator('.redraw-flow-step[data-state="running"] .redraw-flow-spinner').count()).toBe(1);
        await page.getByRole("button", { name: "停止执行" }).click();
        await page.getByRole("button", { name: "一键开始" }).click();
        expect(await page.evaluate(() => (window as any).__redraw.executions.length)).toBe(2);
        expect(errors).toEqual([]);
        const panel = page.getByRole("region", { name: "当前画布流程" });
        expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        const bounds = (await panel.boundingBox())!, dock = (await page.locator('.canvas-main-toolbar').boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(12);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(dock.y - 10);
        if (artifacts) await page.screenshot({ path: artifacts + "/light.png", fullPage: true });
    } finally { await page.close(); }
}, 60_000);

test("窄窗深色弹窗保留失败输入，Delete不删除画布，关闭后恢复快捷键", async () => {
    const page = await browser.newPage({ viewport: { width: 680, height: 850 } });
    try {
        await page.goto(server.url.href + "?theme=dark");
        await page.getByRole("button", { name: "爆款转绘" }).click();
        await page.getByRole("button", { name: /导入目录.*未配置/ }).click();
        const input = page.getByRole("textbox", { name: "本地视频目录" });
        await input.fill("video-directory"); await input.press("Backspace");
        expect(await page.locator("output").textContent()).toBe("0");
        await page.getByRole("button", { name: "选择目录", exact: true }).click();
        const save = page.getByRole("button", { name: /确.*定|OK/ });
        await save.click(); expect(await page.getByRole("alert").textContent()).toContain("配置未保存");
        expect(await input.inputValue()).toBe("video-directory");
        await save.focus(); await page.keyboard.press("Delete");
        await page.getByRole("dialog").locator("p").last().click(); await page.keyboard.press("Backspace");
        expect(await page.locator("output").textContent()).toBe("0");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (artifacts) await page.screenshot({ path: artifacts + "/dark-narrow.png", fullPage: true });
        await page.getByRole("button", { name: /取.*消|Cancel/ }).click();
        await page.getByRole("button", { name: "允许保存" }).click();
        await page.getByRole("button", { name: /导入目录.*未配置/ }).click();
        await input.fill("video-directory"); await save.click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(await page.evaluate(() => (window as any).__redraw.saves)).toEqual([{ kind: "directory", value: { path: "video-directory", completedAction: "move", videoLimit: "", archiveDirectory: "" } }]);
        await page.getByRole("button", { name: "爆款转绘", exact: true }).click();
        await page.locator("[data-canvas-root]").click(); await page.keyboard.press("Delete");
        await page.waitForFunction(() => document.querySelector("output")?.textContent === "1");
    } finally { await page.close(); }
}, 60_000);

for (const theme of ['light', 'dark']) test(`目录数量和移走目录在${theme}窄窗保存并重新打开，输入不触发画布删除`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    try {
        await page.goto(server.url.href + '?theme=' + theme);
        await page.getByRole('button', { name: '允许保存' }).click();
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        await page.getByRole('button', { name: /导入目录.*未配置/ }).click();
        const dialog = page.getByRole('dialog', { name: '导入目录' });
        await page.getByLabel('本地视频目录').fill('input-videos');
        await page.getByLabel('处理数量', { exact: true }).fill('5');
        await page.getByRole('button', { name: '选择移走目录', exact: true }).click();
        await page.getByLabel('完成后移至', { exact: true }).fill('completed-videos');
        await page.getByLabel('完成后移至', { exact: true }).press('Delete');
        expect(await page.locator('output').textContent()).toBe('0');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (artifacts) await page.screenshot({ path: artifacts + `/directory-${theme}.png`, fullPage: true });
        await dialog.getByRole('button', { name: /确.*定|OK/ }).click();
        await dialog.waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__redraw.saves)).toEqual([{ kind: 'directory', value: {
            path: 'input-videos', completedAction: 'move', videoLimit: '5', archiveDirectory: 'completed-videos',
        } }]);
        await page.getByRole('button', { name: /导入目录/ }).click();
        expect(await page.getByLabel('处理数量', { exact: true }).inputValue()).toBe('5');
        expect(await page.getByLabel('完成后移至', { exact: true }).inputValue()).toBe('completed-videos');
    } finally { await page.close(); }
}, 30_000);

test("参考直接复用添加素材，图片音频上传后各自自动连线，取消不建空节点", async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 800 } });
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    try {
        await page.goto(server.url.href);
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        await page.getByRole('button', { name: /人物参考.*可选/ }).click();
        await page.getByRole('heading', {name:'添加素材'}).waitFor({timeout:5000}).catch(error=>{throw new Error(errors.join('\n')+'\n'+error.message);});
        expect(await page.getByRole('heading', {name:'添加素材'}).count()).toBe(1);
        const before=await page.evaluate(()=>(window as any).__redraw.canvas.nodes.length);
        await page.getByRole('button',{name:/取.*消/}).click();
        expect(await page.evaluate(()=>(window as any).__redraw.canvas.nodes.length)).toBe(before);
        await page.getByRole('button', { name: /人物参考.*可选/ }).click();
        await page.locator('input[type=file]').setInputFiles([{name:'小明.png',mimeType:'image/png',buffer:Buffer.from('image fixture')},{name:'小红.png',mimeType:'image/png',buffer:Buffer.from('image fixture')}]);
        await page.getByRole('button', { name: /添加到画布/ }).click();
        await page.waitForFunction(()=>(window as any).__redraw.canvas.connections.length===2);
        expect(await page.evaluate(()=>(window as any).__redraw.canvas.connections.map((e:any)=>e.toNodeId))).toEqual(['characterPlan','characterPlan']);
        await page.getByRole('button', { name: /音色参考.*可选/ }).click();
        expect(await page.locator('input[type=file]').getAttribute('accept')).toBe('audio/*');
        await page.locator('input[type=file]').setInputFiles({name:'小明.wav',mimeType:'audio/wav',buffer:Buffer.from('audio fixture')});
        await page.getByRole('button', { name: /添加到画布/ }).click();
        await page.waitForFunction(()=>(window as any).__redraw.canvas.connections.length===3);
        expect(await page.evaluate(()=>(window as any).__redraw.canvas.connections.at(-1).toNodeId)).toBe('video');
        expect(await page.evaluate(()=>(window as any).__redraw.uploads.length)).toBe(3);
        expect(await page.locator('.redraw-flow-reference').count()).toBe(0);
        if (artifacts) await page.screenshot({path:artifacts+'/reference-import.png',fullPage:true});
        expect(await page.evaluate(()=>(window as any).__redraw.executions.length)).toBe(0);
    } finally { await page.close(); }
}, 60_000);
test("旧流程失败不污染目录表单，系统选择取消保留路径，失败可修正后保存", async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    try {
        await page.goto(server.url.href + '?theme=dark');
        await page.getByRole('button', { name: '模拟旧失败' }).click();
        await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
        const panel = page.getByRole('region', { name: '当前画布流程' });
        expect(await panel.getByRole('alert').textContent()).toContain('分段剧本：上游无内容');
        expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.getByRole('button', { name: /导入目录.*未配置/ }).click();
        const dialog = page.getByRole('dialog'), input = page.getByRole('textbox', { name: '本地视频目录' });
        expect(await dialog.getByRole('alert').count()).toBe(0);
        await input.fill('keep-this-path');
        await page.evaluate(() => { (window as any).__redraw.pick = ''; });
        await page.getByRole('button', { name: '选择目录', exact: true }).click();
        expect(await input.inputValue()).toBe('keep-this-path');
        await page.evaluate(() => { (window as any).__redraw.pick = 'error'; });
        await page.getByRole('button', { name: '选择目录', exact: true }).click();
        expect(await dialog.getByRole('alert').textContent()).toBe('系统目录窗口未能打开');
        await page.evaluate(() => { (window as any).__redraw.pick = 'chosen-videos'; (window as any).__redraw.failSave = false; });
        await page.getByRole('button', { name: '选择目录', exact: true }).click();
        expect(await input.inputValue()).toBe('chosen-videos');
        await page.getByRole('button', { name: /确.*定|OK/ }).click();
        await dialog.waitFor({ state: 'hidden' });
        expect(await page.evaluate(() => (window as any).__redraw.canvas.sourceDirectory)).toBe('chosen-videos');
        expect(await page.evaluate(() => (window as any).__redraw.pickerCalls)).toBe(3);
    } finally { await page.close(); }
}, 60_000);

test("运行前后底部入口位置固定，折叠不插入停止按钮，展开仍可停止", async () => {
    const page=await browser.newPage({viewport:{width:1024,height:768}});
    try {
        await page.goto(server.url.href);
        const toggle = page.getByRole('button',{name:'爆款转绘',exact:true});
        const before = await toggle.boundingBox();
        await page.getByRole('button',{name:'爆款转绘',exact:true}).click();
        await page.getByRole('button',{name:'原片识别',exact:true}).click();
        await page.getByRole('button',{name:'执行原片识别',exact:true}).click();
        expect(await page.getByRole('button',{name:'停止执行',exact:true}).isVisible()).toBe(true);
        await page.getByRole('button',{name:'爆款转绘',exact:true}).click();
        expect(await page.getByRole('region',{name:'当前画布流程'}).count()).toBe(0);
        expect(await page.getByRole('button',{name:'停止执行',exact:true}).count()).toBe(0);
        expect(await toggle.boundingBox()).toEqual(before);
        await toggle.click();
        await page.getByRole('button',{name:'停止执行',exact:true}).click();
        await page.getByRole('button',{name:'停止执行',exact:true}).waitFor({state:'hidden'});
        expect(await page.getByRole('button',{name:'一键开始',exact:true}).isEnabled()).toBe(true);
        expect(await page.getByRole('button',{name:'执行原片识别',exact:true}).isEnabled()).toBe(true);
    }finally{await page.close();}
},60_000);

test("资产线一键只请求本线路，定位与执行在深浅主题下颜色不同且文字可读", async () => {
    for (const dark of [false, true]) {
        const page = await browser.newPage({ viewport: { width: dark ? 680 : 1440, height: 850 } });
        try {
            await page.goto(server.url.href + (dark ? '?theme=dark' : ''));
            await page.getByRole('button', { name: '爆款转绘', exact: true }).click();
            await page.getByRole('button', { name: '人物方案', exact: true }).click();
            const selected = await page.getByRole('button', { name: '人物方案', exact: true }).evaluate(el => {
                const style = getComputedStyle(el), canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!;
                const light = (color: string) => {
                    ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
                    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => v / 255)
                        .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
                        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
                };
                const background = light(style.backgroundColor), foreground = light(style.color);
                return { contrast: (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05),
                    background: style.backgroundColor, border: style.borderTopColor, warning: getComputedStyle(document.documentElement).getPropertyValue('--status-warning').trim() };
            });
            expect(selected.contrast).toBeGreaterThanOrEqual(4.5);
            expect(selected.border).not.toBe('rgb(85, 85, 85)');
            expect(selected.background).toContain('color(srgb');
            const locate = page.getByRole('button', { name: '定位节点', exact: true });
            const execute = page.getByRole('button', { name: '执行人物方案', exact: true });
            const locateBg = await locate.evaluate(el => getComputedStyle(el).backgroundColor);
            const colors = await execute.evaluate(el => {
                const style = getComputedStyle(el);
                const rgb = (value:string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
                const light = (color:number[]) => color.map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
                    .reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index], 0);
                const background = rgb(style.backgroundColor), foreground = rgb(style.color);
                const high = Math.max(light(background), light(foreground)), low = Math.min(light(background), light(foreground));
                return { background: style.backgroundColor, blue: background[2] > background[0], contrast: (high + 0.05) / (low + 0.05) };
            });
            expect(colors.background).not.toBe(locateBg); expect(colors.blue).toBe(true); expect(colors.contrast).toBeGreaterThanOrEqual(4.5);
            const lane = page.getByRole('button', { name: '执行资产线', exact: true });
            expect(await lane.isEnabled()).toBe(true);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            if (artifacts) await page.screenshot({ path: artifacts + `/asset-actions-${dark ? 'dark' : 'light'}.png`, fullPage: true });
            await lane.click();
            expect(await page.evaluate(() => (window as any).__redraw.lanes)).toEqual(['assets']);
            expect(await page.evaluate(() => (window as any).__redraw.executions)).toEqual([]);
            expect(await lane.isDisabled()).toBe(true); expect(await execute.isDisabled()).toBe(true);
            await page.getByRole('button', { name: '停止执行', exact: true }).click();
            expect(await lane.isEnabled()).toBe(true);
        } finally { await page.close(); }
    }
}, 60_000);

test('悬停展开并避让快捷栏，移出收起，弹窗输入期间隐藏流程并保留状态', async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 850 } });
    try {
        await page.clock.install();
        await page.goto(server.url.href);
        await page.evaluate(() => {
            const miniMap = document.createElement('aside');
            miniMap.setAttribute('role', 'dialog'); miniMap.setAttribute('aria-label', '画布小地图');
            miniMap.textContent = '常驻小地图'; document.body.append(miniMap);
        });
        const toggle = page.getByRole('button', { name: '爆款转绘', exact: true });
        const panel = page.getByRole('region', { name: '当前画布流程' });
        await toggle.hover(); await panel.waitFor({ state: 'visible' });
        const checkPosition = async () => {
            const content = (await panel.boundingBox())!, dock = (await page.locator('.canvas-main-toolbar').boundingBox())!;
            expect(content.y + content.height).toBeLessThanOrEqual(dock.y - 10);
            expect(content.y).toBeGreaterThanOrEqual(12);
            expect(await page.getByRole('button', { name: '画布快捷栏', exact: true }).isVisible()).toBe(true);
        };
        await checkPosition();
        await page.setViewportSize({ width: 680, height: 700 });
        await toggle.hover(); await checkPosition();
        await panel.hover(); await page.clock.runFor(500);
        expect(await panel.isVisible()).toBe(true);
        await page.mouse.move(5, 5); await page.clock.runFor(120);
        await page.mouse.move(5, 50); await page.clock.runFor(120);
        await page.mouse.move(5, 100); await page.clock.runFor(120);
        expect(await panel.count()).toBe(0);
        await toggle.hover(); await panel.waitFor({ state: 'visible' });
        const dock = (await toggle.boundingBox())!;
        await page.mouse.move(dock.x + dock.width / 2, dock.y - 6); await page.clock.runFor(120);
        await panel.hover(); await page.clock.runFor(500);
        expect(await panel.isVisible()).toBe(true);
        await page.mouse.move(5, 5); await page.clock.runFor(350);
        expect(await panel.count()).toBe(0);
        await toggle.focus(); await page.keyboard.press('Enter'); await panel.waitFor({ state: 'visible' });
        await page.getByRole('button', { name: /导入目录.*未配置/ }).click();
        const input = page.getByRole('textbox', { name: '本地视频目录' });
        await input.fill('keep-input-open'); await page.mouse.move(5, 5);
        await page.clock.runFor(5000);
        expect(await panel.isVisible()).toBe(false);
        expect(await page.locator('.redraw-flow-panel').count()).toBe(1);
        expect(await input.inputValue()).toBe('keep-input-open');
        await page.getByRole('button', { name: /取.*消|Cancel/ }).click();
        await page.mouse.move(5, 5); await page.clock.runFor(350);
        await panel.waitFor({ state: 'hidden' });
        if (artifacts) await page.screenshot({ path: artifacts + '/collapsed-dock.png', fullPage: true });
    } finally { await page.close(); }
}, 60_000);

