import { expect, test } from "bun:test";
import type { Page } from "playwright";
import { browser, open, chooseCanvas, receipt } from "./fixtures/codex-control-browser-helpers";

test("composer canvas picker, history and skill controls work", async () => {
    const page = await browser.newPage();
    try {
        const state = await open(page);
        await page.getByRole("button", { name: "全屏对话工作台", exact: true }).click();
        await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
        await page.getByRole("button", { name: "历史对话", exact: true }).click();
        await page.getByText("这里还没有历史对话。", { exact: true }).waitFor();
        await page.getByRole("button", { name: /^关\s*闭$/ }).click();
        await page.getByRole("button", { name: "退出全屏", exact: true }).click();
        await page.waitForFunction(() => !document.fullscreenElement);
        await page.getByRole("button", { name: "添加和任务", exact: true }).click();
        await page.getByRole("menuitem", { name: "流程技能", exact: true }).click();
        await page.getByRole("dialog", { name: "选择 Skills Manager 技能", exact: true }).waitFor();
        await page.getByRole("button", { name: "使用所选技能", exact: true }).click();
        const composer = await page.getByRole("group", { name: "消息输入区", exact: true }).boundingBox();
        const log = await page.getByRole("log").boundingBox();
        expect(composer!.height).toBeLessThan(150);
        expect(log!.height).toBeGreaterThan(composer!.height * 2);
        await page.getByRole("button", { name: "选择消息接收画布", exact: true }).click();
        await page.getByRole("button", { name: "进入 案件画布 的画布对话", exact: true }).click();
        await page.getByText("画布最早一条", { exact: true }).waitFor();
        expect(await page.getByRole("dialog").count()).toBe(0);
        expect(await page.getByRole("button", { name: "选择消息接收画布", exact: true }).textContent()).toContain("案件画布");
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

test("global is default; canvas opens full original records and images; drafts remain separate", async () => {
    const page = await browser.newPage();
    try {
        const state = await open(page, { busy: true });
        const input = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await input.fill("全局草稿");
        await page.getByRole("button", { name: "选择消息接收画布", exact: true }).click();
        const canvas = page.getByRole("button", { name: "进入 案件画布 的画布对话", exact: true });
        expect(await canvas.locator(".chat-progress-spinner").evaluate(el => getComputedStyle(el).animationName)).toBe("chat-progress-spin");
        await canvas.click();
        await page.getByText("画布最早一条", { exact: true }).waitFor();
        expect(await page.getByRole("log").textContent()).toContain("完整返回第80段");
        await page.getByRole("img", { name: "角色参考图.png", exact: true }).waitFor();
        expect(await input.inputValue()).toBe("");
        await input.fill("画布补充指令");
        await page.getByRole("button", { name: "返回全局", exact: true }).click();
        expect(await input.inputValue()).toBe("全局草稿");
        expect(state.stops).toBe(0);
        await chooseCanvas(page, "案件画布");
        await page.getByText("画布最早一条", { exact: true }).waitFor();
        expect(await input.inputValue()).toBe("画布补充指令");
        const sent = page.waitForResponse(response => new URL(response.url()).pathname === "/api/codex/message" || new URL(response.url()).pathname === "/api/codex/steer");
        await page.getByRole("button", { name: "补充指令", exact: true }).click();
        await sent;
        expect(state.sends).toEqual([{ scope: "a", text: "画布补充指令", images: [] }]);
        expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

test("global return reads its saved conversation and does not mix a later reply", async () => {
    const page = await browser.newPage();
    try {
        const state = await open(page, { receipt });
        const returns = page.getByRole("region", { name: "画布派发与返回" });
        await returns.getByText("原会话的完整返回", { exact: true }).waitFor();
        expect(state.reads).toEqual(["original"]);
        expect(await returns.textContent()).not.toContain("不能串入上一条");
        await returns.getByRole("button", { name: "进入画布对话", exact: true }).click();
        await page.getByText("画布最早一条", { exact: true }).waitFor();
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0);
    } finally { await page.close(); }
});

test("uncertain dispatch keeps original text and requires explicit send in the canvas", async () => {
    const page = await browser.newPage();
    try {
        const state = await open(page, { receipt: { ...receipt, state: "uncertain", error: "派发未确认，请核对原记录" } });
        state.sessions.a.access="read-only";state.sessions.a.skills=["saved-skill"];
        await page.getByText("派发未确认，请核对原记录", { exact: true }).waitFor();
        await page.getByRole("button", { name: "带入原文继续", exact: true }).click();
        await page.getByText("画布最早一条", { exact: true }).waitFor();
        expect(await page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true }).inputValue()).toBe("原始派发指令");
        expect(state.sends).toEqual([]);
        expect(await page.locator(".chat-access-select").textContent()).toContain("只读访问");
        const skill = page.locator(".chat-selected-skills").getByText("saved-skill", { exact: true });
        expect(await skill.isVisible()).toBe(false);
        await page.locator(".chat-skills-fold > summary").click();
        await skill.waitFor();
        await page.locator(".chat-skills-fold > summary").press("Enter");
        expect(await skill.isVisible()).toBe(false);
    } finally { await page.close(); }
});

test("a pending canvas read cannot replace the next canvas", async () => {
    const page = await browser.newPage(); let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        const state = await open(page, { gate });
        await chooseCanvas(page, "案件画布");
        await chooseCanvas(page, "职场画布");
        await page.getByText("另一画布原内容", { exact: true }).waitFor(); release();
        expect(await page.getByRole("log").textContent()).toContain("另一画布原内容");
        expect(await page.getByText("画布最早一条", { exact: true }).count()).toBe(0);
        expect(state.stops).toBe(0);
    } finally { release(); await page.close(); }
});

test("reopening a pending submission cannot duplicate it and acceptance clears only its own draft", async () => {
    const page=await browser.newPage();let release!:()=>void;
    const sendGate=new Promise<void>(resolve=>{release=resolve;});
    try {
        const state=await open(page,{sendGate});
        const input=page.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true});
        await input.fill("只发送一次");
        const started=page.waitForRequest(request=>new URL(request.url()).pathname==="/api/codex/message");
        await page.getByRole("button",{name:"发送",exact:true}).click();await started;
        await chooseCanvas(page, "案件画布");
        await page.getByText("画布最早一条",{exact:true}).waitFor();await input.fill("画布独立草稿");
        await page.getByRole("button",{name:"返回全局",exact:true}).click();
        await page.getByText("全局完整记录",{exact:true}).waitFor();
        expect(await page.getByRole("button",{name:"发送",exact:true}).isDisabled()).toBe(true);
        release();await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('[aria-label="发送给 Codex 的消息"]')?.value==="");
        expect(state.sends.length).toBe(1);
        await chooseCanvas(page, "案件画布");
        await page.getByText("画布最早一条",{exact:true}).waitFor();expect(await input.inputValue()).toBe("画布独立草稿");
    } finally {release();await page.close();}
});

test("unavailable original returns show a readable error and can be retried", async()=>{
    const page=await browser.newPage();
    try {
        const state=await open(page,{receipt,returnError:true});
        await page.getByText("原对话暂不可读取",{exact:true}).waitFor();
        state.returnError=false;
        await page.getByRole("button",{name:"重试读取",exact:true}).click();
        await page.getByText("原会话的完整返回",{exact:true}).waitFor();expect(state.sends).toEqual([]);
    } finally {await page.close();}
});

test("inline canvas picker scrolls through server pages and keeps read errors visible", async()=>{
    const page=await browser.newPage();
    try {
        const state=await open(page,{count:23});
        await page.getByRole("button",{name:"选择消息接收画布",exact:true}).click();
        await page.getByRole("button",{name:"进入 画布1 的画布对话",exact:true}).waitFor();
        const picker=page.getByRole("region",{name:"选择画布对话",exact:true});
        expect(await page.getByRole("dialog").count()).toBe(0);
        await picker.getByRole("region",{name:"画布对话列表",exact:true}).evaluate(element=>element.scrollTop=element.scrollHeight);
        await page.getByRole("button",{name:"进入 画布23 的画布对话",exact:true}).waitFor();
        await page.getByRole("searchbox",{name:"搜索画布",exact:true}).fill("画布23");
        await page.waitForResponse(response=>new URL(response.url()).searchParams.get("q")==="画布23");
        expect(state.queries.at(-1)).toEqual({q:"画布23",page:1});
        state.listError=true;
        await page.getByRole("searchbox",{name:"搜索画布",exact:true}).fill("无结果");
        await picker.getByText("画布列表读取失败",{exact:true}).waitFor();
        expect(await picker.getByText("没有匹配的画布。",{exact:true}).count()).toBe(0);
        state.listError=false;
        await picker.getByRole("button",{name:/^重\s*试$/}).click();
        await picker.getByText("没有匹配的画布。",{exact:true}).waitFor();
    } finally {await page.close();}
});

test("narrow overview and conversation fit both themes and can be collapsed", async () => {
    const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
    try {
        await open(page, { busy: true });
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            const input = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
            const bounds = await input.boundingBox();
            expect(bounds!.x).toBeGreaterThanOrEqual(0);
            expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(420);
            expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(800);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/codex-control-${dark ? "dark" : "light"}.png` });
        }
        await page.getByRole("button", { name: "收起画布总览", exact: true }).click();
        expect(await page.getByRole("region", { name: "画布对话总览" }).count()).toBe(0);
        await page.getByRole("button", { name: "展开画布总览", exact: true }).click();
        await page.getByRole("button", { name: "选择消息接收画布", exact: true }).waitFor();
    } finally { await page.close(); }
});

test("inline picker selects a later canvas page and stays aligned with the left folder filter", async () => {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    try {
        const state = await open(page, { count: 23 });
        await page.getByRole("button", { name: "选择消息接收画布", exact: true }).click();
        const picker = page.getByRole("region", { name: "选择画布对话", exact: true });
        await picker.getByRole("button", { name: "进入 画布1 的画布对话", exact: true }).waitFor();
        await picker.getByRole("region", { name: "画布对话列表", exact: true }).evaluate(element => element.scrollTop = element.scrollHeight);
        await picker.getByRole("button", { name: "进入 画布23 的画布对话", exact: true }).click();
        await page.getByText("画布23的完整记录", { exact: true }).waitFor();
        const selected = page.getByRole("article", { name: "画布23 画布窗口", exact: true });
        await selected.getByText("当前对话", { exact: true }).waitFor();
        expect(await selected.getAttribute("data-selected")).toBe("true");
        expect(await page.locator(".canvas-monitor-card").count()).toBe(1);
        expect(await page.getByRole("button", { name: "选择消息接收画布", exact: true }).textContent()).toContain("画布23");
        await page.getByRole("combobox", { name: "按文件夹分类", exact: true }).click();
        await page.locator(".ant-select-item-option").getByText("案件分类", { exact: true }).click();
        await page.getByRole("button", { name: "选择消息接收画布", exact: true }).click();
        await picker.getByRole("button", { name: "进入 画布3 的画布对话", exact: true }).waitFor();
        expect(await picker.getByRole("button", { name: "进入 画布2 的画布对话", exact: true }).count()).toBe(0);
        expect(await picker.getByRole("button", { name: "进入 画布23 的画布对话", exact: true }).getAttribute("aria-pressed")).toBe("true");
        await picker.getByRole("button", { name: "进入 画布3 的画布对话", exact: true }).click();
        await page.getByText("画布3的完整记录", { exact: true }).waitFor();
        await page.getByRole("article", { name: "画布3 画布窗口", exact: true }).getByText("当前对话", { exact: true }).waitFor();
        await page.getByRole("button", { name: "进入 画布1 的CX对话", exact: true }).click();
        await page.getByText("画布1的完整记录", { exact: true }).waitFor();
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

test("inline picker stays inside the narrow right pane and Escape restores the draft and focus", async () => {
    const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
    try {
        const state = await open(page, { count: 23 });
        const input = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await input.fill("切换前保留的草稿");
        const switcher = page.getByRole("button", { name: "选择消息接收画布", exact: true });
        await switcher.click();
        const picker = page.getByRole("region", { name: "选择画布对话", exact: true });
        await picker.getByRole("button", { name: "进入 画布1 的画布对话", exact: true }).waitFor();
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            const pane = (await page.locator(".codex-control-conversation").boundingBox())!;
            const box = (await picker.boundingBox())!;
            expect(box.height).toBeGreaterThan(70);
            expect(box.x).toBeGreaterThanOrEqual(pane.x); expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
            expect(box.y + box.height).toBeLessThanOrEqual(pane.y + pane.height);
            expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(800);
            expect(await page.getByRole("dialog").count()).toBe(0);
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/inline-canvas-picker-narrow-${dark ? "dark" : "light"}.png` });
        }
        await picker.getByRole("searchbox", { name: "搜索画布", exact: true }).press("Escape");
        await picker.waitFor({ state: "hidden" });
        expect(await switcher.evaluate(element => document.activeElement === element)).toBe(true);
        expect(await input.inputValue()).toBe("切换前保留的草稿");
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

test("workflow details identify failed source and original tasks, paginate, and open its canvas",async()=>{
    const page=await browser.newPage();
    try{
        const state=await open(page,{workflow:true});
        await page.getByRole("button",{name:"制作记录",exact:true}).click();
        await page.getByText("1 个文件夹 · 1 个计划",{exact:true}).waitFor();
        await page.getByRole("button",{name:"全部记录",exact:true}).click();
        await page.getByText("案件领域 · 第 1 轮 · 第 1 条",{exact:true}).waitFor();
        await page.getByRole("dialog").last().getByText("原视频下载中断",{exact:true}).waitFor();
        await page.getByText("原任务记录",{exact:true}).first().click();
        await page.getByText("original-task-0",{exact:true}).waitFor();
        await page.screenshot({path:import.meta.dir+"/../../.local/cache/folder-flow-records.png"});
        const resumed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/codex/folder-flows/action");
        await page.getByRole("button",{name:"继续此条",exact:true}).click();
        await resumed;
        expect(state.flowActions).toContainEqual({id:"flow-1",action:"continue-item",itemId:"source-0"});
        await page.getByRole("dialog").last().getByRole("button",{name:"下一页",exact:true}).click();
        await page.getByText("案件领域 · 第 21 轮 · 第 1 条",{exact:true}).waitFor();
        expect(await page.getByRole("dialog").last().getByText("video-1.mp4",{exact:true}).count()).toBe(0);
        await page.getByRole("dialog").last().getByRole("button",{name:"画布对话",exact:true}).click();
        await page.getByText("画布最早一条",{exact:true}).waitFor();
        expect(state.stops).toBe(0);expect(state.sends.length).toBe(0);expect(state.errors).toEqual([]);
    }finally{await page.close();}
});

test("dashboard keeps the wider overview beside chat and shows real checkpoint results in both themes", async () => {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1050 } });
    try {
        const state = await open(page, { workflow: true });
        const overview = page.getByRole("region", { name: "画布对话总览", exact: true });
        const chat = page.getByRole("region", { name: "全局对话区域", exact: true });
        await page.locator("[data-node-id=\"a-text\"]").waitFor();
        const left = await overview.boundingBox(), right = await chat.boundingBox();
        expect(left!.width).toBeGreaterThan(right!.width * 1.2);
        expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
        await page.getByRole("button", { name: "制作记录", exact: true }).click();
        await page.getByRole("tabpanel", { name: "生成结果", exact: true }).getByText("案件领域 / video-2.mp4", { exact: true }).waitFor();
        const poster = page.getByRole("img", { name: "成片封面", exact: true });
        await poster.waitFor();
        await page.waitForFunction(() => document.querySelector<HTMLImageElement>('img[alt="成片封面"]')?.naturalWidth === 1);
        expect(await page.getByRole("table", { name: "画布对话列表", exact: true }).count()).toBe(0);
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1680);
            expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(1050);
            const contrast = await page.evaluate(() => {
                const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
                const ctx = canvas.getContext("2d")!;
                const luminance = (color: string) => {
                    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
                    const data = ctx.getImageData(0, 0, 1, 1).data;
                    const rgb = Array.from(data).slice(0, 3).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
                    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
                };
                return Array.from(document.querySelectorAll(".folder-flow-metrics dt, .folder-flow-metrics dd, .codex-control-status, .folder-flow-error-link, .codex-control-table thead th, .canvas-monitor-badge, .canvas-overview-counts span, .canvas-monitor-step > span")).map(el => {
                    let bg: Element | null = el;
                    while (bg && getComputedStyle(bg).backgroundColor === "rgba(0, 0, 0, 0)") bg = bg.parentElement;
                    const foreground = luminance(getComputedStyle(el).color), background = luminance(bg ? getComputedStyle(bg).backgroundColor : "white");
                    return { text: el.textContent, ratio: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) };
                });
            });
            expect(contrast.filter(value => value.ratio < 4.5)).toEqual([]);
            const card = await page.locator(".folder-flow-result").first().boundingBox();
            expect(card!.width).toBeLessThan(400);
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/control-dashboard-${dark ? "dark" : "light"}.png` });
        }
        await page.getByRole("tab", { name: /^异常/ }).click();
        await page.getByRole("tabpanel", { name: "异常", exact: true }).getByText("原视频下载中断", { exact: true }).waitFor();
        await page.getByRole("checkbox", { name: "只看异常", exact: true }).check();
        await page.waitForResponse(response => response.url().includes("/folder-flows/dashboard") && new URL(response.url()).searchParams.get("onlyErrors") === "true");
        expect(state.dashboardQueries.at(-1)!.get("kind")).toBe("errors");
        await page.getByRole("searchbox", { name: "搜索制作文件夹或视频", exact: true }).fill("不存在");
        await page.getByText("没有符合条件的制作记录。", { exact: true }).waitFor();
        expect(state.dashboardQueries.at(-1)!.get("q")).toBe("不存在");
        expect(state.dashboardQueries.at(-1)!.get("offset")).toBe("0");
        state.flowReadError = true;
        await page.getByRole("searchbox", { name: "搜索制作文件夹或视频", exact: true }).fill("再次查询");
        await page.getByText("制作记录暂不可读取", { exact: true }).waitFor();
        expect(await page.getByText("暂无异常记录。", { exact: true }).count()).toBe(0);
        expect(state.stops).toBe(0); expect(state.sends).toEqual([]); expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

test("workflow pause does not stop media or chat, and drawer fits narrow windows",async()=>{
    const page=await browser.newPage({viewport:{width:420,height:800}});
    try{
        const state=await open(page,{workflow:true,busy:true});
        await page.getByRole("button",{name:"暂停后续",exact:true}).click();
        await page.getByRole("button",{name:"继续队列",exact:true}).waitFor();
        expect(state.flowActions).toContainEqual({id:"flow-1",action:"pause"});expect(state.stops).toBe(0);
        await page.getByRole("button",{name:"制作记录",exact:true}).click();
        await page.getByRole("button",{name:"全部记录",exact:true}).click();
        await page.getByText("案件领域 · 第 1 轮 · 第 1 条",{exact:true}).waitFor();
        for(const dark of [false,true]){
            await page.evaluate(value=>document.documentElement.classList.toggle("dark",value),dark);
            const box=await page.getByRole("dialog").last().boundingBox();
            expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(420);
            expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
            await page.screenshot({path:import.meta.dir+`/../../.local/cache/folder-flow-narrow-${dark?"dark":"light"}.png`});
        }
        await page.getByRole("button",{name:"查看成片",exact:true}).click();
        await page.getByText("成片暂时无法播放，请进入画布检查资源",{exact:true}).waitFor();
        expect(state.errors).toEqual([]);
    }finally{await page.close();}
});


test("two real canvas windows page, filter folders, and preserve the original coordinates", async () => {
    const page=await browser.newPage({viewport:{width:1920,height:1080}});
    try {
        const state=await open(page,{count:23});
        await page.locator('[data-node-id="id-1-image"]').waitFor();
        expect(await page.locator(".canvas-monitor-card").count()).toBe(2);
        expect(state.canvasReads.length).toBe(2);
        expect(await page.locator('[data-node-id="id-0-image"]').getAttribute("transform")).toBe("translate(400 40)");
        expect(await page.locator('[data-connection-id="id-0-edge"]').count()).toBe(1);
        const boxes=await page.locator(".canvas-monitor-card").evaluateAll(items=>items.map(el=>({x:el.getBoundingClientRect().x,y:el.getBoundingClientRect().y})));
        expect(new Set(boxes.map(box=>box.x)).size).toBe(2); expect(new Set(boxes.map(box=>box.y)).size).toBe(1);
        await page.getByRole("button",{name:"下一页",exact:true}).click();
        await page.locator('[data-node-id="id-2-image"]').waitFor();
        expect(await page.locator('[data-node-id="id-0-image"]').count()).toBe(0);
        await page.getByRole("combobox",{name:"按文件夹分类",exact:true}).click();
        await page.locator(".ant-select-item-option").getByText("案件分类",{exact:true}).click();
        await page.locator('[data-node-id="id-0-image"]').waitFor();
        expect(state.folderQueries.at(-1)).toBe("category");
        expect(await page.locator('[data-node-id="id-1-image"]').count()).toBe(0);
        await page.getByRole("button",{name:"新建文件夹",exact:true}).click();
        await page.getByRole("textbox",{name:"文件夹名称",exact:true}).fill("新领域");
        await page.getByRole("button",{name:/^创\s*建$/}).click();
        await page.getByRole("dialog",{name:"新建文件夹",exact:true}).waitFor({state:"hidden"});
        expect(state.folderWrites).toEqual(["新领域"]);
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally {await page.close();}
});

test("preview revisions refresh actual content; one failed preview leaves the other available", async()=>{
    const page=await browser.newPage({viewport:{width:1920,height:1080}});
    try {
        const state=await open(page,{count:8});
        await page.locator('[data-node-id="id-1-text"]').waitFor();
        const reads=state.canvasReads.length;
        await page.waitForResponse(response=>response.url().includes("/codex/canvases"));
        expect(state.canvasReads.length).toBe(reads);
        state.revision=2; state.previewError="id-1";
        await page.locator('[data-node-id="id-0-text"]').getByText("真实内容-2",{exact:true}).waitFor();
        await page.getByText("此画布内容读取失败",{exact:true}).waitFor();
        expect(await page.locator(".canvas-monitor-card").count()).toBe(2);
        expect(await page.locator('[data-node-id="id-0-image"]').count()).toBe(1);
        for(const dark of [false,true]) {
            await page.evaluate(value=>document.documentElement.classList.toggle("dark",value),dark);
            await page.screenshot({path:import.meta.dir+`/../../.local/cache/canvas-two-real-${dark?"dark":"light"}.png`});
        }
        state.previewError=""; await page.getByRole("button",{name:"重试预览",exact:true}).click();
        await page.getByText("此画布内容读取失败",{exact:true}).waitFor({state:"hidden"});
        expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally {await page.close();}
}, 20000);

test("conversation resizes without losing drafts, persists width, and vertical previews use available space with a bottom edge", async () => {
    const page = await browser.newPage({ viewport: { width: 2560, height: 1377 } });
    try {
        await page.addInitScript(() => { if (!localStorage.getItem("codex-control-chat-width:user:guest")) localStorage.setItem("codex-control-chat-width:user:guest", "600"); });
        const state = await open(page);
        await page.locator('[data-node-id="a-text"]').waitFor();
        const splitter = page.getByRole("separator", { name: "调整对话区宽度", exact: true });
        const input = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await input.fill("调整宽度时保留的草稿");
        expect(await splitter.getAttribute("aria-valuenow")).toBe("480");
        const grip = (await splitter.boundingBox())!;
        await page.mouse.move(grip.x + grip.width / 2, grip.y + 70); await page.mouse.down();
        await page.mouse.move(grip.x + grip.width / 2 - 160, grip.y + 70); await page.mouse.up();
        expect(await splitter.getAttribute("aria-valuenow")).toBe("640");
        await splitter.press("ArrowRight");
        expect(await splitter.getAttribute("aria-valuenow")).toBe("620");
        expect(await input.inputValue()).toBe("调整宽度时保留的草稿");
        await page.reload(); await page.getByText("全局完整记录", { exact: true }).waitFor();
        expect(await splitter.getAttribute("aria-valuenow")).toBe("620");
        await splitter.press("End"); await splitter.press("ArrowLeft");
        expect(await splitter.getAttribute("aria-valuenow")).toBe(await splitter.getAttribute("aria-valuemax"));
        await splitter.press("Home"); await splitter.press("ArrowRight");
        expect(await splitter.getAttribute("aria-valuenow")).toBe("420");
        await splitter.dblclick();
        expect(await splitter.getAttribute("aria-valuenow")).toBe("480");
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            const frame = (await page.locator(".codex-control-layout").boundingBox())!;
            expect(frame.y + frame.height).toBeLessThanOrEqual(1377 - 24);
            const card = (await page.locator(".canvas-monitor-card").first().boundingBox())!;
            expect(card.height).toBeGreaterThan(card.width); expect(frame.y + frame.height - card.y - card.height).toBeLessThan(80);
            expect((await page.locator(".codex-control-conversation").boundingBox())!.width).toBe(480);
            expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(1377);
        }
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

async function requestDeletion(page: Page, title: string) {
    await page.getByRole("button", { name: `${title} 更多操作`, exact: true }).click();
    await page.getByRole("menuitem", { name: "删除画布", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "删除画布？", exact: true });
    await dialog.getByText(`将删除画布“${title}”，里面的节点和连线也会一起移除。`, { exact: true }).waitFor();
    return dialog;
}

test("canvas card deletion confirms the named target, cancels safely, and submits once while pending", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    let release = () => {};
    const deleteGate = new Promise<void>(resolve => { release = resolve; });
    let onDelete = () => {};
    const request = new Promise<void>(resolve => { onDelete = resolve; });
    try {
        const state = await open(page, { deleteGate, onDelete });
        await chooseCanvas(page, "案件画布");
        let dialog = await requestDeletion(page, "职场画布");
        expect(state.deleteRequests).toEqual([]);
        await dialog.getByRole("button", { name: /^取\s*消$/ }).click();
        await dialog.waitFor({ state: "hidden" });
        expect(state.deleteRequests).toEqual([]);
        expect(await page.getByRole("article", { name: "职场画布 画布窗口", exact: true }).count()).toBe(1);

        dialog = await requestDeletion(page, "职场画布");
        for (const dark of [false, true]) {
            await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
            await page.screenshot({ path: import.meta.dir + `/../../.local/cache/canvas-delete-${dark ? "dark" : "light"}.png` });
        }
        await dialog.getByRole("button", { name: /^删\s*除$/ }).evaluate((button: HTMLButtonElement) => {
            button.click(); button.click();
        });
        await request;
        expect(state.deleteRequests).toEqual(["b"]);
        expect(await dialog.getByRole("button", { name: /^取\s*消$/ }).isDisabled()).toBe(true);
        expect(state.deleted).toEqual([]);
        release();
        await dialog.waitFor({ state: "hidden" });
        await page.getByText("1 个画布", { exact: true }).waitFor();
        expect(state.deleted).toEqual(["b"]);
        expect(await page.getByRole("article", { name: "职场画布 画布窗口", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "选择消息接收画布", exact: true }).textContent()).toContain("案件画布");
        await page.getByRole("button", { name: "选择消息接收画布", exact: true }).click();
        const picker = page.getByRole("region", { name: "选择画布对话", exact: true });
        await picker.getByRole("button", { name: "进入 案件画布 的画布对话", exact: true }).waitFor();
        expect(await picker.getByRole("button", { name: "进入 职场画布 的画布对话", exact: true }).count()).toBe(0);
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally { release(); await page.close(); }
});

test("failed deletion preserves the canvas and its conversation; a successful retry returns to the saved global draft", async () => {
    const page = await browser.newPage();
    try {
        const state = await open(page);
        const composer = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await composer.fill("保留全局草稿");
        await chooseCanvas(page, "案件画布");
        await page.getByText("画布最早一条", { exact: true }).waitFor();
        await composer.fill("当前画布草稿");
        state.deleteError = true;
        const dialog = await requestDeletion(page, "案件画布");
        await dialog.getByRole("button", { name: /^删\s*除$/ }).click();
        await dialog.getByRole("alert").getByText("画布删除失败，请稍后重试", { exact: true }).waitFor();
        expect(state.deleteRequests).toEqual(["a"]);
        expect(state.deleted).toEqual([]);
        expect(await page.getByRole("article", { name: "案件画布 画布窗口", exact: true }).count()).toBe(1);
        expect(await composer.inputValue()).toBe("当前画布草稿");
        expect(await page.getByRole("button", { name: "选择消息接收画布", exact: true }).textContent()).toContain("案件画布");

        state.deleteError = false;
        await dialog.getByRole("button", { name: /^删\s*除$/ }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByText("全局完整记录", { exact: true }).waitFor();
        await page.getByText("1 个画布", { exact: true }).waitFor();
        expect(state.deleteRequests).toEqual(["a", "a"]);
        expect(state.deleted).toEqual(["a"]);
        expect(await composer.inputValue()).toBe("保留全局草稿");
        expect(await page.getByRole("article", { name: "职场画布 画布窗口", exact: true }).count()).toBe(1);
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});

test("deleting the only canvas on the last page returns to the previous populated page", async () => {
    const page = await browser.newPage();
    try {
        const state = await open(page, { count: 3 });
        await page.getByRole("button", { name: "下一页", exact: true }).click();
        const dialog = await requestDeletion(page, "画布3");
        await dialog.getByRole("button", { name: /^删\s*除$/ }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByRole("article", { name: "画布1 画布窗口", exact: true }).waitFor();
        await page.getByRole("article", { name: "画布2 画布窗口", exact: true }).waitFor();
        expect(state.deleted).toEqual(["id-2"]);
        expect(await page.locator(".canvas-monitor-card").count()).toBe(2);
        expect(await page.getByText("还没有保存的画布，请先在项目中创建。", { exact: true }).count()).toBe(0);
        expect(state.queries.at(-1)?.page).toBe(1);
        expect(state.sends).toEqual([]); expect(state.stops).toBe(0); expect(state.errors).toEqual([]);
    } finally { await page.close(); }
});
