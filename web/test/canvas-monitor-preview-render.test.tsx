import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server.node";
import { CanvasMonitorPreview } from "../src/components/canvas/canvas-monitor-preview";
import type { CanvasProject } from "../src/stores/canvas/use-canvas-store";
import { CanvasNodeType } from "../src/types/canvas";

test("small overview nodes still render reference images when enough space remains below their title", () => {
    const project: CanvasProject = {
        id: "preview", title: "小窗口", createdAt: 0, updatedAt: 0, connections: [],
        nodes: [0, 1200].map((x, index) => ({
            id: `image-${index}`, type: CanvasNodeType.Image, title: `参考图${index + 1}`,
            position: { x, y: 0 }, width: 400, height: 300,
            metadata: { content: "data:image/png;base64,aW1hZ2U=" },
        })),
    };
    const html = renderToStaticMarkup(<CanvasMonitorPreview project={project} focus="all" />);
    expect(html).toMatch(/<img[^>]*alt="参考图1"/);
    expect(html).toMatch(/<img[^>]*alt="参考图2"/);
});
