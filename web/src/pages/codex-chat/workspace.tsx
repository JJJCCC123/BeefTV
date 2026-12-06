import { Alert, Button } from "antd";
import { ArrowLeft, ArrowUpRight, ChevronDown, History, LayoutGrid, Maximize, Minimize, MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { PageHeader } from "@/components/layout/workspace-page";
import { ChatDraftCache } from "./draft-state";
import { CodexChatPanel } from "./panel";
import { CanvasOverview } from "./canvas-overview";
import { ControlSplitLayout } from "./control-split-layout";
import { CanvasChatPicker } from "./canvas-chat-picker";
import { canvasOverviewPageSize, type CanvasOverviewLocation } from "./use-canvas-overview";
import "./workspace.css";

export function CodexChatWorkspace() {
    const [scope,setScope]=useState("workspace");
    const [title,setTitle]=useState("");
    const [collapsed,setCollapsed]=useState(false);
    const [location,setLocation]=useState<CanvasOverviewLocation>({query:"",folderId:"",page:1});
    const [pickerOpen,setPickerOpen]=useState(false);
    const [fullscreen,setFullscreen]=useState(false);
    const [panelRequest,setPanelRequest]=useState<{id:number;action:"history"}>();
    const [windowError,setWindowError]=useState("");
    const drafts=useRef(new ChatDraftCache());
    const names=useRef(new Map<string,string>());
    const pickerButton=useRef<HTMLButtonElement>(null);
    const navigate=useNavigate();
    useEffect(()=>{const change=()=>setFullscreen(Boolean(document.fullscreenElement));document.addEventListener("fullscreenchange",change);return()=>document.removeEventListener("fullscreenchange",change);},[]);
    const closePicker=()=>{setPickerOpen(false);requestAnimationFrame(()=>pickerButton.current?.focus());};
    const openCanvas=(id:string,text?:string,name?:string)=>{
        if(name)names.current.set(id,name);
        if(text){
            const key=`codex:${id}`, prior=drafts.current.get(key);
            drafts.current.set(key,{text:prior?.text&&prior.text!==text?`${prior.text}\n\n${text}`:text,images:prior?.images??[],model:prior?.model??"",effort:prior?.effort??"",access:prior?.access,skills:prior?.skills});
        }
        setScope(id);setTitle(names.current.get(id)||"画布对话");closePicker();setPanelRequest(undefined);
    };
    const request=(action:"history")=>setPanelRequest({id:Date.now(),action});
    const returnGlobal=()=>{setScope("workspace");closePicker();setPanelRequest(undefined);};
    const canvasDeleted=(id:string)=>{
        names.current.delete(id);drafts.current.delete(`codex:${id}`);
        setScope(current=>current===id?"workspace":current);closePicker();setPanelRequest(undefined);
    };
    const targetButton=<Button ref={pickerButton} type="text" className="codex-control-scope-button" aria-label="选择消息接收画布" aria-controls={pickerOpen?"codex-control-canvas-picker":undefined} aria-expanded={pickerOpen} icon={<LayoutGrid className="size-4"/>} onClick={()=>setPickerOpen(value=>!value)}><span title={scope==="workspace"?"全局对话":title}>{scope==="workspace"?"全局对话":title}</span><ChevronDown className="size-4" aria-hidden="true"/></Button>;
    const picker=pickerOpen?<CanvasChatPicker scope={scope} query={location.query} folderId={location.folderId} onQueryChange={query=>setLocation(prior=>({...prior,query,page:1}))} onSelect={(canvas,index)=>{setLocation(prior=>({...prior,page:Math.floor(index/canvasOverviewPageSize)+1}));setCollapsed(false);openCanvas(canvas.canvasId,undefined,canvas.title);}} onGlobal={returnGlobal} onClose={closePicker}/>:undefined;
    const toggleFullscreen=async()=>{setWindowError("");try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{setWindowError("当前窗口无法切换全屏，可使用窗口最大化。");}};
    return <main className="codex-control-workspace">
        <PageHeader title="Codex" actions={<>
            <Button size="small" type="text" icon={<History className="size-4"/>} onClick={()=>request("history")}>历史对话</Button>
            <Button size="small" type="text" aria-label={fullscreen?"退出全屏":"全屏对话工作台"} icon={fullscreen?<Minimize className="size-4"/>:<Maximize className="size-4"/>} onClick={()=>void toggleFullscreen()}/>
            <Button size="small" type="text" icon={collapsed?<ChevronDown className="size-4"/>:<MoreHorizontal className="size-4"/>} aria-label={collapsed?"展开画布总览":"收起画布总览"} title={collapsed?"展开画布总览":"收起画布总览"} aria-expanded={!collapsed} onClick={()=>setCollapsed(value=>!value)}/>
        </>}/>
        {windowError?<Alert type="error" title={windowError} closable onClose={()=>setWindowError("")}/>:null}
        <ControlSplitLayout overview={!collapsed?<section className="codex-control-overview" aria-label="画布对话总览">
                <CanvasOverview onOpenChat={openCanvas} scope={scope} location={location} onLocationChange={setLocation} onCanvasDeleted={canvasDeleted}/>
            </section>:undefined}>
            <section id="codex-control-conversation" className="codex-control-conversation" aria-label={scope==="workspace"?"全局对话区域":"画布对话区域"}>
                <CodexChatPanel key={scope} scope={scope} heading={scope==="workspace"?"全局对话":title} drafts={drafts.current} onOpenCanvas={openCanvas} control={{request:panelRequest,selector:targetButton,picker,navigation:scope!=="workspace"?<div className="codex-control-target-actions"><Button type="text" size="small" icon={<ArrowLeft className="size-3.5"/>} onClick={returnGlobal}>返回全局</Button><Button type="text" size="small" aria-label="打开画布" title="打开画布" icon={<ArrowUpRight className="size-3.5"/>} onClick={()=>navigate(`/canvas/${encodeURIComponent(scope)}`)}/></div>:undefined}}/>
            </section>
        </ControlSplitLayout>
    </main>;
}
