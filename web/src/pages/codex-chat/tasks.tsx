import { Alert, Button, Input, InputNumber } from "antd";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { localChatAPI, type ChatTaskSettings, type CodexGoal, type CodexSession, type GoalAction, type LocalChatProvider } from "@/services/api/codex-chat";
import type { ChatTaskCommand } from "./commands";
import { ChatSchedules } from "./schedules";
import { effortLabel } from "./model-labels";

const goalLabels:Record<CodexGoal["status"],string>={active:"持续执行中",paused:"已暂停",blocked:"需要补充信息",usageLimited:"用量受限",budgetLimited:"已达目标额度",complete:"已完成"};

export function ChatTasks({provider,scope,settings,session,ready,draft,command,onSession,children}:{provider:LocalChatProvider;scope:string;settings:ChatTaskSettings;session?:CodexSession;ready:boolean;draft:string;command?:ChatTaskCommand & {id:number};onSession:(value:CodexSession)=>void;children:(actions:{openGoal:()=>void;openSchedules:()=>void;goalDisabled:boolean})=>ReactNode}) {
    const api=localChatAPI(provider);
    const [goalOpen,setGoalOpen]=useState(false);
    const [schedulesOpen,setSchedulesOpen]=useState(false);
    const [objective,setObjective]=useState("");
    const [schedulePrompt,setSchedulePrompt]=useState("");
    const [budget,setBudget]=useState<number|null>(null);
    const [acting,setActing]=useState(false);
    const [error,setError]=useState("");
    const mounted=useRef(true);
    const lock=useRef(false);
    const id=useId();
    const goal=session?.goal;
    useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
    const openGoal=(text?:string)=>{
        setObjective(text||goal?.objective||draft);setBudget(goal?.tokenBudget??null);setError("");setGoalOpen(true);
    };
    useEffect(()=>{
        if(!command)return;
        if(command.kind==="goal") {
            if(provider!=="codex"){setError("原生目标任务仅支持 Codex，可切换到 Codex 后使用。");return;}
            openGoal(command.text);
        } else {setSchedulePrompt(command.text||draft);setSchedulesOpen(true);}
    },[command]);
    const changeGoal=async(action:GoalAction)=>{
        if(lock.current)return;
        lock.current=true;setActing(true);setError("");
        try {
            const data=await api.goal(scope,action,settings,action==="set"?objective:undefined,action==="set"?budget??undefined:undefined);
            if(mounted.current){onSession(data);setGoalOpen(false);}
        } catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:"目标操作失败");}
        finally {if(mounted.current){lock.current=false;setActing(false);}}
    };
    const running=goal?.status==="active"&&session?.busy;
    return <div className="chat-tasks">
        {goal?<div className="chat-goal-card" aria-label="当前目标任务">
            <div className="chat-goal-copy"><span className="chat-goal-state" data-active={Boolean(running)}>{goal.status==="active"&&!session?.busy?"目标未在运行":goalLabels[goal.status]}</span><span className="chat-goal-objective" title={goal.objective}>{goal.objective}</span></div>
            <div className="chat-task-actions">
                <Button size="small" disabled={acting} onClick={()=>openGoal()}>详情</Button>
                {running?<Button size="small" loading={acting} onClick={()=>void changeGoal("pause")}>暂停目标</Button>:goal.status!=="complete"?<Button size="small" loading={acting} disabled={!ready||session?.busy} onClick={()=>void changeGoal("resume")}>继续目标</Button>:null}
                <Button size="small" disabled={acting} onClick={()=>void changeGoal("clear")}>清除目标</Button>
            </div>
        </div>:null}
        {error&&!goalOpen?<Alert type="error" showIcon title={error}/>:null}
        {children({openGoal:()=>openGoal(),openSchedules:()=>{setSchedulePrompt(draft);setSchedulesOpen(true);},goalDisabled:!session||!ready||acting})}
        <AppModal open={goalOpen} title="目标任务" className="local-cli-chat" cancelText="取消" onCancel={()=>{if(!acting)setGoalOpen(false);}} onOk={()=>void changeGoal("set")} okText={goal?"更新目标":"开始执行"} confirmLoading={acting} okButtonProps={{disabled:!ready||!settings.model||!objective.trim()}}>
            <div className="chat-task-form" data-canvas-keyboard-scope>
                <p>Codex 会围绕目标持续执行。可以随时补充指令、暂停，或点击对话中的“停止”。</p>
                {error?<Alert type="error" showIcon title={error}/>:null}
                <label htmlFor={`${id}-objective`}>任务目标</label>
                <Input.TextArea id={`${id}-objective`} value={objective} disabled={acting} autoSize={{minRows:4,maxRows:10}} onChange={event=>setObjective(event.target.value)}/>
                <label htmlFor={`${id}-budget`}>目标 Token 额度（可选）</label>
                <InputNumber id={`${id}-budget`} className="chat-goal-budget" value={budget} min={1} max={Number.MAX_SAFE_INTEGER} precision={0} disabled={acting} placeholder="留空不限" onChange={setBudget}/>
                <p className="chat-task-meta">模型：{settings.model||"尚未选择"}{settings.reasoningEffort?` · ${effortLabel(settings.reasoningEffort)}`:""} · 已选 {settings.skills.length} 个技能 · {settings.access==="full"?"完全访问":"只读访问"}</p>
                {goal?<p className="chat-task-meta">{goalLabels[goal.status]} · 已使用 {goal.tokensUsed.toLocaleString()} Token · {Math.ceil(goal.timeUsedSeconds/60)} 分钟</p>:null}
            </div>
        </AppModal>
        <ChatSchedules provider={provider} scope={scope} settings={settings} open={schedulesOpen} prompt={schedulePrompt} ready={ready} onClose={()=>setSchedulesOpen(false)}/>
    </div>;
}
