import { Alert, Button, Input, Spin } from "antd";
import { LayoutGrid, LoaderCircle, MessageSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { localChatAPI, type CanvasChatPage, type CanvasChatSummary } from "@/services/api/codex-chat";

const pageSize = 20;

export function CanvasChatPicker({ scope, query, folderId, onQueryChange, onSelect, onGlobal, onClose }: {
    scope: string;
    query: string;
    folderId: string;
    onQueryChange: (query: string) => void;
    onSelect: (canvas: CanvasChatSummary, index: number) => void;
    onGlobal: () => void;
    onClose: () => void;
}) {
    const [data, setData] = useState<CanvasChatPage>();
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);
    const loadNext = useRef(() => {});
    const list = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const controller = new AbortController();
        let pending = false, page = 1, total = Infinity;
        setData(undefined); setError(""); setLoading(true);
        if (list.current) list.current.scrollTop = 0;
        const read = async () => {
            if (pending || (page - 1) * pageSize >= total) return;
            pending = true; setLoading(true); setError("");
            const requestedPage = page;
            try {
                const value = await localChatAPI("codex").canvases(query, page, controller.signal, { folderId, pageSize });
                if (controller.signal.aborted) return;
                setData(prior => ({ ...value, items: requestedPage === 1 ? value.items : [...(prior?.items ?? []), ...value.items] }));
                total = value.total; page++;
            } catch (cause) {
                if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取画布对话失败");
            } finally {
                if (!controller.signal.aborted) { pending = false; setLoading(false); }
            }
        };
        const debounce = setTimeout(() => void read(), 180);
        loadNext.current = () => void read();
        return () => { controller.abort(); clearTimeout(debounce); loadNext.current = () => {}; };
    }, [query, folderId]);

    const more = Boolean(data && data.items.length < data.total);
    return <section id="codex-control-canvas-picker" className="codex-canvas-picker" aria-label="选择画布对话" data-canvas-keyboard-scope onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
    }}>
        <Button icon={<LayoutGrid className="size-4" />} aria-pressed={scope === "workspace"} onClick={onGlobal}>全部画布 · 全局对话</Button>
        <Input.Search autoFocus aria-label="搜索画布" placeholder={folderId ? "搜索当前分类画布" : "搜索全部画布"} allowClear value={query} onChange={event => onQueryChange(event.target.value)} />
        <div ref={list} className="codex-canvas-picker-list" role="region" aria-label="画布对话列表" aria-busy={loading} tabIndex={0} onScroll={event => {
            const element = event.currentTarget;
            if (more && !error && element.scrollHeight - element.scrollTop - element.clientHeight < 72) loadNext.current();
        }}>
            {data?.items.map((item, index) => <button type="button" key={item.canvasId} className="codex-canvas-picker-item" aria-pressed={scope === item.canvasId} aria-label={`进入 ${item.title} 的画布对话`} onClick={() => onSelect(item, index)}>
                <MessageSquare className="size-4" aria-hidden="true" />
                <span><strong>{item.title}</strong><small>{item.error || item.progress || `${item.messageCount} 条消息`}</small></span>
                <span className="codex-canvas-picker-status">{item.busy ? <LoaderCircle className="chat-progress-spinner size-3.5" aria-hidden="true" /> : null}{item.error ? "需处理" : item.busy ? "回复中" : item.messageCount ? "空闲" : "未开始"}</span>
            </button>)}
            {loading ? <Spin aria-label="读取画布列表" /> : null}
            {error ? <Alert type="error" showIcon title={error} action={<Button size="small" onClick={() => loadNext.current()}>重试</Button>} /> : null}
            {!loading && !error && !data?.items.length ? <p className="codex-control-empty">{query ? "没有匹配的画布。" : folderId ? "这个分类里还没有画布。" : "还没有已保存的画布。"}</p> : null}
            {more && !loading && !error ? <Button size="small" type="text" onClick={() => loadNext.current()}>加载更多画布</Button> : null}
        </div>
    </section>;
}
