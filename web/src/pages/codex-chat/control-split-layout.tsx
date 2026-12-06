import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { scopedStorageKey } from "@/lib/user-scope";

const defaultWidth = 480;

export function ControlSplitLayout({ overview, children }: { overview?: ReactNode; children: ReactNode }) {
    const [width, setWidth] = useState(() => {
        try {
            const saved = JSON.parse(localStorage.getItem(scopedStorageKey("codex-control-chat-width")) || "null")?.width;
            return Number.isFinite(saved) && saved >= 420 && saved <= 960 ? saved : defaultWidth;
        } catch { return defaultWidth; }
    });
    const [available, setAvailable] = useState(1600);
    const [resizing, setResizing] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    const drag = useRef<{ id: number; x: number; width: number } | undefined>(undefined);
    const maximum = Math.min(960, available * 0.6);
    const minimum = Math.min(420, maximum);
    const clamp = (value: number) => Math.round(Math.max(minimum, Math.min(maximum, value)));
    const actual = clamp(width);
    useEffect(() => {
        const element = root.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const changeWidth = (value: number) => {
        setWidth(value);
        try {
            const key = scopedStorageKey("codex-control-chat-width");
            if (value === defaultWidth) localStorage.removeItem(key);
            else localStorage.setItem(key, JSON.stringify({ width: value }));
        } catch { /* Width remains usable when optional preference storage is unavailable. */ }
    };
    return <div ref={root} className="codex-control-layout" data-overview={overview ? "expanded" : "collapsed"} data-resizing={resizing}
        style={{ "--conversation-width": `${actual}px` } as CSSProperties}>
        {overview}
        {overview ? <div role="separator" aria-label="调整对话区宽度" aria-controls="codex-control-conversation" aria-orientation="vertical"
            aria-valuemin={Math.round(minimum)} aria-valuemax={Math.round(maximum)} aria-valuenow={actual} aria-valuetext={`${actual} 像素`}
            title="拖动调整对话区宽度；方向键微调，双击恢复默认" tabIndex={0} className="codex-control-splitter"
            onPointerDown={event => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.currentTarget.focus();
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { id: event.pointerId, x: event.clientX, width: actual };
                setResizing(true);
            }}
            onPointerMove={event => {
                if (drag.current?.id === event.pointerId) changeWidth(clamp(drag.current.width + drag.current.x - event.clientX));
            }}
            onPointerUp={event => {
                if (drag.current?.id !== event.pointerId) return;
                drag.current = undefined;
                setResizing(false);
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onLostPointerCapture={() => { drag.current = undefined; setResizing(false); }}
            onDoubleClick={() => changeWidth(defaultWidth)}
            onKeyDown={event => {
                const step = event.shiftKey ? 50 : 20;
                const next = event.key === "ArrowLeft" ? actual + step : event.key === "ArrowRight" ? actual - step
                    : event.key === "Home" ? minimum : event.key === "End" ? maximum : undefined;
                if (next === undefined) return;
                event.preventDefault();
                changeWidth(clamp(next));
            }}><span aria-hidden="true" /></div> : null}
        {children}
    </div>;
}
