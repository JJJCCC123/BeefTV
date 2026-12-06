import type { ChatAccess, ChatImage } from "@/services/api/codex-chat";

export type ChatDraft = {text:string;images:ChatImage[];model:string;effort:string;access?:ChatAccess;skills?:string[]};
type SendUpdate = {sending:boolean;accepted?:{text:string;images:string[]}};

// A scope can be unmounted and reopened while its HTTP submission is pending.
// Keep that pending state and notify the currently mounted panel on acceptance.
export class ChatDraftCache extends Map<string,ChatDraft> {
    private pending = new Set<string>();
    private listeners = new Map<string,Set<(update:SendUpdate)=>void>>();
    isSending(key:string) { return this.pending.has(key); }
    subscribe(key:string,listener:(update:SendUpdate)=>void) {
        const listeners=this.listeners.get(key)??new Set();
        listeners.add(listener);this.listeners.set(key,listeners);
        return ()=>{listeners.delete(listener);if(!listeners.size)this.listeners.delete(key);};
    }
    beginSend(key:string) {
        if(this.pending.has(key))return false;
        this.pending.add(key);this.emit(key,{sending:true});return true;
    }
    finishSend(key:string,accepted?:SendUpdate["accepted"]) {
        this.pending.delete(key);
        const saved=this.get(key);
        if(saved&&accepted)this.set(key,{...saved,text:saved.text===accepted.text?"":saved.text,images:saved.images.filter(image=>!accepted.images.includes(image.id))});
        this.emit(key,{sending:false,accepted});
    }
    private emit(key:string,update:SendUpdate) { this.listeners.get(key)?.forEach(listener=>listener(update)); }
}
