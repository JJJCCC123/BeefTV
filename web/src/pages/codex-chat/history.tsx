import { Alert, Button, Spin, Tag } from "antd";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { PaginationBar } from "@/components/layout/workspace-page";
import { AppModal } from "@/components/ui/product/app-modal";
import { localChatAPI, type ChatHistoryItem, type ChatHistoryPage, type CodexSession, type LocalChatProvider } from "@/services/api/codex-chat";
import { ChatMessageContent } from "./message";
import { ChatDispatchReturns } from "./dispatch-returns";

export function ChatHistory({ provider, scope, busy, restoring, operationError, onClose, onRestore, onOpenCanvas }: {
    provider: LocalChatProvider;
    scope: string;
    busy: boolean;
    restoring: boolean;
    operationError: string;
    onClose: () => void;
    onRestore: (id: string) => Promise<boolean>;
    onOpenCanvas?: (id: string, draft?: string) => void;
}) {
    const api = localChatAPI(provider);
    const name = provider === "codex" ? "Codex" : "WorkBuddy";
    const [page, setPage] = useState(1);
    const [data, setData] = useState<ChatHistoryPage>();
    const [selected, setSelected] = useState<ChatHistoryItem>();
    const [preview, setPreview] = useState<CodexSession>();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(""); setPreview(undefined);
        const read = selected ? api.historySession(scope, selected.id, controller.signal).then(value => {
            if (!controller.signal.aborted) setPreview(value);
        }) : api.history(scope, page, controller.signal).then(value => {
            if (!controller.signal.aborted) setData(value);
        });
        void read.catch(cause => {
            if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取历史对话失败");
        }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [api, scope, page, selected, retry]);

    return <AppModal flush open title={`${name} 历史对话`} className="local-cli-chat chat-history-modal" width={760}
        onCancel={() => { if (!restoring) onClose(); }} closable={!restoring} keyboard={!restoring} mask={{ closable: !restoring }}
        footer={<>
            <Button disabled={restoring} onClick={onClose}>关闭</Button>
            {selected && !selected.current ? <Button type="primary" loading={restoring} disabled={busy || !preview || loading || Boolean(error)} onClick={async () => { if (await onRestore(selected.id)) onClose(); }}>继续此对话</Button> : null}
        </>}>
        <div className="chat-history-body" data-canvas-keyboard-scope>
            <div className="chat-history-toolbar">
                {selected ? <Button size="small" icon={<ArrowLeft className="size-4" />} disabled={restoring} onClick={() => setSelected(undefined)}>返回列表</Button> : null}
                <span>{scope === "workspace" ? "工作区对话" : "当前画布的对话"}</span>
                <Button size="small" disabled={loading || restoring} onClick={() => setRetry(value => value + 1)}>刷新</Button>
            </div>
            {error || operationError ? <Alert type="error" showIcon title={error || operationError} /> : null}
            {selected ? <p className="chat-history-title">{selected.title}</p> : null}
            <div className="chat-history-scroll" aria-busy={loading} data-canvas-wheel-scroll>
                {loading ? <div className="chat-history-placeholder"><Spin aria-label="读取历史对话" /></div> : error ? null : selected ? <div role="log" aria-label="历史对话内容" className="chat-history-messages">
                    {preview?.messages.map((message, index) => <ChatMessageContent key={index} message={message} provider={provider} scope={scope} />)}
                    {preview?.dispatches?.length && onOpenCanvas ? <ChatDispatchReturns receipts={preview.dispatches} provider={provider} onOpenCanvas={(id,draft)=>{onClose();onOpenCanvas(id,draft);}} /> : null}
                </div> : data?.items.length ? <ul className="chat-history-list" aria-label="历史对话列表">
                    {data.items.map(item => <li key={item.id}>
                        <button type="button" className="chat-history-item" title={item.title} disabled={item.unavailable} onClick={() => { setPreview(undefined); setLoading(true); setSelected(item); }}>
                            <span className="chat-history-item-heading"><span className="chat-history-item-title">{item.title}</span>{item.current ? <Tag>当前</Tag> : null}</span>
                            <span className="chat-history-meta"><time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString()}</time>{item.unavailable ? " · 记录暂不可读" : ` · ${item.messageCount} 条消息`}</span>
                        </button>
                    </li>)}
                </ul> : <p className="chat-history-placeholder">这里还没有历史对话。</p>}
            </div>
            {!selected && !loading && !error && data ? <PaginationBar current={page} pageSize={20} total={data.total} pageSizeOptions={[20]} onChange={setPage} /> : null}
            {selected && !selected.current && busy ? <p className="chat-history-meta">请先停止当前回复，再切换对话。</p> : null}
        </div>
    </AppModal>;
}
