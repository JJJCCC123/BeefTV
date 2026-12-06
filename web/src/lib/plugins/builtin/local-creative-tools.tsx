import { lazy, Suspense } from "react";
import { BookOpen, MessageSquare } from "lucide-react";
import { contributeSlot } from "../slot-registry";
import { WorkspacePage, PageHeader } from "@/components/layout/workspace-page";
import { appH3Entry } from "./app-h3-entry";
import { readCodexChatHandoff } from "@/pages/codex-chat/handoff";
import type { PluginCanvasSidePanelProps } from "../plugin-types";

const Panel=lazy(()=>import("@/pages/codex-chat/panel").then(module=>({default:module.CodexChatPanel})));
const Workspace=lazy(()=>import("@/pages/codex-chat/workspace").then(module=>({default:module.CodexChatWorkspace})));
const Manager=lazy(()=>import("@/pages/skills/skills-manager-panel").then(module=>({default:module.SkillsManagerPanel})));
const noOp=()=>undefined;
function CodexCanvasPanel({canvasId,selectedNodeIds,request}:PluginCanvasSidePanelProps) {
    const input=request && readCodexChatHandoff(request.data);
    return <div className="h-full min-h-0"><Suspense fallback={<p>正在连接 Codex…</p>}><Panel scope={canvasId||"workspace"} selectedNodeIds={selectedNodeIds} handoff={request && input ? {id:request.id,...input} : undefined}/></Suspense></div>;
}
contributeSlot("local-skills-directory","app.sidebar",{id:"local-skills-directory",label:"技能目录",path:"/p/local-skills-directory",icon:<BookOpen/>,order:8});
contributeSlot("local-skills-directory","app.page",{title:"技能目录",component:()=> <WorkspacePage><PageHeader title="技能目录"/><Suspense fallback={<p>正在读取目录…</p>}><Manager onBusyChange={noOp}/></Suspense></WorkspacePage>});
contributeSlot("local-codex-chat","app.sidebar",{id:"local-codex-chat",label:"Codex 对话",path:"/p/local-codex-chat",icon:<MessageSquare/>,order:10});
contributeSlot("local-codex-chat","app.page",{title:"Codex 对话",component:()=> <Suspense fallback={<p>正在连接 Codex…</p>}><Workspace/></Suspense>});
contributeSlot("local-codex-chat","canvas.sidePanel",{id:"local-codex-chat",title:"Codex 对话",order:-10,icon:<MessageSquare className="size-4"/>,component:CodexCanvasPanel});
contributeSlot("local-codex-chat", "canvas.promptActions", appH3Entry);
contributeSlot("local-workbuddy-chat","app.sidebar",{id:"local-workbuddy-chat",label:"WorkBuddy 对话",path:"/p/local-workbuddy-chat",icon:<MessageSquare/>,order:11});
contributeSlot("local-workbuddy-chat","app.page",{title:"WorkBuddy 对话",component:()=> <div className="h-full min-h-0 p-5"><Suspense fallback={<p>正在连接 WorkBuddy…</p>}><Panel provider="workbuddy"/></Suspense></div>});
contributeSlot("local-workbuddy-chat","canvas.sidePanel",{id:"local-workbuddy-chat",title:"WorkBuddy 对话",order:-9,icon:<MessageSquare className="size-4"/>,component:({canvasId,selectedNodeIds})=> <div className="h-full min-h-0"><Suspense fallback={<p>正在连接 WorkBuddy…</p>}><Panel provider="workbuddy" scope={canvasId||"workspace"} selectedNodeIds={selectedNodeIds}/></Suspense></div>});
