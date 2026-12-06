import { Alert, App, Button, Input, Spin } from "antd";
import { useEffect, useRef, useState } from "react";
import { connectSkillsManager, getSkillsManager, syncSkillsManager, type ManagerCatalog } from "@/services/api/skills-manager";
import { invalidateAddedSkillsCache } from "@/services/api/skills";
import { ManagerDirectory } from "./manager-directory";

const noSelection = () => undefined;

export function SkillsManagerPanel({ onSynced, onBusyChange }: { onSynced?: () => void; onBusyChange: (busy: boolean) => void }) {
    const { message } = App.useApp();
    const [catalog, setCatalog] = useState<ManagerCatalog>({ root: "", skills: [] });
    const [root, setRoot] = useState("");
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [readError, setReadError] = useState("");
    const submitting = useRef(false);
    const epoch = useRef(0);
    const lifetime = useRef<AbortController | null>(null);
    const onSyncComplete = useRef(onSynced);
    onSyncComplete.current = onSynced;
    const setWorking = (value: boolean) => { setBusy(value); onBusyChange(value); };

    useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        let timer: ReturnType<typeof setTimeout>;
        let first = true;
        let lastSync: string | undefined;
        const poll = async () => {
            const startedAt = epoch.current;
            try {
                if (submitting.current) return;
                const data = await getSkillsManager(controller.signal);
                if (controller.signal.aborted || startedAt !== epoch.current) return;
                setCatalog(data);
                setReadError("");
                if (first) { setRoot(data.root); first = false; }
                if (data.sync?.lastSyncedAt !== lastSync) {
                    invalidateAddedSkillsCache();
                    lastSync = data.sync?.lastSyncedAt;
                    onSyncComplete.current?.();
                }
            } catch (cause) { if (!controller.signal.aborted && startedAt === epoch.current) setReadError(cause instanceof Error ? cause.message : "读取中央库失败"); }
            finally {
                if (!controller.signal.aborted) { setLoading(false); timer = setTimeout(() => void poll(), 3000); }
            }
        };
        void poll();
        return () => { controller.abort(); clearTimeout(timer); };
    }, []);

    const connect = async () => {
        const signal = lifetime.current?.signal;
        if (submitting.current || !signal || signal.aborted) return;
        submitting.current = true;
        epoch.current++;
        setWorking(true); setError("");
        try {
            const data = await connectSkillsManager(root, signal);
            if (signal.aborted) return;
            setCatalog(data); setRoot(data.root); setReadError("");
        } catch (cause) { if (!signal.aborted) setError(cause instanceof Error ? cause.message : "连接失败"); }
        finally { submitting.current = false; if (!signal.aborted) setWorking(false); }
    };

    const syncNow = async () => {
        const signal = lifetime.current?.signal;
        if (submitting.current || !signal || signal.aborted) return;
        submitting.current = true;
        epoch.current++;
        setWorking(true); setError("");
        try {
            const status = await syncSkillsManager(signal);
            const data = await getSkillsManager(signal);
            if (signal.aborted) return;
            setCatalog(data); setReadError("");
            if (status.errors.length) setError(status.errors.join("；"));
            else message.success(`已跟随中央库同步，更新 ${status.updated} 个，撤下 ${status.removed} 个`);
            onSynced?.();
        } catch (cause) { if (!signal.aborted) setError(cause instanceof Error ? cause.message : "同步未完成"); }
        finally { submitting.current = false; if (!signal.aborted) setWorking(false); }
    };
    const sync = catalog.sync;
    const syncError = error || readError || sync?.error || sync?.errors.join("；");
    return <div className="mt-4 flex flex-col gap-3">
        <p className="text-sm text-[var(--user-ink-muted)]">自动跟随 Skills Manager 中央库。新增、修改和删除同步到“我的技能”和画布助手；原始内容继续在中央库维护。</p>
        <details open={!catalog.root}><summary className="cursor-pointer text-sm">中央库连接 · {catalog.skills.length} 个技能</summary><div className="mt-3 flex flex-wrap gap-2">
            <Input className="min-w-0 flex-1" aria-label="Skills Manager 中央技能目录" value={root} disabled={busy} onChange={event => setRoot(event.target.value)} placeholder="中央技能目录完整路径" />
            <Button loading={busy} disabled={busy || !root.trim()} onClick={() => void connect()}>连接中央库</Button>
        </div></details>
        {syncError ? <Alert type="error" showIcon title={syncError} /> : null}
        <Spin spinning={loading}><ManagerDirectory catalog={catalog} selected={[]} onChange={noSelection} selectable={false} scrollable={false} /></Spin>
        <div className="flex flex-wrap items-center justify-between gap-2">
            <span role="status" className="text-sm text-[var(--user-ink-muted)]">{sync?.running ? `正在同步 ${sync.completed}/${sync.total}` : catalog.root ? "自动跟随中央库 · 每 30 秒检查变化" : "尚未连接中央库"}</span>
            <Button loading={busy || sync?.running} disabled={loading || busy || !catalog.root || root !== catalog.root} onClick={() => void syncNow()}>立即同步</Button>
        </div>
    </div>;
}
