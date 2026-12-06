import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import type { ManagerCatalog } from "../src/services/api/skills-manager";
import type { ChatSchedule, CodexSession, CodexStatus } from "../src/services/api/codex-chat";

let browser: Browser;
let script: string;
let css: string;
const catalog: ManagerCatalog = {
    root: "central",
    skills: [
        { slug: "shots", name: "分镜设计", description: "镜头语言", installed: true },
        { slug: "assets", name: "角色设计", description: "人物形象", installed: false },
        { slug: "broken", name: "不可用技能", description: "读取失败", installed: false, error: "技能文件不可读取" },
    ],
    directories: [
        { id: "root", path: ["漫剧"], slugs: ["shots"], order: 0 },
        { id: "shots", path: ["漫剧", "导演"], slugs: ["shots"], order: 1 },
        { id: "assets", path: ["资产"], slugs: ["assets"], order: 2 },
    ],
};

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
    css = (await Promise.all(build.outputs.filter(output=>output.path.endsWith(".css")).map(output=>output.text()))).join("\n");
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
}, 30_000);

afterAll(async () => { await browser?.close(); });

async function openPanel(page: Page, options:{session?:Partial<CodexSession>;sessions?:Record<string,CodexSession>;status?:Partial<CodexStatus>;echoModel?:boolean;steerFailure?:boolean;messageGate?:Promise<void>}={}) {
    page.setDefaultTimeout(5_000);
    const messages: Record<string,unknown>[] = [];
    const steers: Record<string,unknown>[] = [];
    const uploads: string[]=[];
    const goals:Record<string,unknown>[]=[];
    const schedules:ChatSchedule[]=[];
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const session:CodexSession = { messages: [], skills: [], busy: false, approvals: [],access:"full",...options.session };
    const ok = (data: unknown) => ({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
    await page.route("https://codex-skills.test/**", async route => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/harness.js") return route.fulfill({ contentType: "application/javascript", body: script });
        if (path === "/harness.css") return route.fulfill({contentType:"text/css",body:css});
        if (/^\/api\/(codex|workbuddy)\/status$/.test(path)) return route.fulfill(ok({ ready: true, executable: "local", defaultModel:"local-config", models: [{id:"catalog-default",model:"catalog-default",displayName:"catalog-default",isDefault:true},{id:"local-config",model:"local-config",displayName:"local-config",isDefault:false},{id:"picked-model",model:"picked-model",displayName:"picked-model",isDefault:false}],...options.status }));
        if (/^\/api\/(codex|workbuddy)\/session$/.test(path)) return route.fulfill(ok(options.sessions?.[new URL(route.request().url()).searchParams.get("scope")??"workspace"]??session));
        if (path === "/api/skills/manager") return route.fulfill(ok(catalog));
        if (path === "/api/codex/goal") {
            const request=route.request().postDataJSON();goals.push(request);
            if(request.action==="clear"){delete session.goal;session.busy=false;}
            else {
                session.goal={threadId:"native",objective:request.objective||session.goal?.objective||"目标",status:request.action==="pause"?"paused":"active",tokenBudget:request.tokenBudget??null,tokensUsed:0,timeUsedSeconds:0,createdAt:0,updatedAt:0};
                session.busy=request.action!=="pause";
            }
            return route.fulfill(ok(session));
        }
        if (/^\/api\/(codex|workbuddy)\/schedules(?:\/[^/]+)?$/.test(path)) {
            const method=route.request().method();
            if(method==="GET")return route.fulfill(ok(schedules.filter(item=>item.scope===new URL(route.request().url()).searchParams.get("scope"))));
            if(method==="POST"){
                const request=route.request().postDataJSON();const item={...request,id:`schedule-${schedules.length}`,provider:path.split("/")[2],enabled:true,nextRunAt:request.runAt,lastStatus:"",lastError:"",lastRunAt:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
                schedules.push(item);return route.fulfill(ok(item));
            }
            const index=schedules.findIndex(item=>item.id===path.split("/").at(-1));
            if(method==="PATCH"&&index>=0)schedules[index].enabled=route.request().postDataJSON().enabled;
            if(method==="DELETE"&&index>=0)schedules.splice(index,1);
            return route.fulfill(ok({}));
        }
        if (/^\/api\/(codex|workbuddy)\/message$/.test(path)) { const message=route.request().postDataJSON();messages.push({...message,provider:path.split("/")[2]});await options.messageGate;if(options.echoModel){session.model=message.model;session.reasoningEffort=message.reasoningEffort;}return route.fulfill(ok(session)); }
        if (path === "/api/codex/steer") { steers.push(route.request().postDataJSON());return options.steerFailure?route.fulfill({status:400,...ok({}),body:JSON.stringify({code:400,msg:"当前回复已结束，请重新发送"})}):route.fulfill(ok(session)); }
        if (/^\/api\/(codex|workbuddy)\/image$/.test(path)) {
            if(route.request().method()==="POST"){uploads.push(route.request().postData()??"");return route.fulfill(ok({id:"screenshot.png",name:"截图.png"}));}
            return route.fulfill({contentType:"image/png",body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=","base64")});
        }
        return route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>' });
    });
    await page.goto("https://codex-skills.test/");
    await page.getByRole("button", { name: "新对话", exact: true }).waitFor();
    await page.getByText("已连接本机 Codex", { exact: false }).waitFor();
    return { messages, steers,uploads, goals,schedules,errors,session };
}

test("model picker sends the effective local default and applies selected model and effort",async()=>{
    const page=await browser.newPage();
    try{
        const efforts=[{reasoningEffort:"medium",description:"Medium"},{reasoningEffort:"xhigh",description:"Extra high"}];
        const state=await openPanel(page,{echoModel:true,status:{defaultReasoningEffort:"xhigh",models:[
            {id:"catalog-default",model:"catalog-default",displayName:"catalog-default",isDefault:true},
            {id:"local-config",model:"local-config",displayName:"local-config",isDefault:false,defaultReasoningEffort:"medium",supportedReasoningEfforts:efforts},
            {id:"picked-model",model:"picked-model",displayName:"picked-model",isDefault:false,defaultReasoningEffort:"medium",supportedReasoningEfforts:efforts},
        ]}});
        await page.getByTitle("本机默认：local-config · 极高",{exact:true}).waitFor();
        const send=async(text:string)=>{
            const composer=page.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true});
            await composer.fill(text);
            const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/codex/message");
            await composer.press("Enter");await response;
            await page.waitForFunction(()=>document.querySelector("textarea")?.value==="");
        };
        await send("默认配置");
        expect(state.messages[0]).toMatchObject({model:"local-config",reasoningEffort:"xhigh"});
        await page.getByTitle("当前会话：local-config · 极高",{exact:true}).waitFor();
        const model=page.getByRole("combobox",{name:"Codex 模型",exact:true});
        await model.click();await model.fill("picked-model");await model.press("ArrowDown");await model.press("Enter");
        const effort=page.getByRole("combobox",{name:"Codex 推理强度",exact:true});
        await effort.click();await effort.press("ArrowUp");await effort.press("Enter");
        await send("使用所选配置");
        expect(state.messages[1]).toMatchObject({model:"picked-model",reasoningEffort:"medium"});
        await page.getByTitle("当前会话：picked-model · 中",{exact:true}).waitFor();
        await page.reload();
        await page.getByTitle("当前会话：picked-model · 中",{exact:true}).waitFor();
        await send("继续对话");
        expect(state.messages[2]).toMatchObject({model:"picked-model",reasoningEffort:"medium"});
        expect(state.errors).toEqual([]);
    }finally{await page.close();}
},30_000);

test("saved session model remains selectable when absent from the catalog",async()=>{
    const page=await browser.newPage();
    try{
        const state=await openPanel(page,{session:{model:"saved-model",reasoningEffort:"xhigh"}});
        await page.getByTitle("当前会话：saved-model · 极高",{exact:true}).waitFor();
        const composer=page.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true});
        await composer.fill("继续原模型");
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/codex/message");
        await composer.press("Enter");await response;
        expect(state.messages[0]).toMatchObject({model:"saved-model",reasoningEffort:"xhigh"});
        expect(state.errors).toEqual([]);
    }finally{await page.close();}
},30_000);

test("search reaches every directory and clearing restores the current folder and selection", async () => {
    const page = await browser.newPage();
    try {
        const { errors } = await openPanel(page);
        await page.getByRole("button", { name: "添加和任务", exact: true }).click();
        await page.getByRole("menuitem", { name: "选择技能", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: /漫剧/ }).click();
        await dialog.getByRole("button", { name: /导演/ }).click();
        await dialog.getByRole("checkbox", { name: "选择 分镜设计", exact: true }).waitFor();
        const search = dialog.getByRole("searchbox", { name: "搜索全部技能", exact: true });
        await search.fill("角色");
        await dialog.getByRole("checkbox", { name: "选择 角色设计", exact: true }).check();
        await dialog.getByRole("button", { name: "角色设计", exact: true }).click();
        await page.getByText("资产", { exact: true }).waitFor();
        await search.click();
        expect(await dialog.getByRole("checkbox").count()).toBe(1);
        await search.fill("不存在的技能");
        await dialog.getByText("没有找到匹配的技能", { exact: true }).waitFor();
        await search.fill("");
        await dialog.getByRole("checkbox", { name: "选择 分镜设计", exact: true }).waitFor();
        expect(await dialog.getByRole("checkbox").count()).toBe(1);
        await search.fill("角色");
        expect(await dialog.getByRole("checkbox", { name: "选择 角色设计", exact: true }).isChecked()).toBe(true);
        await search.fill("不可用");
        expect(await dialog.getByRole("checkbox", { name: "选择 不可用技能", exact: true }).isDisabled()).toBe(true);
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30_000);

test("standalone slash command opens the picker, focuses search and sends selected skill IDs with the next message", async () => {
    const page = await browser.newPage();
    try {
        const { messages, errors } = await openPanel(page);
        const composer = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await composer.fill("/技能");
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        const search = dialog.getByRole("searchbox", { name: "搜索全部技能", exact: true });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索全部技能");
        expect(await composer.inputValue()).toBe("");
        expect(messages).toHaveLength(0);
        await search.fill("镜头语言");
        await dialog.getByRole("checkbox", { name: "选择 分镜设计", exact: true }).check();
        await dialog.getByRole("button", { name: "使用所选技能", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "发送给 Codex 的消息");
        await composer.fill("帮我画分镜");
        await composer.press("Shift+Enter");
        expect(await composer.inputValue()).toBe("帮我画分镜\n");
        const sent = page.waitForResponse(response => new URL(response.url()).pathname === "/api/codex/message");
        await composer.press("Enter");
        await sent;
        expect(messages).toEqual([{ provider:"codex",scope: "workspace", text: "帮我画分镜\n", model: "local-config", skills: ["shots"], access: "full" }]);
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30_000);

test("busy Codex accepts supplemental instructions and keeps a failed supplemental draft",async()=>{
    for(const fail of [false,true]){
        const page=await browser.newPage();
        try{
            const state=await openPanel(page,{session:{busy:true,canSteer:true,messages:[{role:"user",text:"原指令"},{role:"assistant",text:"正在回复"}]},steerFailure:fail});
            const composer=page.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true});
            expect(await composer.isEnabled()).toBe(true);
            await composer.fill("改成短篇");
            const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/codex/steer");
            await page.getByRole("button",{name:"补充指令",exact:true}).click();await response;
            await page.waitForFunction(expected=>document.querySelector("textarea")?.value===expected,fail?"改成短篇":"");
            expect(state.steers).toEqual([{scope:"workspace",text:"改成短篇",images:[]}]);
            expect(state.messages).toHaveLength(0);expect(state.errors).toEqual([]);
        }finally{await page.close();}
    }
},30_000);

test("pasted screenshot and default full access are sent with the message",async()=>{
    const page=await browser.newPage();
    try{
        const state=await openPanel(page);
        const composer=page.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true});
        await composer.evaluate(element=>{const data=new DataTransfer();data.items.add(new File([new Uint8Array([1,2,3])],"截图.png",{type:"image/png"}));element.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));});
        await page.getByRole("img",{name:"截图.png",exact:true}).waitFor();
        await composer.fill("按图修改");
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/codex/message");
        await composer.press("Enter");await response;
        expect(state.uploads).toHaveLength(1);
        expect(state.messages[0]).toMatchObject({access:"full",images:["screenshot.png"],text:"按图修改"});expect(state.errors).toEqual([]);
    }finally{await page.close();}
},30_000);

test("switching provider during send preserves the new provider draft",async()=>{
    const page=await browser.newPage();let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    try{
        const state=await openPanel(page,{messageGate:gate});
        const composer=page.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true});
        await composer.fill("旧对话");
        const request=page.waitForRequest(r=>new URL(r.url()).pathname==="/api/codex/message");
        await composer.press("Enter");await request;
        await page.getByRole("button",{name:"切换提供方",exact:true}).click();
        const next=page.getByRole("textbox",{name:"发送给 WorkBuddy 的消息",exact:true});
        await page.getByText("已连接本机 WorkBuddy",{exact:false}).waitFor();
        await next.fill("新对话草稿");
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/codex/message");release();await response;
        expect(await next.inputValue()).toBe("新对话草稿");
        const sent=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/workbuddy/message");await next.press("Enter");await sent;
        expect(state.messages[1]).toMatchObject({provider:"workbuddy",text:"新对话草稿"});expect(state.errors).toEqual([]);
    }finally{release();await page.close();}
},30_000);

test("switching project scopes keeps running conversations and their replies separate",async()=>{
    const page=await browser.newPage();
    try{
        const sessions:Record<string,CodexSession>={
            workspace:{messages:[{role:"user",text:"处理项目甲"},{role:"assistant",text:"项目甲执行中"}],skills:[],approvals:[],busy:true,canSteer:true,access:"full"},
            "canvas-b":{messages:[{role:"user",text:"处理项目乙"},{role:"assistant",text:"项目乙执行中"}],skills:[],approvals:[],busy:true,canSteer:true,access:"full"},
        };
        const stops:string[]=[];
        page.on("request",request=>{if(new URL(request.url()).pathname.endsWith("/stop"))stops.push(request.url());});
        const {errors}=await openPanel(page,{sessions});
        await page.getByText("项目甲执行中",{exact:true}).waitFor();
        const switchScope=page.getByRole("button",{name:"切换范围",exact:true});
        await switchScope.click();
        await page.getByText("项目乙执行中",{exact:true}).waitFor();
        expect(await page.getByText("项目甲执行中",{exact:true}).count()).toBe(0);
        await page.locator('.chat-progress[data-state="processing"]').waitFor();
        await switchScope.click();
        await page.getByText("项目甲执行中",{exact:true}).waitFor();
        expect(await page.getByText("项目乙执行中",{exact:true}).count()).toBe(0);
        sessions["canvas-b"].busy=false;
        sessions["canvas-b"].messages[1].text="项目乙已完成";
        await switchScope.click();
        await page.getByText("项目乙已完成",{exact:true}).waitFor();
        await page.locator('.chat-progress[data-state="processing"]').waitFor({state:"hidden"});
        expect(stops).toEqual([]);
        expect(errors).toEqual([]);
    }finally{await page.close();}
},30_000);

test("both providers default to full access and still allow choosing read-only",async()=>{
    const page=await browser.newPage();
    try{
        const state=await openPanel(page,{session:{access:undefined}});
        for(const provider of ["codex","workbuddy"]){
            const name=provider==="codex"?"Codex":"WorkBuddy";
            if(provider==="workbuddy"){
                await page.getByRole("button",{name:"切换提供方",exact:true}).click();
                await page.getByText("已连接本机 WorkBuddy",{exact:false}).waitFor();
            }
            const composer=page.getByRole("textbox",{name:`发送给 ${name} 的消息`,exact:true});
            await composer.fill("使用默认权限");
            const send=async()=>{
                const response=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/${provider}/message`);
                await composer.press("Enter");await response;
                await page.waitForFunction(()=>document.querySelector("textarea")?.value==="");
            };
            await send();
            expect(state.messages.at(-1)).toMatchObject({provider,access:"full"});
            const access=page.getByRole("combobox",{name:`${name} 访问权限`,exact:true});
            await access.click();await access.press("ArrowUp");await access.press("Enter");
            await composer.fill("只读检查");await send();
            expect(state.messages.at(-1)).toMatchObject({provider,access:"read-only"});
        }
        expect(state.errors).toEqual([]);
    }finally{await page.close();}
},30_000);

test("user and assistant colors differ in both themes with readable text",async()=>{
    const page=await browser.newPage();
    try{
        await openPanel(page,{session:{messages:[{role:"user",text:"我的需求"},{role:"assistant",text:"助手回复"}]}});
        for(const dark of [false,true]){
            await page.evaluate(value=>document.documentElement.classList.toggle("dark",value),dark);
            const colors=await page.locator("article.chat-message").evaluateAll(elements=>elements.map(element=>{
                const context=document.createElement("canvas").getContext("2d")!;
                const style=getComputedStyle(element);
                const rgb=(color:string)=>{context.fillStyle=color;context.fillRect(0,0,1,1);return Array.from(context.getImageData(0,0,1,1).data).slice(0,3);};
                const luminance=(v:number[])=>v.map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0);
                const bg=rgb(style.backgroundColor),fg=rgb(style.color);const a=luminance(bg),b=luminance(fg);
                return {bg,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
            }));
            expect(colors[0].bg).not.toEqual(colors[1].bg);for(const color of colors)expect(color.contrast).toBeGreaterThanOrEqual(4.5);
        }
    }finally{await page.close();}
},30_000);

test("composer keeps one compact bottom toolbar and exposes actions in its menu",async()=>{
    const page=await browser.newPage({viewport:{width:400,height:700}});
    try{
        await openPanel(page,{status:{defaultReasoningEffort:"xhigh",models:[{id:"local-config",model:"local-config",displayName:"local-config",isDefault:true,supportedReasoningEfforts:[{reasoningEffort:"xhigh",description:"Extra high"}]}]}});
        const composer=page.getByRole("group",{name:"消息输入区",exact:true});
        for(const width of [400,760]){
            await page.setViewportSize({width,height:700});
            const text=await composer.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true}).boundingBox();
            const boxes=[];
            for(const control of [composer.getByRole("button",{name:"添加和任务",exact:true}),composer.getByRole("combobox",{name:"Codex 模型",exact:true}),composer.getByRole("combobox",{name:"Codex 推理强度",exact:true}),composer.getByRole("combobox",{name:"Codex 访问权限",exact:true}),composer.getByRole("button",{name:"发送",exact:true})]){
                const box=await control.boundingBox();expect(box).not.toBeNull();boxes.push(box!);
                expect(box!.y).toBeGreaterThanOrEqual(text!.y+text!.height);
                expect(box!.height).toBeLessThanOrEqual(30);
                expect(box!.x+box!.width).toBeLessThanOrEqual(width);
            }
            for(const box of boxes)expect(Math.abs((box.y+box.height/2)-(boxes[0].y+boxes[0].height/2))).toBeLessThan(3);
            expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
            await composer.getByRole("button",{name:"添加和任务",exact:true}).click();
            for(const name of ["选择技能","添加图片","目标任务","定时任务"])expect(await page.getByRole("menuitem",{name,exact:true}).isVisible()).toBe(true);
            await page.keyboard.press("Escape");
            if(process.env.BEEFTV_CHAT_LAYOUT_SCREENSHOTS)await page.screenshot({path:`${process.env.BEEFTV_CHAT_LAYOUT_SCREENSHOTS}/chat-composer-${width}.png`,fullPage:true});
        }
    }finally{await page.close();}
},30_000);

test("IME confirmation opens the picker only after composition ends and normal prose stays unchanged", async () => {
    const page = await browser.newPage();
    try {
        const { messages, errors } = await openPanel(page);
        const composer = page.getByRole("textbox", { name: "发送给 Codex 的消息", exact: true });
        await composer.focus();
        await composer.dispatchEvent("compositionstart");
        await composer.fill("/技能");
        expect(await page.getByRole("dialog").count()).toBe(0);
        await composer.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
        expect(messages).toHaveLength(0);
        await composer.dispatchEvent("compositionend", { data: "技能" });
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "发送给 Codex 的消息");
        await composer.fill("解释一下 /技能 的用法");
        expect(await page.getByRole("dialog").count()).toBe(0);
        expect(await composer.inputValue()).toBe("解释一下 /技能 的用法");
        expect(messages).toHaveLength(0);
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30_000);

test("goal command opens a native goal editor and controls pause, resume and clear",async()=>{
    const page=await browser.newPage();
    try{
        const state=await openPanel(page);
        const composer=page.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true});
        await composer.fill("/goal 完成当前画布的角色整理");await composer.press("Enter");
        const dialog=page.getByRole("dialog",{name:"目标任务",exact:true});await dialog.waitFor();
        expect(await dialog.getByRole("textbox",{name:"任务目标",exact:true}).inputValue()).toBe("完成当前画布的角色整理");
        await dialog.getByRole("spinbutton",{name:"目标 Token 额度（可选）",exact:true}).fill("10000");
        await dialog.getByRole("button",{name:"开始执行",exact:true}).click();
        await page.getByText("持续执行中",{exact:true}).waitFor();
        expect(state.goals[0]).toMatchObject({scope:"workspace",action:"set",objective:"完成当前画布的角色整理",tokenBudget:10000,model:"local-config",access:"full",skills:[]});
        await page.getByRole("button",{name:"暂停目标",exact:true}).click();await page.getByRole("button",{name:"继续目标",exact:true}).waitFor();
        await page.getByRole("button",{name:"继续目标",exact:true}).click();await page.getByText("持续执行中",{exact:true}).waitFor();
        await page.getByRole("button",{name:"清除目标",exact:true}).click();await page.getByLabel("当前目标任务",{exact:true}).waitFor({state:"hidden"});
        expect(state.goals.map(item=>item.action)).toEqual(["set","pause","resume","clear"]);
        expect(state.messages).toHaveLength(0);expect(state.errors).toEqual([]);
    }finally{await page.close();}
},30_000);

test("schedules save single and repeating runs with current settings and support pause and remove",async()=>{
    const page=await browser.newPage({viewport:{width:400,height:780}});
    try{
        const state=await openPanel(page);
        await page.getByRole("textbox",{name:"发送给 Codex 的消息",exact:true}).fill("/定时");
        const dialog=page.getByRole("dialog",{name:"定时任务",exact:true});await dialog.waitFor();
        await dialog.getByRole("button",{name:"新建定时任务",exact:true}).click();
        await dialog.getByRole("textbox",{name:"任务名称",exact:true}).fill("整理画布");
        const prompt=dialog.getByRole("textbox",{name:"执行指令",exact:true});
        await prompt.fill("检查画布并整理角色资料x");await prompt.press("End");await prompt.press("Backspace");
        expect(await prompt.inputValue()).toBe("检查画布并整理角色资料");
        await prompt.press("Delete");expect(await dialog.isVisible()).toBe(true);
        await dialog.getByRole("button",{name:"保存定时任务",exact:true}).click();
        const item=dialog.getByRole("article",{name:"整理画布",exact:true});await item.waitFor();
        expect(state.schedules[0]).toMatchObject({scope:"workspace",prompt:"检查画布并整理角色资料",model:"local-config",access:"full",skills:[],intervalMinutes:0,mode:"message"});
        const patched=page.waitForResponse(r=>r.request().method()==="PATCH");
        await item.getByRole("button",{name:"暂停后续",exact:true}).click();await patched;
        expect(state.schedules[0].enabled).toBe(false);
        await item.getByRole("button",{name:"启用",exact:true}).waitFor();
        expect(state.schedules[0].enabled).toBe(false);
        await item.getByRole("button",{name:"启用",exact:true}).click();await item.getByRole("button",{name:"暂停后续",exact:true}).waitFor();
        await dialog.getByRole("button",{name:"新建定时任务",exact:true}).click();
        await dialog.getByRole("textbox",{name:"任务名称",exact:true}).fill("每小时检查");await dialog.getByRole("textbox",{name:"执行指令",exact:true}).fill("检查任务结果");
        const repeat=dialog.getByRole("combobox",{name:"重复方式",exact:true});await repeat.click();await repeat.press("ArrowDown");await repeat.press("Enter");
        await dialog.getByRole("spinbutton",{name:"间隔（分钟）",exact:true}).fill("30");
        await dialog.getByRole("button",{name:"保存定时任务",exact:true}).click();await dialog.getByRole("article",{name:"每小时检查",exact:true}).waitFor();
        expect(state.schedules[1].intervalMinutes).toBe(30);
        await item.getByRole("button",{name:"移除定时",exact:true}).click();await item.waitFor({state:"hidden"});
        expect(state.schedules).toHaveLength(1);expect(state.messages).toHaveLength(0);expect(state.errors).toEqual([]);
        expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    }finally{await page.close();}
},30_000);

test("switching projects closes task dialogs and WorkBuddy offers scheduled prompts",async()=>{
    const page=await browser.newPage();
    try{
        const state=await openPanel(page);
        await page.getByRole("button",{name:"添加和任务",exact:true}).click();
        await page.getByRole("menuitem",{name:"目标任务",exact:true}).click();await page.getByRole("dialog",{name:"目标任务",exact:true}).waitFor();
        await page.getByRole("button",{name:"切换范围",exact:true}).evaluate((el:HTMLElement)=>el.click());
        await page.getByRole("dialog").waitFor({state:"hidden"});
        await page.getByRole("button",{name:"切换提供方",exact:true}).click();await page.getByText("已连接本机 WorkBuddy",{exact:false}).waitFor();
        await page.getByRole("button",{name:"添加和任务",exact:true}).click();
        expect(await page.getByRole("menuitem",{name:"目标任务",exact:true}).count()).toBe(0);
        await page.getByRole("menuitem",{name:"定时任务",exact:true}).click();const dialog=page.getByRole("dialog",{name:"定时任务",exact:true});await dialog.waitFor();
        await dialog.getByRole("button",{name:"新建定时任务",exact:true}).click();
        expect(await dialog.getByRole("combobox",{name:"执行方式",exact:true}).count()).toBe(0);
        expect(state.messages).toHaveLength(0);expect(state.errors).toEqual([]);
    }finally{await page.close();}
},30_000);


test("scheduled execution displays its actual settings while retaining the next-message selection",async()=>{
 const page=await browser.newPage();
 try{
  const state=await openPanel(page);
  const model=page.getByRole("combobox",{name:"Codex 模型",exact:true});
  await model.click();await model.fill("picked-model");await model.press("ArrowDown");await model.press("Enter");
  Object.assign(state.session,{busy:true,model:"local-config",reasoningEffort:"xhigh",access:"read-only",skills:["shots"]});
  await page.getByTitle("当前会话：local-config · 极高",{exact:true}).waitFor();
  expect(await model.locator("xpath=ancestor::*[contains(@class,'ant-select')][1]").innerText()).toContain("local-config");
  await page.locator(".chat-selected-skills").getByText("分镜设计",{exact:true}).waitFor();
  expect(await page.getByRole("combobox",{name:"Codex 访问权限",exact:true}).locator("xpath=ancestor::*[contains(@class,'ant-select')][1]").innerText()).toContain("只读访问");
  state.session.busy=false;
  await page.locator(".chat-selected-skills").waitFor({state:"hidden"});
  expect(await model.locator("xpath=ancestor::*[contains(@class,'ant-select')][1]").innerText()).toContain("picked-model");
  expect(state.errors).toEqual([]);
 }finally{await page.close();}
},30_000);
