import type { ChatMessage, LocalChatProvider } from "@/services/api/codex-chat";
import { ChatImages } from "./images";
import { Alert } from "antd";
import { UserInputReceipt } from "./user-input";

export function ChatMessageContent({message,provider,scope,busy=false}:{message:ChatMessage;provider:LocalChatProvider;scope:string;busy?:boolean}) {
    return <article data-role={message.role} className="chat-message rounded-[var(--r-md)] border border-[var(--border)] p-3">
        <p className="chat-message-label mb-2 text-xs text-[var(--user-ink-muted)]">{message.role==="user"?"你":provider==="codex"?"Codex":"WorkBuddy"}{message.dispatchId?" · 来自全局派发":""}</p>
        {message.images?.length?<ChatImages provider={provider} scope={scope} images={message.images}/>:null}
        <div className="chat-message-body whitespace-pre-wrap leading-6">{message.userInput?<UserInputReceipt record={message.userInput} text={message.text}/>:message.text||(message.role==="assistant"&&!message.error?(busy?"正在思考…":"本轮未产生文本回复"):"")}</div>
        {message.error?<Alert type="error" showIcon title={message.error}/>:null}
    </article>;
}
