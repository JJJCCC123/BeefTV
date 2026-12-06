import { Alert, App, Button, Dropdown, Input, Select, Spin } from "antd";
import { ArrowUpRight, Check, CircleAlert, Folder, FolderPlus, LoaderCircle, Maximize, MessageSquare, MoreHorizontal, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { PaginationBar } from "@/components/layout/workspace-page";
import { AppModal } from "@/components/ui/product/app-modal";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { CanvasMonitorPreview } from "@/components/canvas/canvas-monitor-preview";
import { CanvasDeleteConfirmation } from "@/components/canvas/canvas-delete-confirmation";
import { monitorCanvasState, type MonitorFocus } from "@/lib/canvas/canvas-monitor-preview";
import { createCanvasLibraryFolder } from "@/lib/canvas/canvas-folder-storage";
import { folderFlowsAPI } from "@/services/api/folder-flows";
import { loadCanvasProjectForEditing } from "@/services/local-workspace-sync";
import { persistCanvasDocument } from "@/services/local-workspace-repository";
import { deleteWorkspaceCanvasProjects } from "@/services/workspace-project-repository";
import { FolderFlowOverview } from "./folder-flows";
import { labels, ResultPoster } from "./folder-flow-details";
import { canvasOverviewPageSize, useCanvasOverview, type CanvasOverviewLocation } from "./use-canvas-overview";
import "./canvas-overview.css";

export function CanvasOverview({ scope, onOpenChat, location, onLocationChange, onCanvasDeleted }: { scope: string; onOpenChat: (id: string, text?: string, name?: string) => void; location: CanvasOverviewLocation; onLocationChange: (location: CanvasOverviewLocation) => void; onCanvasDeleted: (id: string) => void }) {
    const { message } = App.useApp();
    const { folderId, query, page } = location;
    const [retry, setRetry] = useState(0);
    const [focus, setFocus] = useState<MonitorFocus>("all");
    const [records, setRecords] = useState(false);
    const [folderOpen, setFolderOpen] = useState(false);
    const [folderName, setFolderName] = useState("");
    const [moving, setMoving] = useState<{ id: string; title: string; folderId: string }>();
    const [deleting, setDeleting] = useState<{ id: string; title: string }>();
    const [pending, setPending] = useState(false);
    const [operationError, setOperationError] = useState("");
    const locked = useRef(false);
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const navigate = useNavigate();
    const view = useCanvasOverview(query, folderId, page, retry);
    const rows = view.data?.items ?? [];
    const lastPage = view.data ? Math.max(1, Math.ceil(view.data.total / canvasOverviewPageSize)) : page;
    useEffect(() => { if (page > lastPage) onLocationChange({ ...location, page: lastPage }); }, [page, lastPage, location, onLocationChange]);
    const states = rows.map(row => monitorCanvasState(view.previews[row.canvasId]?.project?.nodes ?? [], row.busy, row.error || view.previews[row.canvasId]?.error || view.flows.flatMap(flow => flow.current).find(item => item.canvasId === row.canvasId && item.error)?.error));
    const activeFlows = view.flows.filter(flow => flow.status === "running");
    const pausedFlows = view.flows.filter(flow => flow.status === "paused");
    const refresh = () => setRetry(value => value + 1);
    const mutate = async (operation: () => Promise<void>, success: () => void) => {
        if (locked.current) return;
        locked.current = true; setPending(true); setOperationError("");
        try { await operation(); if (mounted.current) { success(); refresh(); } }
        catch (cause) { if (mounted.current) setOperationError(cause instanceof Error ? cause.message : "操作失败"); }
        finally { locked.current = false; if (mounted.current) setPending(false); }
    };
    const move = async () => {
        if (!moving) return;
        const target = moving;
        if (target.folderId && !view.folders.some(folder => folder.id === target.folderId)) throw new Error("目标文件夹不存在，请重新选择");
        if (!await loadCanvasProjectForEditing(target.id)) throw new Error("画布不存在");
        await persistCanvasDocument(target.id, { folderId: target.folderId || undefined });
    };
    const remove = async () => {
        if (!deleting) return;
        const { id } = deleting;
        await deleteWorkspaceCanvasProjects([id]);
        if (!mounted.current) return;
        onCanvasDeleted(id);
        refresh();
        message.success("画布已删除");
    };
    return <section className="canvas-overview" aria-label="真实画布总览" aria-busy={view.loading}>
        <div className="canvas-overview-heading"><div><h2>画布总览 <span>{view.data ? `${view.data.total} 个画布` : "读取中…"}</span></h2><div className="canvas-overview-counts"><span>本页</span><span data-state="running">运行中 {states.filter(state => state.state === "running").length}</span><span data-state="error">需处理 {states.filter(state => state.state === "error").length}</span><span>空闲 {states.filter(state => state.state === "idle").length}</span></div></div><div className="canvas-overview-actions"><Button size="small" onClick={() => setRecords(true)}>制作记录</Button>{activeFlows.length || pausedFlows.length ? <Button size="small" disabled={pending} loading={pending} icon={activeFlows.length ? <Pause className="size-3.5" /> : <Play className="size-3.5" />} onClick={() => void mutate(async () => { for (const flow of activeFlows.length ? activeFlows : pausedFlows) await folderFlowsAPI.action(flow.id, activeFlows.length ? "pause" : "resume"); }, () => undefined)}>{activeFlows.length ? "暂停后续" : "继续队列"}</Button> : null}</div></div>
        <div className="canvas-overview-toolbar"><Select aria-label="按文件夹分类" value={folderId} onChange={value => onLocationChange({ ...location, folderId: value, page: 1 })} options={[{ value: "", label: "全部文件夹" }, { value: "__unfiled__", label: "未分类" }, ...view.folders.map(folder => ({ value: folder.id, label: folder.name }))]} /><Button size="small" icon={<FolderPlus className="size-3.5" />} onClick={() => { setOperationError(""); setFolderName(""); setFolderOpen(true); }}>新建文件夹</Button><div className="canvas-overview-focus" role="group" aria-label="预览取景"><button type="button" aria-pressed={focus === "all"} onClick={() => setFocus("all")}>全部内容</button><button type="button" aria-pressed={focus === "task"} onClick={() => setFocus("task")}>当前任务</button></div><Input.Search aria-label="搜索全部画布" allowClear value={query} placeholder="搜索画布" onChange={event => onLocationChange({ ...location, query: event.target.value, page: 1 })} /></div>
        {view.error || view.folderError || view.flowError ? <Alert showIcon type="error" title={[view.error, view.folderError, view.flowError].filter(Boolean).join("；")} action={<Button size="small" onClick={refresh}>重试</Button>} /> : null}
        {operationError && !folderOpen && !moving ? <Alert type="error" showIcon title={operationError} /> : null}
        <div className="canvas-overview-grid" data-count={rows.length}>
            {rows.map((row, index) => {
                const read = view.previews[row.canvasId];
                const state = states[index];
                const current = view.flows.flatMap(flow => flow.current).find(item => item.canvasId === row.canvasId);
                const error = read?.error || row.error || current?.error;
                return <article className="canvas-monitor-card" key={row.canvasId} data-state={state.state} data-selected={scope === row.canvasId} aria-label={`${row.title} 画布窗口`}>
                    <div className="canvas-monitor-card-heading"><Folder className="canvas-monitor-folder-icon" aria-hidden="true" /><div><h3 title={row.title}>{row.title}</h3><span title={view.folders.find(folder => folder.id === row.folderId)?.name || "未分类"}>{view.folders.find(folder => folder.id === row.folderId)?.name || "未分类"}{current ? ` · 第 ${current.round} 轮 · 第 ${current.number} 条` : ` · ${read?.project ? `${read.project.nodes.length} 个节点` : "读取内容…"}`}</span></div><span className="canvas-monitor-badge" data-state={state.state}>{state.state === "running" ? <LoaderCircle className="chat-progress-spinner" /> : state.state === "error" ? <CircleAlert /> : state.state === "done" ? <Check /> : null}{read ? state.label : "读取中"}</span><Dropdown trigger={["click"]} menu={{ items: [
                        { key: "move", label: "移动到文件夹", onClick: () => { setOperationError(""); setMoving({ id: row.canvasId, title: row.title, folderId: row.folderId || "" }); } },
                        { key: "delete", label: "删除画布", danger: true, onClick: () => { setOperationError(""); setDeleting({ id: row.canvasId, title: row.title }); } },
                    ] }}><Button type="text" size="small" icon={<MoreHorizontal className="size-3.5" />} aria-label={`${row.title} 更多操作`} /></Dropdown></div>
                    <button type="button" className="canvas-monitor-open" aria-label={`进入 ${row.title} 的完整画布`} onClick={() => navigate(`/canvas/${encodeURIComponent(row.canvasId)}`)}>{read?.project ? <CanvasMonitorPreview project={read.project} focus={focus} taskIds={current?.taskIds} renderPoster={resourceId => <ResultPoster resourceId={resourceId} />} /> : read?.error ? <span className="canvas-monitor-unavailable">预览不可用，点击进入画布</span> : <Spin aria-label={`读取 ${row.title} 的画布内容`} />}<Maximize className="canvas-monitor-expand" aria-hidden="true" /></button>
                    <div className="canvas-monitor-step"><span>{current ? labels[current.stage] || current.stage : row.progress || (state.running ? `${state.running} 个节点处理中` : state.failed ? `${state.failed} 个节点需处理` : "画布已保存")}</span>{scope === row.canvasId ? <span className="canvas-monitor-current-chat">当前对话</span> : null}</div>
                    {error ? <div role="alert" className="canvas-monitor-error"><span>{error}</span>{read?.error ? <Button type="link" size="small" onClick={refresh}>重试预览</Button> : null}</div> : null}
                    <div className="canvas-monitor-card-footer"><span title={current?.source}>{current?.source ? current.source.split(/[\\/]/).pop() : `${row.messageCount} 条对话记录`}</span><div><Button size="small" icon={<ArrowUpRight className="size-3.5" />} onClick={() => navigate(`/canvas/${encodeURIComponent(row.canvasId)}`)}>进入画布</Button><Button size="small" aria-pressed={scope === row.canvasId} icon={<MessageSquare className="size-3.5" />} aria-label={`进入 ${row.title} 的CX对话`} onClick={() => onOpenChat(row.canvasId, undefined, row.title)}>CX 对话</Button></div></div>
                </article>;
            })}
        </div>
        {view.loading && !view.data ? <Spin aria-label="读取画布总览" /> : null}
        {!view.loading && !view.error && !rows.length ? <p className="codex-control-empty">{query ? "没有匹配的画布。" : folderId ? "这个分类里还没有画布，可从项目列表移动进来。" : "还没有保存的画布，请先在项目中创建。"}</p> : null}
        {view.data ? <PaginationBar current={page} pageSize={canvasOverviewPageSize} total={view.data.total} onChange={value => onLocationChange({ ...location, page: value })} pageSizeOptions={[canvasOverviewPageSize]} itemLabel="个画布" /> : null}
        <AppDrawer open={records} title="制作记录" onClose={() => setRecords(false)} size="min(1000px, 100vw)" rootClassName="codex-control-records"><div className="codex-control-workspace" data-canvas-keyboard-scope><FolderFlowOverview scope={scope} onOpenCanvas={(id, text) => { onOpenChat(id, text); setRecords(false); }} /></div></AppDrawer>
        <AppModal open={folderOpen} title="新建文件夹" confirmLoading={pending} okText="创建" onCancel={() => { if (!pending) setFolderOpen(false); }} onOk={() => { if (!folderName.trim()) { setOperationError("请输入文件夹名称"); return; } void mutate(async () => { await createCanvasLibraryFolder(folderName); }, () => { setFolderOpen(false); }); }}><div data-canvas-keyboard-scope><Input aria-label="文件夹名称" autoFocus maxLength={80} value={folderName} onChange={event => setFolderName(event.target.value)} />{operationError ? <Alert type="error" title={operationError} /> : null}</div></AppModal>
        <AppModal open={Boolean(moving)} title={`移动画布${moving ? `：${moving.title}` : ""}`} confirmLoading={pending} okText="移动" onCancel={() => { if (!pending) setMoving(undefined); }} onOk={() => void mutate(move, () => setMoving(undefined))}><div data-canvas-keyboard-scope><Select aria-label="目标文件夹" value={moving?.folderId} onChange={value => setMoving(prior => prior ? { ...prior, folderId: value } : prior)} options={[{ value: "", label: "未分类" }, ...view.folders.map(folder => ({ value: folder.id, label: folder.name }))]} />{operationError ? <Alert type="error" title={operationError} /> : null}</div></AppModal>
        {deleting ? <CanvasDeleteConfirmation title="删除画布？" description={`将删除画布“${deleting.title}”，里面的节点和连线也会一起移除。`} onConfirm={remove} onCancel={() => setDeleting(undefined)} /> : null}
    </section>;
}
