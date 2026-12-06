import { Image } from "antd";
import { useEffect, useRef, useState } from "react";
import { characterImage } from "@/services/api/character-library";

export function LibraryImage({ id, title, preview = false, portrait = false }: { id?: string; title: string; preview?: boolean; portrait?: boolean }) {
    const container = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(false);
    const [src, setSrc] = useState("");
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (!container.current) return;
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
        }, { rootMargin: "200px" });
        observer.observe(container.current);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        setSrc(""); setFailed(false);
        if (!id || !visible) return;
        const controller = new AbortController();
        let ownedUrl = "";
        void characterImage(id, controller.signal).then(blob => {
            if (!controller.signal.aborted) { ownedUrl = URL.createObjectURL(blob); setSrc(ownedUrl); }
        }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
        return () => { controller.abort(); if (ownedUrl) URL.revokeObjectURL(ownedUrl); };
    }, [id, visible]);
    return <div ref={container} className={`relative flex ${portrait ? "aspect-[3/4]" : "aspect-[4/3]"} w-full items-center justify-center overflow-hidden rounded-[var(--r-md)] bg-[var(--surface-hover)] text-sm text-[var(--user-ink-muted)]`}>
        {src ? <Image src={src} alt={title} preview={preview} width="100%" height="100%" styles={{ root: { position: "absolute", inset: 0 }, image: { width: "100%", height: "100%", objectFit: portrait ? "cover" : "contain", objectPosition: portrait ? "center top" : "center" } }} /> : <span>{!id ? "暂无预览" : failed ? "原图不可用" : "载入图片…"}</span>}
    </div>;
}
