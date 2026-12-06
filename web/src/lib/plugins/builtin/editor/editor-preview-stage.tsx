import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Fit the output frame inside the monitor without stretching portrait or landscape media. */
export function EditorPreviewStage({ children, enabled, ratio }: { children: ReactNode; enabled?: boolean; ratio: number }) {
    const area = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        if (!enabled || !area.current) return;
        const element = area.current;
        const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
        const observer = new ResizeObserver(measure); measure(); observer.observe(element);
        return () => observer.disconnect();
    }, [enabled]);
    const width = Math.min(size.width, size.height * ratio);
    return enabled ? <div className="editor-preview-stage" ref={area}>
        <div className="editor-preview-frame" style={width > 0 ? { width, height: width / ratio } : undefined}>{children}</div>
    </div> : children;
}
