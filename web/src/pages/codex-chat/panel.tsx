import { Alert, Button, Dropdown, Input, Select, Spin, Tag, type InputRef } from "antd";
import { ArrowUp, BookOpen, ChevronDown, Clock3, History, ImagePlus, LoaderCircle, MoreHorizontal, Plus, Send, Square, SquarePen, Target } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChatMessageContent } from "./message";
import { ChatDispatchReturns } from "./dispatch-returns";
import type { ChatDraft, ChatDraftCache } from "./draft-state";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { AppModal } from "@/components/ui/product/app-modal";
import { ManagerDirectory } from "@/pages/skills/manager-directory";
import { getSkillsManager, type ManagerCatalog } from "@/services/api/skills-manager";
import { localChatAPI, type LocalChatProvider, type ChatImage, type ChatAccess, type CodexSession } from "@/services/api/codex-chat";
import { ChatImages } from "./images";
import { ChatHistory } from "./history";
import { ChatTasks } from "./tasks";
import { ChatUserInput } from "./user-input";
import { parseChatTaskCommand, type ChatTaskCommand } from "./commands";
import { effortLabel } from "./model-labels";
import type { CodexChatHandoff } from "./handoff";
import { consumeCanvasSidePanelRequest } from "@/lib/canvas/canvas-side-panel-request";
import { chatConnectionError, useChatStatus } from "./use-chat-status";
import "./panel.css";

type ControlPresentation = { selector?: ReactNode; picker?: ReactNode; navigation?: ReactNode; request?: { id: number; action: "history" } };

export function CodexChatPanel({provider="codex",scope = "workspace",selectedNodeIds = [],handoff,heading,drafts,onOpenCanvas,control}:{provider?:LocalChatProvider;scope?:string;selectedNodeIds?:string[];handoff?:CodexChatHandoff & {id:string};heading?:string;drafts?:ChatDraftCache;onOpenCanvas?:(id:string,draft?:string)=>void;control?:ControlPresentation}) {
    const api=localChatAPI(provider);
    const name=provider==="codex"?"Codex":"WorkBuddy";
    const [session,setSession] = useState<CodexSession>();
    const [loadedScope,setLoadedScope] = useState("");
    const [model,setModel] = useState("");
    const [effort,setEffort] = useState("");
    const [access,setAccess] = useState<ChatAccess>("full");
    const [images,setImages] = useState<ChatImage[]>([]);
    const [uploading,setUploading] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const upload = useRef<AbortController | undefined>(undefined);
    const [draft,setDraft] = useState("");
    const [skills,setSkills] = useState<string[]>([]);
    const [catalog,setCatalog] = useState<ManagerCatalog>({root:"",skills:[]});
    const [skillsOpen,setSkillsOpen] = useState(false);
    const [historyOpen,setHistoryOpen] = useState(false);
    const [taskCommand,setTaskCommand] = useState<(ChatTaskCommand & {id:number})>();
    const [catalogLoading,setCatalogLoading] = useState(false);
    const [catalogError,setCatalogError] = useState("");
    const [catalogRetry,setCatalogRetry] = useState(0);
    const [error,setError] = useState("");
    const [sessionError,setSessionError] = useState("");
    const [acting,setActing] = useState(false);
    const [sending,setSending] = useState(false);
    const [retry,setRetry] = useState(0);
    const {status,error:statusError} = useChatStatus(provider,retry);
    const generation = useRef(0);
    const mutation = useRef(0);
    const submitLock = useRef(false);
    const composing = useRef(false);
    const composer = useRef<TextAreaRef>(null);
    const skillSearch = useRef<InputRef>(null);
    const log = useRef<HTMLDivElement>(null);
    const follow = useRef(true);
    const appliedHandoff = useRef("");
    const initialized = useRef(false);
    useEffect(()=>{if(control?.request?.action==="history"){setError("");setHistoryOpen(true);}},[control?.request]);
    const draftSnapshot=useRef<ChatDraft>({text:"",images:[],model:"",effort:"",access:"full",skills:[]});
    const preservedDraft=useRef(drafts?.get(`${provider}:${scope}`));
    draftSnapshot.current={text:draft,images,model,effort,access,skills};
    useEffect(()=>{
        const controller = new AbortController();
        setCatalogLoading(true);setCatalogError("");
        void getSkillsManager(controller.signal).then(data=>{if(!controller.signal.aborted)setCatalog(data);})
            .catch(cause=>{if(!controller.signal.aborted)setCatalogError(cause instanceof Error?cause.message:"读取技能目录失败");})
            .finally(()=>{if(!controller.signal.aborted)setCatalogLoading(false);});
        return ()=>controller.abort();
    },[skillsOpen,catalogRetry]);
    useEffect(()=>{
        generation.current++;
        initialized.current=false;
        submitLock.current=false;setActing(false);setSkillsOpen(false);setHistoryOpen(false);setTaskCommand(undefined);
        const saved=drafts?.get(`${provider}:${scope}`);
        setSending(drafts?.isSending(`${provider}:${scope}`)??false);
        const unsubscribe=drafts?.subscribe(`${provider}:${scope}`,update=>{
            setSending(update.sending);
            const accepted=update.accepted;
            if(accepted){setDraft(value=>value===accepted.text?"":value);setImages(items=>items.filter(item=>!accepted.images.includes(item.id)));}
        });
        setSession(undefined);setLoadedScope("");setDraft(saved?.text??"");setSkills(saved?.skills??[]);setImages(saved?.images??[]);setUploading(false);setError("");setModel(saved?.model??"");setEffort(saved?.effort??"");setAccess(saved?.access??"full");follow.current=true;
        setSessionError("");
        return ()=>{unsubscribe?.();generation.current++;upload.current?.abort();drafts?.set(`${provider}:${scope}`,draftSnapshot.current);};
    },[provider,scope]);
    useEffect(()=>{
        const current = generation.current;
        const controller = new AbortController();
        let timer:ReturnType<typeof setTimeout>;
        const poll = async()=>{
            let delay=1000;
            const revision=mutation.current;
            try {
                const data=await api.session(scope,controller.signal);
                if(current!==generation.current || controller.signal.aborted)return;
                setSessionError("");
                if(revision===mutation.current&&!submitLock.current){
                    setSession(data);
                    setLoadedScope(`${provider}:${scope}`);
                    if(!initialized.current){setSkills(preservedDraft.current?.skills??data.skills??[]);setAccess(preservedDraft.current?.access??data.access??"full");initialized.current=true;}
                }
                delay=data.busy?900:4000;
            } catch(cause){if(!controller.signal.aborted){setSessionError(chatConnectionError(cause,"读取对话"));delay=5000;}}
            if(!controller.signal.aborted)timer=setTimeout(()=>void poll(),delay);
        };
        void poll();
        return ()=>{controller.abort();clearTimeout(timer);};
    },[provider,scope,retry]);
    useEffect(()=>{if(log.current && follow.current && !control?.picker)log.current.scrollTop=log.current.scrollHeight;},[session,control?.picker]);
    const busy=Boolean(session?.busy)||acting||sending;
    const connectionError=statusError||status?.error||sessionError;
    const ready=Boolean(status?.ready&&!connectionError&&loadedScope===`${provider}:${scope}`);
    useEffect(() => {
        if (!handoff || handoff.id === appliedHandoff.current || !session || loadedScope !== `${provider}:${scope}` || busy || catalogLoading) return;
        const missing = handoff.skillSlugs.filter(slug => !catalog.skills.some(skill => skill.slug === slug && skill.installed && !skill.error));
        if (catalogError) {
            setError(`读取技能目录失败：${catalogError}。请刷新目录后重新选择 APP H3。`);
        } else if (missing.length) {
            setError("APP H3 技能尚不可用，请在左侧技能目录同步或安装 H3 提交技能后重新选择。");
        } else {
            setSkills(handoff.skillSlugs);
            setDraft(value => value.includes(handoff.draft) ? value : value.trim() ? `${value}\n\n${handoff.draft}` : handoff.draft);
            window.requestAnimationFrame(() => composer.current?.focus());
        }
        appliedHandoff.current = handoff.id;
        consumeCanvasSidePanelRequest(handoff.id);
    }, [handoff, session, loadedScope, provider, scope, busy, catalogLoading, catalogError, catalog]);
    const updateDraft = (value: string) => {
        if (!composing.current && value.trim() === "/技能") {
            setDraft("");
            setSkillsOpen(true);
        } else {
            const command=parseChatTaskCommand(value);
            if(!composing.current&&command&&!command.text){setDraft("");setTaskCommand({...command,id:Date.now()});}
            else setDraft(value);
        }
    };
    const perform=async(action:()=>Promise<unknown>,refresh=true)=>{
        if(submitLock.current)return false;
        submitLock.current=true;setActing(true);setError("");
        mutation.current++;
        const current=generation.current;
        let refreshing=false;
        try {
            await action();
            refreshing=true;
            if(refresh&&current===generation.current){const data=await api.session(scope);if(current===generation.current){setSession(data);setSessionError("");}}
            return current===generation.current;
        } catch(cause){
            if(current===generation.current){
                if(refreshing)setSessionError(chatConnectionError(cause,"读取对话"));
                else setError(cause instanceof Error?cause.message:"操作失败");
            }
            return false;
        }
        finally {if(current===generation.current){submitLock.current=false;setActing(false);}}
    };
    const restoreHistory=(id:string)=>perform(async()=>{
        const current=generation.current;
        const restored=await api.restoreHistory(scope,id);
        if(current!==generation.current)return;
        setSession(restored);setSessionError("");setModel(restored.model??"");setEffort(restored.reasoningEffort??"");
        setSkills(restored.skills??[]);setAccess(restored.access??"full");follow.current=true;
    },false);
    const send=()=>{
        const command=parseChatTaskCommand(draft);
        if(command){setTaskCommand({...command,id:Date.now()});setDraft("");return;}
        return perform(async()=>{
        if((!draft.trim()&&!images.length)||!session||!ready||uploading||sending||(session.busy&&!session.canSteer)||(!session.busy&&!selectedModel))return;
        const current=generation.current;
        const submitted=draft;const attached=images.map(image=>image.id);
        const text=selectedNodeIds.length?`${draft}\n\n当前画布选中节点：${selectedNodeIds.join("、")}`:draft;
        const draftKey=`${provider}:${scope}`;
        if(drafts&&!drafts.beginSend(draftKey))return;
        let accepted=false;
        try {
            if(session.busy)await api.steer(scope,text,attached);
            else await api.send(scope,text,selectedModel,skills,attached,access,provider==="codex"?selectedEffort:undefined);
            accepted=true;
        } finally {drafts?.finishSend(draftKey,accepted?{text:submitted,images:attached}:undefined);}
        if(current===generation.current){setDraft(value=>value===submitted?"":value);setImages(items=>items.filter(item=>!attached.includes(item.id)));follow.current=true;}
        });
    };
    const addImages=async(files:File[])=>{
        if(upload.current&&!upload.current.signal.aborted&&uploading)return;
        const current=generation.current;const controller=new AbortController();upload.current=controller;
        setUploading(true);setError("");
        try {for(const file of files){const image=await api.upload(scope,file,controller.signal);if(current===generation.current&&!controller.signal.aborted)setImages(items=>[...items,image]);}}
        catch(cause){if(current===generation.current&&!controller.signal.aborted)setError(cause instanceof Error?cause.message:"添加图片失败");}
        finally{if(current===generation.current)setUploading(false);}
    };
    const models=(session?.models?.length?session.models:status?.models)??[];
    const selectedModel=(session?.busy?session.model:undefined)||model||session?.model||status?.defaultModel||"";
    const modelOptions=models.map(item=>({value:item.model,label:item.displayName&&item.displayName!==item.model?`${item.displayName}（${item.model}）`:item.model}));
    for(const value of [selectedModel,session?.model,status?.defaultModel]){
        if(value&&!modelOptions.some(option=>option.value===value))modelOptions.push({value,label:value});
    }
    const modelInfo=models.find(item=>item.model===selectedModel);
    const supportedEfforts=modelInfo?.supportedReasoningEfforts??[];
    const preferredEffort=(session?.busy?session.reasoningEffort:undefined)||effort||(session?.model===selectedModel?session.reasoningEffort:undefined)||status?.defaultReasoningEffort||modelInfo?.defaultReasoningEffort||"";
    const selectedEffort=supportedEfforts.length&&!supportedEfforts.some(item=>item.reasoningEffort===preferredEffort)?modelInfo?.defaultReasoningEffort||supportedEfforts[0].reasoningEffort:preferredEffort;
    const effortOptions=supportedEfforts.map(item=>({value:item.reasoningEffort,label:effortLabel(item.reasoningEffort),title:item.description}));
    if(selectedEffort&&!effortOptions.some(item=>item.value===selectedEffort))effortOptions.push({value:selectedEffort,label:effortLabel(selectedEffort),title:""});
    const displayedSkills=session?.busy?(session.skills??skills):skills;
    const displayedAccess=session?.busy?(session.access??access):access;
    const actualModel=session?.model||status?.defaultModel;
    const actualEffort=session?.model?session.reasoningEffort:status?.defaultReasoningEffort;
    const visibleError=connectionError||error||(session?.messages.at(-1)?.error===session?.error?"":session?.error);
    let connectionLabel=`正在检查 ${name}…`;
    if(status)connectionLabel=ready?`已连接本机 ${name}`:`正在读取 ${name} 对话…`;
    if(status?.error||status&&!status.ready)connectionLabel=`${name} 尚未就绪`;
    if(statusError||sessionError)connectionLabel=`正在重新连接本机 ${name}…`;
    const reset=()=>void perform(async()=>{const current=generation.current;await api.reset(scope);if(current===generation.current){setSkills([]);setDraft("");setImages([]);}});
    const selectedSkills=displayedSkills.length?<div className="chat-selected-skills">{displayedSkills.map(slug=><Tag key={slug} closable={!busy} onClose={()=>setSkills(items=>items.filter(item=>item!==slug))}>{catalog.skills.find(item=>item.slug===slug)?.name||slug}</Tag>)}</div>:null;
    const inputRequest=session?.userInputs?.[0];
    const panelGeneration=generation.current;
    return <section className="local-cli-chat flex h-full min-h-0 flex-col gap-2 text-sm" data-presentation={control?"control":"panel"} aria-label={`${name} 对话`}>
        <div className="chat-panel-header flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
            <div className="chat-panel-heading"><h2 className="text-base font-medium" aria-label={heading} title={connectionLabel}>{control?.selector||heading||`${name} 对话`}</h2>{!control?<p className="mt-0.5 text-xs text-[var(--user-ink-muted)]">{`${connectionLabel}${scope!=="workspace"?" · 当前画布":" · 工作区对话"}`}</p>:null}</div>
            {control?.navigation}
            {control?<Dropdown trigger={["click"]} menu={{items:[{key:"history",label:"历史对话",icon:<History className="size-4"/>,onClick:()=>{setError("");setHistoryOpen(true);}},{key:"new",label:"新对话",icon:<SquarePen className="size-4"/>,disabled:busy||!session,onClick:reset}]}}><Button type="text" size="small" aria-label="对话选项" icon={<MoreHorizontal className="size-4"/>}/></Dropdown>:<div className="flex items-center gap-2"><Button size="small" icon={<History className="size-4"/>} onClick={()=>{setError("");setHistoryOpen(true);}}>历史</Button><Button size="small" icon={<SquarePen className="size-4"/>} disabled={busy||!session} onClick={reset}>新对话</Button></div>}
        </div>
        {visibleError?<Alert type="error" showIcon title={visibleError} action={connectionError?<Button size="small" onClick={()=>setRetry(value=>value+1)}>重试连接</Button>:undefined}/>:null}
        {control?.picker}
        <div ref={log} hidden={Boolean(control?.picker)} role="log" aria-live="polite" className="min-h-40 flex-1 space-y-4 overflow-y-auto break-words py-2" onScroll={()=>{const el=log.current;if(el)follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<80;}}>
            {!session?.messages.length?<p className="py-8 text-[var(--user-ink-muted)]">输入需求开始对话，通过下方 + 添加技能、图片或任务。</p>:null}
            {session?.messages.map((item,index)=><ChatMessageContent key={index} message={item} provider={provider} scope={scope} busy={session.busy}/>)}
            {scope==="workspace"&&session?.dispatches?.length&&onOpenCanvas?<ChatDispatchReturns receipts={session.dispatches} provider={provider} onOpenCanvas={onOpenCanvas}/>:null}
            {session?.approvals.map(approval=><div key={approval.id} className="rounded-[var(--r-md)] border border-[var(--border)] p-3"><p className="font-medium">{name} 请求确认操作</p><pre className="my-3 max-h-48 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(approval.details,null,2)}</pre><div className="flex gap-2"><Button disabled={acting} onClick={()=>void perform(()=>api.approve(scope,approval.id,false))}>拒绝</Button><Button type="primary" disabled={acting} onClick={()=>void perform(()=>api.approve(scope,approval.id,true))}>允许本次</Button></div></div>)}
        </div>
        {inputRequest&&session?.conversationId&&loadedScope===`${provider}:${scope}`?<ChatUserInput key={`${provider}:${scope}:${session.conversationId}:${inputRequest.id}`} request={inputRequest} provider={provider} scope={scope} conversationId={session.conversationId} onAnswered={data=>{if(panelGeneration===generation.current){mutation.current++;setSession(data);}}}/>:null}
        {session?.busy?<span role="status" className="chat-progress text-xs" data-state="processing"><LoaderCircle className="chat-progress-spinner" aria-hidden="true"/><span>{inputRequest?"等待你选择":session.progress||"正在处理…"}</span></span>:null}
        <div hidden={Boolean(control?.picker)} className="chat-composer" role="group" aria-label="消息输入区">
            <ChatTasks key={`${provider}:${scope}`} provider={provider} scope={scope} settings={{model:selectedModel,reasoningEffort:provider==="codex"?selectedEffort:undefined,access:displayedAccess,skills:displayedSkills}} session={session} ready={ready} draft={draft} command={taskCommand} onSession={data=>{mutation.current++;setSession(data);}}>
                {({openGoal,openSchedules,goalDisabled})=><>
                    {control&&selectedSkills?<details className="chat-skills-fold"><summary><BookOpen className="size-3.5"/>流程技能 · {displayedSkills.length}<ChevronDown className="size-3.5"/></summary>{selectedSkills}</details>:selectedSkills}
                    {images.length?<ChatImages provider={provider} scope={scope} images={images} onRemove={id=>setImages(items=>items.filter(item=>item.id!==id))}/>:null}
                    <Input.TextArea variant="borderless" className="chat-composer-input" ref={composer} aria-label={`发送给 ${name} 的消息`} placeholder={session?.busy?(session.canSteer?"可以继续输入，发送以补充当前指令…":"可以继续输入，回复完成后发送…"):"输入需求，Ctrl+V 粘贴截图，/技能 · /目标 · /定时…"} value={draft} autoSize={{minRows:control?2:3,maxRows:8}} onPaste={event=>{const files=Array.from(event.clipboardData.files);if(files.length){event.preventDefault();void addImages(files);}}} onChange={event=>updateDraft(event.target.value)} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={event=>{composing.current=false;updateDraft(event.currentTarget.value);}} onKeyDown={event=>{if(event.key==="Enter"&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.nativeEvent.isComposing&&!composing.current&&event.keyCode!==229){event.preventDefault();void send();}}}/>
                    <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={event=>{void addImages(Array.from(event.target.files??[]));event.target.value="";}}/>
                    <div className="chat-composer-toolbar" title={actualModel?`${session?.model?"当前会话":"本机默认"}：${actualModel}${actualEffort?` · ${effortLabel(actualEffort)}`:""}`:undefined}>
                        <Dropdown trigger={["click"]} placement="topLeft" menu={{items:[
                            {key:"skills",label:control?"流程技能":"选择技能",icon:<BookOpen className="size-4"/>,disabled:busy,onClick:()=>setSkillsOpen(true)},
                            {key:"images",label:uploading?"正在添加图片…":"添加图片",icon:<ImagePlus className="size-4"/>,disabled:uploading,onClick:()=>fileInput.current?.click()},
                            {type:"divider"},
                            ...(provider==="codex"?[{key:"goal",label:"目标任务",icon:<Target className="size-4"/>,disabled:goalDisabled,onClick:openGoal}]:[]),
                            {key:"schedules",label:"定时任务",icon:<Clock3 className="size-4"/>,onClick:openSchedules},
                        ]}}><Button type="text" size="small" className="chat-composer-icon chat-composer-add" aria-label="添加和任务" title="技能、图片与任务" icon={<Plus className="size-4"/>}/></Dropdown>
                        <Select aria-label={`${name} 模型`} variant="borderless" size="small" className="chat-model-select" value={selectedModel||undefined} placeholder="选择模型" showSearch optionFilterProp="label" disabled={busy||!session||!ready} options={modelOptions} onChange={value=>{setModel(value);setEffort("");}}/>
                        {provider==="codex"&&effortOptions.length?<Select aria-label="Codex 推理强度" variant="borderless" size="small" className="chat-effort-select" value={selectedEffort} disabled={busy||!session||!ready} options={effortOptions} onChange={setEffort}/>:null}
                        <Select aria-label={`${name} 访问权限`} variant="borderless" size="small" className="chat-access-select" value={displayedAccess} disabled={busy} onChange={setAccess} options={[{value:"read-only",label:"只读访问"},{value:"full",label:"完全访问"}]}/>
                        <div className="chat-composer-submit">{session?.busy?<Button type="text" size="small" className="chat-composer-icon" aria-label="停止" title="停止" icon={<Square className="size-4"/>} disabled={acting||sending} onClick={()=>void perform(()=>api.stop(scope))}/>:null}<Button type="primary" shape={control?"default":"circle"} size="small" className="chat-composer-icon" aria-label={session?.busy&&session.canSteer?"补充指令":"发送"} title={session?.busy&&session.canSteer?"补充指令":"发送"} icon={control?<ArrowUp className="size-5"/>:<Send className="size-4"/>} loading={acting||sending} disabled={(!draft.trim()&&!images.length)||!session||!ready||uploading||sending||(session.busy&&!session.canSteer)||(!session.busy&&!selectedModel)} onClick={()=>void send()}/></div>
                    </div>
                </>}
            </ChatTasks>
        </div>
        <AppModal open={skillsOpen} title="选择 Skills Manager 技能" width={760} onCancel={()=>setSkillsOpen(false)} onOk={()=>setSkillsOpen(false)} afterOpenChange={open=>{if(open)skillSearch.current?.focus();}} afterClose={()=>composer.current?.focus()} okText="使用所选技能" okButtonProps={{disabled:catalogLoading||Boolean(catalogError)}}>
            {catalogError?<Alert type="error" showIcon title={catalogError} action={<Button size="small" onClick={()=>setCatalogRetry(value=>value+1)}>刷新目录</Button>}/>:<Spin spinning={catalogLoading}><ManagerDirectory catalog={catalog} selected={skills} onChange={setSkills} disabled={catalogLoading} searchRef={skillSearch}/></Spin>}
            {!catalogLoading&&!catalogError&&!catalog.root?<p className="mt-3">请先在左侧“技能目录”连接中央库。</p>:null}
        </AppModal>
        {historyOpen?<ChatHistory key={`${provider}:${scope}`} provider={provider} scope={scope} busy={busy} restoring={acting} operationError={error} onClose={()=>setHistoryOpen(false)} onRestore={restoreHistory} onOpenCanvas={onOpenCanvas}/>:null}
    </section>;
}
