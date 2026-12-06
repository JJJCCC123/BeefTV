import { Alert, Button, Spin } from "antd";
import { useEffect, useState } from "react";
import { localChatAPI, type ChatDispatchReceipt, type CodexSession, type LocalChatProvider } from "@/services/api/codex-chat";
import { ChatMessageContent } from "./message";

export function ChatDispatchReturns({receipts,provider,onOpenCanvas}:{receipts:ChatDispatchReceipt[];provider:LocalChatProvider;onOpenCanvas:(id:string,draft?:string)=>void}) {
    return <section className="chat-dispatch-list" aria-label="画布派发与返回">
        <p className="text-sm font-medium">画布派发与返回</p>
        {receipts.map((receipt,index)=><DispatchReturn key={receipt.id} receipt={receipt} provider={provider} onOpenCanvas={onOpenCanvas} initialOpen={index>=receipts.length-3}/>)}
    </section>;
}

function DispatchReturn({receipt,provider,onOpenCanvas,initialOpen}:{receipt:ChatDispatchReceipt;provider:LocalChatProvider;onOpenCanvas:(id:string,draft?:string)=>void;initialOpen:boolean}) {
    const [open,setOpen]=useState(initialOpen);
    const [data,setData]=useState<CodexSession>();
    const [error,setError]=useState("");
    const [retry,setRetry]=useState(0);
    useEffect(()=>{
        if(!open||receipt.state!=="sent"||receipt.action!=="send")return;
        const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
        const read=async()=>{
            try {
                const value=await localChatAPI(provider).conversation(receipt.canvasId,receipt.conversationId,controller.signal);
                if(controller.signal.aborted)return;
                setData(value);setError("");
                if(value.busy)timer=setTimeout(()=>void read(),1200);
            } catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:"读取原对话失败");}
        };
        void read();
        return ()=>{controller.abort();clearTimeout(timer);};
    },[open,provider,receipt.canvasId,receipt.conversationId,receipt.state,receipt.action,retry]);
    const id=receipt.sourceConversationId+"/"+receipt.id;
    const start=data?.messages.findIndex(message=>message.dispatchId===id)??-1;
    const following=start<0?[]:data!.messages.slice(start+1);
    const next=following.findIndex(message=>message.role==="user");
    const replies=next<0?following:following.slice(0,next);
    const pending=receipt.state!=="sent";
    const label=receipt.state==="failed"?"未发送":receipt.state==="uncertain"?"待核对":receipt.state==="preparing"?"派发待确认":receipt.action==="stop"?"已请求停止回复":data?.busy&&next<0?"已接收 · 回复中":"已接收";
    return <article className="chat-dispatch-card" data-state={pending?"attention":"received"}>
        <div className="chat-dispatch-heading">
            <button type="button" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>{receipt.canvasTitle||receipt.canvasId} · {label}</button>
            <Button size="small" onClick={()=>onOpenCanvas(receipt.canvasId)}>进入画布对话</Button>
        </div>
        {receipt.error?<p className="chat-dispatch-error" role="alert">{receipt.error}</p>:null}
        {open?<>
            {receipt.text?<div className="chat-dispatch-prompt">{receipt.text}</div>:null}
            {pending&&receipt.action==="send"?<Button size="small" onClick={()=>onOpenCanvas(receipt.canvasId,receipt.text)}>带入原文继续</Button>:null}
            {error?<Alert type="error" title={error} action={<Button size="small" onClick={()=>setRetry(value=>value+1)}>重试读取</Button>}/>:null}
            {!pending&&receipt.action==="send"&&!data&&!error?<Spin aria-label="读取画布原始返回"/>:null}
            {replies.map((message,index)=><ChatMessageContent key={index} message={message} provider={provider} scope={receipt.canvasId} busy={data?.busy&&next<0}/>)}
            {data&&start<0?<p>原记录中尚未找到这条指令，请进入画布核对。</p>:null}
            {data?.error&&next<0&&!replies.some(message=>message.error===data.error)?<Alert type="error" title={data.error}/>:null}
        </>:null}
    </article>;
}
