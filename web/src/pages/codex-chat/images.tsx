import { Button } from "antd";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { localChatAPI, type LocalChatProvider, type ChatImage } from "@/services/api/codex-chat";

export function ChatImages({provider,scope,images,onRemove}:{provider:LocalChatProvider;scope:string;images:ChatImage[];onRemove?:(id:string)=>void}) {
    return <div className="my-2 flex flex-wrap gap-2">{images.map(image=><ChatImagePreview key={image.id} provider={provider} scope={scope} image={image} onRemove={onRemove}/>)}</div>;
}
function ChatImagePreview({provider,scope,image,onRemove}:{provider:LocalChatProvider;scope:string;image:ChatImage;onRemove?:(id:string)=>void}) {
    const [url,setUrl]=useState("");
    const [error,setError]=useState(false);
    useEffect(()=>{
        const controller=new AbortController();let local="";setUrl("");setError(false);
        void localChatAPI(provider).readImage(scope,image.id,controller.signal).then(blob=>{if(!controller.signal.aborted){local=URL.createObjectURL(blob);setUrl(local);}}).catch(()=>{if(!controller.signal.aborted)setError(true);});
        return ()=>{controller.abort();if(local)URL.revokeObjectURL(local);};
    },[provider,scope,image.id]);
    return <div className="relative rounded-[var(--r-md)] border border-[var(--border)] p-1">{url?<a href={url} target="_blank" rel="noreferrer" title={image.name}><img src={url} alt={image.name} className="h-20 max-w-40 object-contain"/></a>:<span className="text-xs">{error?"图片读取失败":image.name}</span>}{onRemove?<Button size="small" aria-label={`移除 ${image.name}`} icon={<X className="size-3"/>} onClick={()=>onRemove(image.id)}/>:null}</div>;
}
