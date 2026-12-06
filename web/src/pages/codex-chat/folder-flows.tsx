import { Alert, Button, Checkbox, Input, Select, Spin } from "antd";
import { ArrowUpRight, Check, CircleAlert, Folder, LoaderCircle, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { PaginationBar } from "@/components/layout/workspace-page";
import { folderFlowsAPI, type FlowDashboard, type FlowDashboardQuery, type FlowPlan } from "@/services/api/folder-flows";
import { filename, FlowDetails, labels, ResultPoster, ResultVideo } from "./folder-flow-details";

export function FlowStatus({ status }: { status: string }) {
    const running = status === "running" || status === "dispatching";
    const failed = status === "failed" || status === "needs_review" || status === "unavailable";
    const done = status === "succeeded" || status === "completed";
    return <span className="codex-control-status" data-state={running ? "running" : failed ? "error" : done ? "done" : "idle"}>
        {running ? <LoaderCircle className="chat-progress-spinner" aria-hidden="true" /> : failed ? <CircleAlert aria-hidden="true" /> : done ? <Check aria-hidden="true" /> : null}{labels[status] || status}
    </span>;
}

export function FolderFlowOverview({ onOpenCanvas, scope }: { onOpenCanvas: (id: string, text?: string) => void; scope: string }) {
    const [query, setQuery] = useState<FlowDashboardQuery>({ id: "", q: "", onlyErrors: false, page: 1, kind: "results", entryPage: 1 });
    const [data, setData] = useState<FlowDashboard>();
    const [error, setError] = useState("");
    const [operationError, setOperationError] = useState("");
    const [loading, setLoading] = useState(true);
    const [selected, setSelected] = useState("");
    const [pending, setPending] = useState(false);
    const [retry, setRetry] = useState(0);
    const [preview, setPreview] = useState("");
    const lock = useRef(false);
    const mounted = useRef(true);
    const navigate = useNavigate();
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    useEffect(() => {
        const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
        setLoading(true); setData(undefined); setError(""); setPreview("");
        const read = async () => {
            try {
                const value = await folderFlowsAPI.dashboard(query, controller.signal);
                if (!controller.signal.aborted) { setData(value); setError(""); }
            } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取批次总览失败"); }
            finally { if (!controller.signal.aborted) setLoading(false); }
            if (!controller.signal.aborted) timer = setTimeout(() => void read(), 2000);
        };
        const debounce = setTimeout(() => void read(), 180);
        return () => { controller.abort(); clearTimeout(timer); clearTimeout(debounce); };
    }, [query, retry]);
    const change = (update: Partial<FlowDashboardQuery>) => setQuery(value => ({ ...value, page: 1, entryPage: 1, ...update }));
    const plans = data?.plans.filter(plan => !query.id || plan.id === query.id) ?? [];
    const runningPlans = plans.filter(plan => plan.status === "running");
    const resumable = plans.filter(plan => plan.status === "paused");
    const control = async (targets: FlowPlan[], action: "pause" | "resume") => {
        if (lock.current) return;
        lock.current = true; setPending(true); setOperationError("");
        const failures: string[] = [];
        for (const plan of targets) {
            try { await folderFlowsAPI.action(plan.id, action); }
            catch (cause) { failures.push(`${plan.name}：${cause instanceof Error ? cause.message : "操作失败"}`); }
        }
        lock.current = false;
        if (mounted.current) { setOperationError(failures.join("；")); setPending(false); setRetry(value => value + 1); }
    };
    const selectedPlan = plans.length === 1 ? plans[0] : undefined;
    return <section className="folder-flow-dashboard" aria-label="批次总览" aria-busy={loading}>
        <div className="codex-control-section-heading">
            <div className="codex-control-section-title"><h2>批次总览</h2><span>{data ? `${data.folderCount} 个文件夹 · ${data.planCount} 个计划` : "读取制作计划…"}</span></div>
            <div className="codex-control-inline-actions">
                {selectedPlan ? <Button size="small" onClick={() => setSelected(selectedPlan.id)}>全部记录</Button> : null}
                {runningPlans.length ? <Button size="small" icon={<Pause className="size-3.5" />} loading={pending} disabled={pending} onClick={() => void control(runningPlans, "pause")}>{runningPlans.length > 1 ? "暂停全部后续" : "暂停后续"}</Button> : resumable.length ? <Button size="small" icon={<Play className="size-3.5" />} loading={pending} disabled={pending} onClick={() => void control(resumable, "resume")}>继续队列</Button> : null}
            </div>
        </div>
        <dl className="folder-flow-metrics">
            <div><dt>当前轮次</dt><dd>{data?.planCount ? data.planCount > 1 ? "多个计划" : `${data.round} / ${data.rounds}` : "—"}</dd></div>
            <div data-tone="running"><dt>运行中</dt><dd>{data?.running ?? "—"}</dd></div>
            <div data-tone="error"><dt>待处理</dt><dd>{data?.failed ?? "—"}</dd></div>
            <div data-tone="done"><dt>累计完成</dt><dd>{data ? <>{data.completed}<span> / {data.total}</span></> : "—"}</dd></div>
        </dl>
        {error ? <Alert showIcon type="error" title={error} action={<Button size="small" onClick={() => setRetry(value => value + 1)}>重试总览</Button>} /> : null}
        {operationError ? <Alert showIcon type="error" title={operationError} /> : null}
        {plans.filter(plan => plan.error).map(plan => <Alert key={plan.id} showIcon type="error" title={`${plan.name}：${plan.error}`} />)}
        <div className="folder-flow-filters">
            <Select aria-label="制作计划筛选" value={query.id} onChange={id => change({ id })} options={[{ value: "", label: "全部文件夹" }, ...(data?.plans ?? []).map(plan => ({ value: plan.id, label: plan.name }))]} />
            <Checkbox checked={query.onlyErrors} onChange={event => change({ onlyErrors: event.target.checked })}>只看异常</Checkbox>
            <Input.Search aria-label="搜索制作文件夹或视频" placeholder="搜索文件夹 / 视频" value={query.q} allowClear onChange={event => change({ q: event.target.value })} />
        </div>
        <div className="codex-control-table-wrap">
            <table className="codex-control-table folder-flow-table" aria-label="文件夹制作进度">
                <thead><tr><th>文件夹 / 画布</th><th>当前原视频</th><th>轮次</th><th>当前步骤</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>{data?.rows.map(row => <tr key={`${row.flowId}:${row.folderIndex}`} data-selected={scope === row.canvasId}>
                    <th scope="row"><button type="button" className="codex-control-folder-link" title={`${row.flowName} / ${row.name}`} onClick={() => onOpenCanvas(row.canvasId)}><Folder aria-hidden="true" /><span>{row.name}</span></button></th>
                    <td title={row.current?.source}>{row.current ? filename(row.current.source) : "—"}</td>
                    <td>{row.current ? `${row.current.round} / ${row.rounds}` : `— / ${row.rounds}`}</td>
                    <td>{row.current ? labels[row.current.stage] || row.current.stage : "未开始"}</td>
                    <td><FlowStatus status={row.flowStatus === "paused" && row.current?.status === "pending" ? "paused" : row.current?.status || row.flowStatus} />{row.failed > 0 ? <button type="button" className="folder-flow-error-link" onClick={() => setSelected(row.flowId)}>{row.failed} 条待处理</button> : null}</td>
                    <td><div className="codex-control-inline-actions"><Button type="link" size="small" onClick={() => setSelected(row.flowId)}>记录</Button><Button type="text" size="small" aria-label={`进入 ${row.name} 的画布对话`} title="画布对话" icon={<ArrowUpRight className="size-4" />} onClick={() => onOpenCanvas(row.canvasId)} /></div></td>
                </tr>)}</tbody>
            </table>
        </div>
        {loading && !data ? <Spin aria-label="读取批次总览" /> : null}
        {!loading && !error && !data?.rowTotal ? <div className="codex-control-empty">{data?.plans.length ? "没有符合条件的制作记录。" : "还没有文件夹制作计划。在右侧全局对话中配置文件夹后，这里会显示实际进度。"}</div> : null}
        {data ? <PaginationBar current={query.page} pageSize={10} total={data.rowTotal} onChange={page => setQuery(value => ({ ...value, page }))} pageSizeOptions={[10]} itemLabel="个文件夹" /> : null}
        <div className="folder-flow-tabs" role="tablist" aria-label="制作结果视图">
            {([{ value: "results", label: "生成结果" }, { value: "activity", label: "统一返回" }, { value: "errors", label: "异常" }] as const).map(tab => <button role="tab" type="button" aria-selected={query.kind === tab.value} key={tab.value} onClick={() => change({ kind: tab.value })}>{tab.label}{data && tab.value !== "activity" ? <span>{tab.value === "results" ? data.completed : data.failed}</span> : null}</button>)}
        </div>
        <div role="tabpanel" aria-label={query.kind === "results" ? "生成结果" : query.kind === "errors" ? "异常" : "统一返回"}>
            <div className="folder-flow-results">{data?.entries.map(entry => <article className="folder-flow-result" key={`${entry.flowId}:${entry.item.id}`}>
                {query.kind === "results" && entry.item.resultResourceId ? <div className="folder-flow-result-media">{preview === entry.item.resultResourceId ? <ResultVideo key={preview} resourceId={preview} /> : <button type="button" aria-label={`预览 ${entry.folderName} ${filename(entry.item.source)} 成片`} onClick={() => setPreview(entry.item.resultResourceId!)}><ResultPoster key={entry.item.resultResourceId} resourceId={entry.item.resultResourceId}/><Play aria-hidden="true" /><span>播放成片</span></button>}</div> : null}
                <div className="folder-flow-result-body"><h3 title={entry.item.source}>{entry.folderName} / {filename(entry.item.source)}</h3><p>第 {entry.item.round} 轮 · {labels[entry.item.stage] || entry.item.stage}</p>
                    {entry.item.error ? <p className="folder-flow-result-error">{entry.item.error}</p> : entry.item.review ? <p>{entry.item.review}</p> : null}
                    <div className="codex-control-inline-actions"><Button type="link" size="small" onClick={() => { onOpenCanvas(entry.item.canvasId); }}>画布对话</Button><Button type="link" size="small" onClick={() => navigate(`/canvas/${encodeURIComponent(entry.item.canvasId)}`)}>打开画布</Button>{query.kind !== "results" ? <Button type="link" size="small" onClick={() => setSelected(entry.flowId)}>查看记录</Button> : null}</div>
                </div>
            </article>)}</div>
            {!loading && !error && !data?.entries.length ? <p className="codex-control-empty">{query.kind === "results" ? "暂无已完成的成片。" : query.kind === "errors" ? "暂无异常记录。" : "暂无制作返回记录。"}</p> : null}
            {data ? <PaginationBar current={query.entryPage} pageSize={6} total={data.entryTotal} onChange={entryPage => setQuery(value => ({ ...value, entryPage }))} pageSizeOptions={[6]} itemLabel="条记录" /> : null}
        </div>
        {selected ? <FlowDetails key={selected} id={selected} onClose={() => setSelected("")} onOpenCanvas={onOpenCanvas} /> : null}
    </section>;
}
