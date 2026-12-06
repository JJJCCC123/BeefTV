import { Alert, Button, Input, InputNumber, Select, Spin } from "antd";
import { useEffect, useId, useRef, useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { localChatAPI, type ChatSchedule, type ChatTaskSettings, type LocalChatProvider } from "@/services/api/codex-chat";

const statusLabels:Record<string,string>={waiting:"等待当前对话结束",dispatching:"正在提交",running:"正在执行",succeeded:"上次执行完成",failed:"上次执行失败",paused:"目标已暂停",blocked:"目标需要补充信息",usageLimited:"目标用量受限",budgetLimited:"目标已达额度",stopped:"目标已清除",interrupted:"上次执行中断"};
function defaultRunAt(){const d=new Date(Date.now()+5*60_000);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}T${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`;}

export function ChatSchedules({provider,scope,settings,open,prompt,ready,onClose}:{provider:LocalChatProvider;scope:string;settings:ChatTaskSettings;open:boolean;prompt:string;ready:boolean;onClose:()=>void}) {
    const api=localChatAPI(provider);
    const [items,setItems]=useState<ChatSchedule[]>([]);
    const [loading,setLoading]=useState(false);
    const [acting,setActing]=useState(false);
    const [error,setError]=useState("");
    const [loadError,setLoadError]=useState("");
    const [formOpen,setFormOpen]=useState(false);
    const [name,setName]=useState("");
    const [text,setText]=useState("");
    const [mode,setMode]=useState<"message"|"goal">("message");
    const [runAt,setRunAt]=useState(defaultRunAt);
    const [repeat,setRepeat]=useState(false);
    const [interval,setInterval]=useState<number|null>(60);
    const [refresh,setRefresh]=useState(0);
    const mounted=useRef(true);
    const lock=useRef(false);
    const revision=useRef(0);
    const id=useId();
    useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
    useEffect(()=>{if(open){setError("");setText(prompt);setName("");setRunAt(defaultRunAt());setFormOpen(Boolean(prompt));}},[open]);
    useEffect(()=>{
        if(!open)return;
        const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
        setLoading(true);
        const poll=async()=>{
            const current=revision.current;
            try{const rows=await api.schedules(scope,controller.signal);if(!controller.signal.aborted&&current===revision.current){setItems(rows);setLoadError("");}}
            catch(cause){if(!controller.signal.aborted)setLoadError(cause instanceof Error?cause.message:"读取定时任务失败");}
            finally{if(!controller.signal.aborted){setLoading(false);timer=setTimeout(()=>void poll(),3000);}}
        };
        void poll();return()=>{controller.abort();clearTimeout(timer);};
    },[open,refresh]);
    const mutate=async(action:()=>Promise<unknown>,created=false)=>{
        if(lock.current)return;
        lock.current=true;revision.current++;setActing(true);setError("");
        try{await action();if(mounted.current){if(created){setFormOpen(false);setName("");setText("");}setRefresh(value=>value+1);}}
        catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:"保存定时任务失败");}
        finally{if(mounted.current){lock.current=false;setActing(false);}}
    };
    const create=()=>{
        const date=new Date(runAt);
        if(!name.trim()||!text.trim()||!Number.isFinite(date.getTime())||date.getTime()<=Date.now()||(repeat&&(!interval||interval<1))){setError("请填写名称、指令、未来的运行时间和有效的重复间隔。");return;}
        void mutate(()=>api.createSchedule({...settings,scope,name,prompt:text,mode,runAt:date.toISOString(),intervalMinutes:repeat?interval!:0}),true);
    };
    return <AppModal open={open} title="定时任务" className="local-cli-chat" width={760} footer={null} onCancel={()=>{if(!acting)onClose();}}>
        <div className="chat-schedules-body" data-canvas-keyboard-scope>
            <p className="chat-task-meta">软件运行时到点执行，支持单次和重复。当前对话忙碌时等待，切换项目不影响；关闭软件后不执行，重新打开后逾期任务只补执行一次。暂停或移除定时设置不会停止正在执行的对话。</p>
            {error||loadError?<Alert type="error" showIcon title={error||loadError} action={<Button size="small" onClick={()=>setRefresh(value=>value+1)}>刷新</Button>}/>:null}
            <div className="chat-schedule-toolbar"><span>{scope==="workspace"?"工作区":"当前画布"} · {items.length} 个任务</span><Button size="small" type="primary" disabled={acting} onClick={()=>setFormOpen(value=>!value)}>{formOpen?"收起新建":"新建定时任务"}</Button></div>
            {formOpen?<div className="chat-task-form">
                <label htmlFor={`${id}-name`}>任务名称</label><Input id={`${id}-name`} value={name} maxLength={160} disabled={acting} onChange={event=>setName(event.target.value)}/>
                <label htmlFor={`${id}-prompt`}>执行指令</label><Input.TextArea id={`${id}-prompt`} value={text} autoSize={{minRows:3,maxRows:8}} disabled={acting} onChange={event=>setText(event.target.value)}/>
                <div className="chat-schedule-fields">
                    <div><label htmlFor={`${id}-time`}>首次运行时间</label><Input id={`${id}-time`} type="datetime-local" value={runAt} disabled={acting} onChange={event=>setRunAt(event.target.value)}/></div>
                    <div><label htmlFor={`${id}-repeat`}>重复方式</label><Select id={`${id}-repeat`} value={repeat?"repeat":"once"} disabled={acting} onChange={value=>setRepeat(value==="repeat")} options={[{value:"once",label:"仅一次"},{value:"repeat",label:"按间隔重复"}]}/></div>
                    {repeat?<div><label htmlFor={`${id}-interval`}>间隔（分钟）</label><InputNumber id={`${id}-interval`} min={1} max={525600} precision={0} value={interval} disabled={acting} onChange={setInterval}/></div>:null}
                    {provider==="codex"?<div><label htmlFor={`${id}-mode`}>执行方式</label><Select id={`${id}-mode`} value={mode} disabled={acting} onChange={setMode} options={[{value:"message",label:"发送一次指令"},{value:"goal",label:"目标持续执行"}]}/></div>:null}
                </div>
                <p className="chat-task-meta">使用当前配置：{settings.model||"请先选择模型"} · {settings.skills.length} 个技能 · {settings.access==="full"?"完全访问":"只读访问"}。执行结果保存在当前对话。</p>
                <div className="chat-task-actions"><Button type="primary" loading={acting} disabled={!ready||!settings.model} onClick={create}>保存定时任务</Button></div>
            </div>:null}
            <Spin spinning={loading}>
                {!items.length&&!loading&&!error&&!loadError?<p className="chat-task-meta">还没有定时任务。</p>:null}
                <div className="chat-schedule-list">{items.map(item=><article key={item.id} className="chat-schedule-item" aria-label={item.name}>
                    <div className="chat-schedule-toolbar"><strong>{item.name}</strong><span>{item.enabled?"已启用":!item.nextRunAt&&item.lastStatus==="succeeded"?"已完成":!item.nextRunAt&&["running","dispatching"].includes(item.lastStatus)?"单次执行中":"已暂停"}</span></div>
                    <p className="chat-schedule-prompt">{item.prompt}</p>
                    <p className="chat-task-meta">{item.intervalMinutes?`每 ${item.intervalMinutes} 分钟`:"单次"} · {item.mode==="goal"?"目标任务":"对话指令"} · {item.model}</p>
                    {item.nextRunAt?<p className="chat-task-meta">{item.enabled?"下次执行":"原定时间"}：{new Date(item.nextRunAt).toLocaleString()}</p>:null}
                    {item.lastStatus?<p role="status">{statusLabels[item.lastStatus]??item.lastStatus}{item.lastRunAt?` · ${new Date(item.lastRunAt).toLocaleString()}`:""}</p>:null}
                    {item.lastError?<p className="chat-schedule-error" role="alert">{item.lastError}</p>:null}
                    <div className="chat-task-actions"><Button size="small" aria-label={item.enabled?"暂停后续":"启用"} disabled={acting||(!item.enabled&&["running","dispatching"].includes(item.lastStatus))} onClick={()=>void mutate(()=>api.enableSchedule(item.id,!item.enabled))}>{item.enabled?"暂停后续":"启用"}</Button><Button size="small" disabled={acting} onClick={()=>void mutate(()=>api.deleteSchedule(item.id))}>移除定时</Button></div>
                </article>)}</div>
            </Spin>
        </div>
    </AppModal>;
}
