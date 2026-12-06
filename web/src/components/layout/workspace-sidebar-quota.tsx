import { Button, InputNumber, Popover } from "antd";
import { Gauge } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { onStorageNamespaceChange, scopedStorageKey } from "@/lib/user-scope";
import { cn } from "@/lib/utils";

const DEFAULT_QUOTA = 9500;
const MAX_QUOTA = 999999999.99;
const STORAGE_KEY = "infinite-canvas:local-quota-display";

function readQuota() {
    try {
        const saved = window.localStorage.getItem(scopedStorageKey(STORAGE_KEY));
        if (saved === null || saved.trim() === "") return DEFAULT_QUOTA;
        const value = Number(saved);
        return Number.isFinite(value) && value >= 0 && value <= MAX_QUOTA ? value : DEFAULT_QUOTA;
    } catch {
        return DEFAULT_QUOTA;
    }
}

export function WorkspaceSidebarQuota({ collapsed }: { collapsed: boolean }) {
    const [amount, setAmount] = useState(readQuota);
    const [draft, setDraft] = useState<number | null>(amount);
    const [open, setOpen] = useState(false);
    const [error, setError] = useState("");
    const inputId = useId();

    useEffect(() => onStorageNamespaceChange(() => setAmount(readQuota())), []);

    const save = () => {
        if (draft === null || !Number.isFinite(draft) || draft < 0 || draft > MAX_QUOTA) {
            setError(`请输入 0 到 ${MAX_QUOTA} 之间的金额`);
            return;
        }
        const next = Number(draft.toFixed(2));
        try {
            window.localStorage.setItem(scopedStorageKey(STORAGE_KEY), String(next));
        } catch {
            setError("本地保存失败，请重试");
            return;
        }
        setAmount(next);
        setOpen(false);
    };

    return (
        <Popover
            open={open}
            trigger="click"
            placement="rightBottom"
            destroyOnHidden
            onOpenChange={(next) => {
                if (next) { setDraft(amount); setError(""); }
                setOpen(next);
            }}
            content={
                <form className="flex w-60 flex-col gap-3" onSubmit={(event) => { event.preventDefault(); save(); }} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } }}>
                    <label htmlFor={inputId} className="text-sm font-medium text-[var(--user-ink)]">本地额度</label>
                    <InputNumber
                        id={inputId}
                        aria-label="自定义本地额度"
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? `${inputId}-error` : undefined}
                        autoFocus
                        className="w-full"
                        controls={false}
                        min={0}
                        max={MAX_QUOTA}
                        precision={2}
                        value={draft}
                        onChange={(value) => { setDraft(value); setError(""); }}
                    />
                    <p className="text-xs text-[var(--user-ink-muted)]">仅用于本机显示，保存后自动保留。</p>
                    {error ? <p id={`${inputId}-error`} role="alert" className="text-xs text-[var(--status-error)]">{error}</p> : null}
                    <div className="flex justify-end gap-2">
                        <Button htmlType="button" onClick={() => setOpen(false)}>取消</Button>
                        <Button type="primary" htmlType="submit">保存</Button>
                    </div>
                </form>
            }
        >
            <button
                type="button"
                className={cn("flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2.5 whitespace-nowrap rounded-[var(--r-md)] py-2 text-[var(--user-ink-muted)] hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-[var(--ring)]", collapsed ? "justify-center" : "px-2.5")}
                aria-label={`本地额度 ${amount}`}
                title={`本地额度 ${amount} · 点击修改`}
            >
                <Gauge className="size-4 shrink-0" aria-hidden="true" />
                {!collapsed ? <>
                    <span className="shrink-0 text-xs">本地额度</span>
                    <span className="ml-auto shrink-0 text-sm font-medium tabular-nums" style={{ color: "color-mix(in srgb, var(--status-warning) 65%, var(--user-ink))" }}>{amount}</span>
                </> : null}
            </button>
        </Popover>
    );
}
