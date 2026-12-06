import { afterAll, beforeAll } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import type { ChatDispatchReceipt, CodexSession } from "../../src/services/api/codex-chat";
import type { FolderFlowItem,FolderFlowSummary, FlowDashboard } from "../../src/services/api/folder-flows";

export let browser: Browser;
let script: string;
let css: string;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/codex-control-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [{ name: "alias", setup(builder) { builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../../src/" + args.path.slice(2), import.meta.dir) })); } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    css = (await Promise.all(build.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text()))).join("\n");
    const product = await postcss([tailwind({ base: import.meta.dir + "/../.." })]).process('@import "./globals.css";\n@import "./workspace-product.css";', { from: import.meta.dir + "/../../src/styles/control-test.css" });
    css = product.css + "\n" + css;
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
}, 90_000);
afterAll(async () => { await browser?.close(); });

const ok = (data: unknown) => ({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
const fail = (msg: string) => ({ status: 503, contentType: "application/json", body: JSON.stringify({ code: 503, msg }) });
export const receipt: ChatDispatchReceipt = { id: "op-1", canvasId: "a", canvasTitle: "案件画布", conversationId: "original", sourceConversationId: "global", action: "send", text: "原始派发指令", messageIndex: 0, state: "sent", createdAt: "2026-11-29T00:00:00Z" };
const session = (text: string): CodexSession => ({ messages: [{ role: "user", text }], model: "picked", access: "full", skills: [], approvals: [], busy: false });
export async function open(page: Page, options: { receipt?: ChatDispatchReceipt; busy?: boolean; count?: number; gate?: Promise<void>; sendGate?:Promise<void>; deleteGate?:Promise<void>; onDelete?:()=>void; returnError?:boolean; workflow?:boolean } = {}) {
    page.setDefaultTimeout(7000);
    const state = { sessions: { workspace: session("全局完整记录"), a: { ...session("画布最早一条"), busy: Boolean(options.busy), canSteer: true }, b: session("另一画布原内容") } as Record<string, CodexSession>,
        sends: [] as Record<string, unknown>[], stops: 0, queries: [] as { q: string; page: number }[], dashboardQueries: [] as URLSearchParams[], reads: [] as string[], errors: [] as string[], listError: false, returnError: Boolean(options.returnError),flowActions:[] as Record<string,unknown>[],flowReadError:false, canvasReads: [] as string[], revision: 1, previewError: "", folderQueries: [] as string[], folders: [{ id: "category", name: "案件分类", createdAt: "2026-11-29", updatedAt: "2026-11-29" }], folderWrites: [] as string[], deleteRequests: [] as string[], deleted: [] as string[], deleteError: false };
    const items:FolderFlowItem[]=Array.from({length:21},(_,i)=>({id:`source-${i}`,canvasId:"a",folderIndex:0,round:i+1,number:1,source:`input/video-${i+1}.mp4`,status:i===0?"failed":i===1?"succeeded":"pending",stage:i===0?"取回视频":i===1?"completed":"pending",taskIds:i<2?[`original-task-${i}`]:[],error:i===0?"原视频下载中断":undefined,review:i===1?"已核对人物和声音":undefined,resultResourceId:i===1?"final-video":undefined}));
    const workflow:FolderFlowSummary={id:"flow-1",name:"领域轮转",status:"running",total:21,completed:1,failed:1,current:[items[0]]};
    if (options.count) for (let index = 0; index < options.count; index++) state.sessions[`id-${index}`] = session(`画布${index + 1}的完整记录`);
    if (options.receipt) state.sessions.workspace.dispatches = [options.receipt];
    state.sessions.a.messages.push(...Array.from({ length: 80 }, (_, i) => ({ role: "assistant", text: `完整返回第${i + 1}段：${"长正文".repeat(20)}` })), { role: "user", text: "最后一条", images: [{ id: "ref.png", name: "角色参考图.png" }] });
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("https://canvas-control.test/**", async route => {
        const url = new URL(route.request().url());
        if (url.pathname === "/harness.js") return route.fulfill({ contentType: "application/javascript", body: script });
        if (url.pathname === "/harness.css") return route.fulfill({ contentType: "text/css", body: css });
        if (url.pathname === "/api/skills/manager") return route.fulfill(ok({ root: "central", skills: [], directories: [] }));
        if (url.pathname === "/api/canvas-folders") {
            if (route.request().method() === "POST") { const body=route.request().postDataJSON(); state.folderWrites.push(body.name); const folder={...body,id:"new-folder",createdAt:"2026-11-29",updatedAt:"2026-11-29"}; state.folders.push(folder); return route.fulfill(ok({folder})); }
            return route.fulfill(ok({folders:state.folders}));
        }
        if (url.pathname.startsWith("/api/canvas-projects/")) {
            const id=url.pathname.split("/").pop()!;
            if (route.request().method() === "DELETE") {
                state.deleteRequests.push(id);
                options.onDelete?.();
                if (options.deleteGate) await options.deleteGate;
                if (state.deleteError) return route.fulfill(fail("画布删除失败，请稍后重试"));
                state.deleted.push(id);
                return route.fulfill(ok({}));
            }
            state.canvasReads.push(id);
            if(state.previewError===id)return route.fulfill(fail("此画布内容读取失败"));
            return route.fulfill(ok({project:{id,title:id,nodes:[{id:`${id}-text`,type:"text",title:"真实脚本",position:{x:0,y:0},width:300,height:300,metadata:{content:`真实内容-${state.revision}`}},{id:`${id}-image`,type:"image",title:"人物参考",position:{x:400,y:40},width:300,height:300,metadata:{content:"https://canvas-control.test/api/codex/image"}}],connections:[{id:`${id}-edge`,fromNodeId:`${id}-text`,toNodeId:`${id}-image`}],revision:state.revision,createdAt:"2026-11-29",updatedAt:"2026-11-29"}}));
        }
        if (url.pathname.startsWith("/api/canvas-folders/") && route.request().method() === "PUT") { const {folder}=route.request().postDataJSON(); state.folderWrites.push(folder.name); state.folders.push(folder); return route.fulfill(ok({folder})); }
        const path = url.pathname.replace("/api/codex/", "");
        if (path === "status") return route.fulfill(ok({ ready: true, executable: "fake", defaultModel: "picked", defaultReasoningEffort: "xhigh", models: [{ id: "picked", model: "picked", displayName: "picked", isDefault: true }] }));
        if (path === "canvases") {
            const q = url.searchParams.get("q") ?? "", n = Number(url.searchParams.get("page")); state.queries.push({ q, page: n });
            if (state.listError) return route.fulfill(fail("画布列表读取失败"));
            const items = options.count ? Array.from({ length: options.count }, (_, i) => ({ canvasId: `id-${i}`, title: `画布${i + 1}`, messageCount: 0, busy: false })) : [
                { canvasId: "a", title: "案件画布", busy: state.sessions.a.busy, progress: state.sessions.a.busy ? "正在处理当前回复" : "", messageCount: state.sessions.a.messages.length },
                { canvasId: "b", title: "职场画布", busy: false, messageCount: 1, error: "图片取回失败" },
            ];
            const folderId=url.searchParams.get("folderId")||"", size=Number(url.searchParams.get("pageSize")||20); state.folderQueries.push(folderId);
            const filtered = items.map((item,index)=>({...item,folderId:index%2===0?"category":undefined,revision:state.revision,updatedAt:"2026-11-29"})).filter(item => !state.deleted.includes(item.canvasId)).filter(item => item.title.includes(q)).filter(item=>!folderId || (folderId==="__unfiled__"?!item.folderId:item.folderId===folderId));
            return route.fulfill(ok({ items: filtered.slice((n - 1) * size, n * size), total: filtered.length, page: n, pageSize: size }));
        }
        if (path === "session") {
            const scope = url.searchParams.get("scope")!;
            if (url.searchParams.has("conversationId")) {
                state.reads.push(url.searchParams.get("conversationId")!);
                if (state.returnError) return route.fulfill(fail("原对话暂不可读取"));
                return route.fulfill(ok({ ...session(""), conversationId: "original", messages: [{ role: "user", text: "原始派发指令", dispatchId: "global/op-1" }, { role: "assistant", text: "原会话的完整返回" }, { role: "user", text: "后续其他指令" }, { role: "assistant", text: "不能串入上一条" }] }));
            }
            if (scope === "a" && options.gate) await options.gate;
            return route.fulfill(ok(state.sessions[scope]));
        }
        if (path === "message" || path === "steer") {
            const data = route.request().postDataJSON(); state.sends.push(data);
            if(options.sendGate) await options.sendGate;
            state.sessions[data.scope] = { ...state.sessions[data.scope], busy: false, messages: [...state.sessions[data.scope].messages, { role: "user", text: data.text }] };
            return route.fulfill(ok(state.sessions[data.scope]));
        }
        if (path === "stop") { state.stops++; return route.fulfill(ok({})); }
        if (path === "schedules") return route.fulfill(ok([]));
        if (path === "history") return route.fulfill(ok({items:[],total:0,page:1,pageSize:20}));
        if (path === "folder-flows/action") {
            const args=route.request().postDataJSON();state.flowActions.push(args);
            if(args.action==="pause")workflow.status="paused";
            if(args.action==="resume")workflow.status="running";
            if(args.action==="continue-item")items.find(item=>item.id===args.itemId)!.status="pending";
            return route.fulfill(ok({id:workflow.id,status:workflow.status}));
        }
        if (path === "folder-flows/dashboard") {
            state.dashboardQueries.push(url.searchParams);
            if (state.flowReadError) return route.fulfill(fail("制作记录暂不可读取"));
            const value: FlowDashboard = { plans: [], planCount: 0, folderCount: 0, total: 0, running: 0, pending: 0, completed: 0, failed: 0, round: 0, rounds: 0, rows: [], rowTotal: 0, entries: [], entryTotal: 0 };
            if (options.workflow) {
                const kind = url.searchParams.get("kind"), q = url.searchParams.get("q") || "";
                const onlyErrors = url.searchParams.get("onlyErrors") === "true";
                value.plans = [{ id: workflow.id, name: workflow.name, status: workflow.status }];
                value.planCount = 1; value.folderCount = 1; value.total = 21; value.completed = 1; value.failed = items.filter(item => item.status === "failed").length; value.pending = 21 - value.failed - 1; value.round = 3; value.rounds = 21;
                const entryItems = items.filter(item => kind === "results" ? item.status === "succeeded" : kind === "errors" ? item.status === "failed" : item.status !== "pending").filter(item => !onlyErrors || item.status === "failed").filter(item => !q || `案件领域 ${item.source}`.includes(q));
                value.entryTotal = entryItems.length;
                const offset = Number(url.searchParams.get("entryOffset") || 0);
                value.entries = entryItems.slice(offset, offset + 6).map(item => ({ flowId: workflow.id, flowName: workflow.name, folderName: "案件领域", item }));
                if ((!q || `案件领域 ${items[0].source}`.includes(q)) && (!onlyErrors || value.failed)) {
                    value.rows = [{ flowId: workflow.id, flowName: workflow.name, flowStatus: workflow.status, canvasId: "a", folderIndex: 0, name: "案件领域", rounds: 21, perRound: 1, current: items[0], total: 21, completed: 1, failed: value.failed, running: 0, pending: value.pending }];
                    value.rowTotal = 1;
                }
            }
            return route.fulfill(ok(value));
        }
        if (path === "folder-flows") {
            if(state.flowReadError)return route.fulfill(fail("制作记录暂不可读取"));
            if(!options.workflow)return route.fulfill(ok([]));
            if(url.searchParams.has("id")){const offset=Number(url.searchParams.get("offset")||0),limit=Number(url.searchParams.get("limit")||20);return route.fulfill(ok({flow:{id:"flow-1",name:"领域轮转",status:workflow.status,folders:[{name:"案件领域",canvasId:"a"}],items:items.slice(offset,offset+limit)},total:21,offset,limit}));}
            return route.fulfill(ok([workflow]));
        }
        if(url.pathname==="/api/resources/final-video/asset/poster.jpg")return route.fulfill({contentType:"image/png",body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=","base64")});
        if(url.pathname==="/api/resources/final-video/file")return route.fulfill({contentType:"video/mp4",body:Buffer.from("test video payload")});
        if (path === "image") return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=", "base64") });
        return route.fulfill({ contentType: "text/html", body: '<style>*{box-sizing:border-box}body{margin:0}</style><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>' });
    });
    await page.goto("https://canvas-control.test/");
    await page.getByText("全局完整记录", { exact: true }).waitFor();
    return state;
}

export async function chooseCanvas(page: Page, title: string) {
    await page.getByRole("button", { name: "选择消息接收画布", exact: true }).click();
    await page.getByRole("button", { name: `进入 ${title} 的画布对话`, exact: true }).click();
}

