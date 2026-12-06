import { Alert, Button, Spin } from "antd";
import { useEffect, useState } from "react";
import { PaginationBar } from "@/components/layout/workspace-page";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { folderFlowsAPI, type FolderFlowItem, type FolderFlowPage } from "@/services/api/folder-flows";
import { getResourcePlaybackBlob } from "@/services/api/resources";
import { http } from "@/services/api/request";

export const labels: Record<string, string> = { draft: "待启动", running: "处理中", dispatching: "提交中", pending: "等待中", paused: "已暂停", succeeded: "已完成", failed: "失败", needs_review: "待核对", completed: "已完成", completed_with_errors: "部分失败", unavailable:"记录不可读" };
export const filename = (path: string) => path.split(/[\\/]/).pop() || path;

export function ResultPoster({ resourceId }: { resourceId: string }) {
    const [url, setUrl] = useState("");
    useEffect(() => {
        const controller = new AbortController(); let ownedURL = "";
        setUrl("");
        void http.raw<Blob>({ method: "GET", url: `/resources/${encodeURIComponent(resourceId)}/asset/poster.jpg?variant=poster`, responseType: "blob", signal: controller.signal, timeout: 30_000 }).then(response => {
            if (controller.signal.aborted) return;
            ownedURL = URL.createObjectURL(response.data); setUrl(ownedURL);
        }).catch(() => { /* A missing cover leaves the explicit play control available. */ });
        return () => { controller.abort(); if (ownedURL) URL.revokeObjectURL(ownedURL); };
    }, [resourceId]);
    return url ? <img src={url} alt="成片封面" onError={() => setUrl("")} /> : null;
}

export function ResultVideo({ resourceId }: { resourceId: string }) {
    const [url, setUrl] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController(); let objectURL = "";
        void getResourcePlaybackBlob(`resource:${resourceId}`, { signal: controller.signal }).then(blob => {
            if (!blob || controller.signal.aborted) return;
            objectURL = URL.createObjectURL(blob); setUrl(objectURL);
        }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取成片失败"); });
        return () => { controller.abort(); if (objectURL) URL.revokeObjectURL(objectURL); };
    }, [resourceId]);
    return error ? <Alert type="error" title={error} /> : url ? <video controls src={url} aria-label="制作成片预览" onError={()=>setError("成片暂时无法播放，请进入画布检查资源")} /> : <Spin aria-label="读取制作成片" />;
}

export function FlowDetails({ id, onClose, onOpenCanvas }: { id: string; onClose: () => void; onOpenCanvas: (id: string) => void }) {
    const [page, setPage] = useState(1);
    const [data, setData] = useState<FolderFlowPage>();
    const [error, setError] = useState("");
    const [operationError,setOperationError]=useState("");
    const [loading, setLoading] = useState(true);
    const [pending, setPending] = useState("");
    const [retry, setRetry] = useState(0);
    const [preview, setPreview] = useState("");
    useEffect(() => {
        const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
        setLoading(true); setError(""); setData(undefined); setPreview("");
        const read = async () => {
            try { const result = await folderFlowsAPI.read(id, page, controller.signal); if (!controller.signal.aborted) { setData(result); setError(""); } }
            catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取制作记录失败"); }
            finally { if (!controller.signal.aborted) setLoading(false); }
            if (!controller.signal.aborted) timer = setTimeout(() => void read(), 2000);
        };
        void read(); return () => { controller.abort(); clearTimeout(timer); };
    }, [id, page, retry]);
    const resume = async (item: FolderFlowItem) => {
        if (pending) return; setPending(item.id); setOperationError("");
        try { await folderFlowsAPI.action(id, "continue-item", item.id); setRetry(value => value + 1); }
        catch (cause) { setOperationError(cause instanceof Error ? cause.message : "继续素材失败"); }
        finally { setPending(""); }
    };
    return <AppDrawer open title={data?.flow.name || "制作记录"} onClose={onClose} size="min(680px, 100vw)" rootClassName="folder-flow-details" footer={data ? <PaginationBar current={page} pageSize={20} total={data.total} onChange={value => setPage(value)} pageSizeOptions={[20]} itemLabel="条素材" /> : null}>
        <div data-canvas-keyboard-scope>
            {error ? <Alert showIcon type="error" title={error} action={<Button size="small" onClick={() => setRetry(value => value + 1)}>重试</Button>} /> : null}
            {operationError?<Alert showIcon type="error" title={operationError}/>:null}
            {loading ? <Spin aria-label="读取制作记录" /> : null}
            {data?.flow.items.map(item => <article className="folder-flow-item" key={item.id}>
                <div className="folder-flow-item-heading"><span>{data.flow.folders[item.folderIndex]?.name} · 第 {item.round} 轮 · 第 {item.number} 条</span><span>{labels[item.status] || item.status}</span></div>
                <p title={item.source}>{filename(item.source)}</p>
                <p>当前步骤：{labels[item.stage] || item.stage}</p>
                {item.error ? <Alert type="error" showIcon title={item.error} /> : null}
                {item.review ? <p>复核：{item.review}</p> : null}
                {item.taskIds.length ? <details><summary>原任务记录</summary>{item.taskIds.map(task => <p key={task}>{task}</p>)}</details> : null}
                <div className="folder-flow-item-actions">
                    <Button size="small" onClick={() => { onOpenCanvas(item.canvasId); onClose(); }}>画布对话</Button>
                    {item.status === "failed" || item.status === "needs_review" ? <Button size="small" disabled={Boolean(pending)} loading={pending === item.id} onClick={() => void resume(item)}>继续此条</Button> : null}
                    {item.resultResourceId ? <Button size="small" aria-pressed={preview === item.resultResourceId} onClick={() => setPreview(value => value === item.resultResourceId ? "" : item.resultResourceId!)}>查看成片</Button> : null}
                </div>
                {preview && preview === item.resultResourceId ? <ResultVideo key={preview} resourceId={preview} /> : null}
            </article>)}
        </div>
    </AppDrawer>;
}


