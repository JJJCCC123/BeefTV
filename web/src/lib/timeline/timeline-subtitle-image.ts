import type { TimelineSubtitleAppearance } from "@/types/timeline";

/** Rasterize with the browser's installed fallback fonts; FFmpeg's virtual FS has no system fonts. */
export async function rasterizeTimelineSubtitle(text: string, width: number, height: number, style?: TimelineSubtitleAppearance): Promise<Uint8Array> {
    await document.fonts.ready;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建字幕图像");
    // Same output geometry as native editing/native.go; preserve explicit lines.
    const fontSize = style?.fontSize || Math.max(1, Math.round(Math.min(height / 24, width / 18)));
    const marginX = Math.max(1, Math.round(width * 0.08));
    const marginY = Math.max(1, Math.round(height * 0.07));
    const lineWidth = Math.max(1, width - 2 * marginX);
    ctx.font = `${fontSize}px ${style?.fontFamily || "sans-serif"}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const lines: string[] = [];
    for (const paragraph of text.split(/\r?\n/)) {
        let line = "";
        for (const char of paragraph) {
            if (line && ctx.measureText(line + char).width > lineWidth) { lines.push(line); line = ""; }
            line += char;
        }
        lines.push(line);
    }
    if (lines.length * fontSize * 1.35 > height * 0.8) throw new Error("字幕过长，请拆分后导出");
    const textColor = style?.color === "yellow" ? "#ffe66d" : "white";
    ctx.strokeStyle = "black";
    ctx.lineWidth = Math.max(2, fontSize / 12);
    ctx.lineJoin = "round";
    const textHeight = (lines.length - 1) * fontSize * 1.35 + fontSize;
    const baseline = style?.position === "top" ? marginY + textHeight
        : style?.position === "center" ? (height + textHeight) / 2 : height - marginY;
    lines.forEach((line, index) => {
        const y = baseline - (lines.length - index - 1) * fontSize * 1.35;
        if (style?.preset === "highlight") {
            const boxWidth = ctx.measureText(line).width + fontSize * .4;
            ctx.fillStyle = "rgba(0,0,0,0.72)";
            ctx.fillRect((width - boxWidth) / 2, y - fontSize * 1.1, boxWidth, fontSize * 1.35);
        }
        ctx.fillStyle = textColor;
        if (!style?.preset || style.preset === "outline") ctx.strokeText(line, width / 2, y);
        ctx.fillText(line, width / 2, y);
    });
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("字幕图像编码失败")), "image/png"));
    return new Uint8Array(await blob.arrayBuffer());
}
