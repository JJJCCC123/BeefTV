import * as React from "react";
import { createRoot } from "react-dom/client";
import { EditorStoreProvider, useEditorStoreContext } from "../../src/components/editor/editor-context";
import { PageHeader } from "../../src/components/layout/workspace-page";
import { createFilmEditorStore, flushFilmEditor } from "../../src/lib/plugins/builtin/film-workspace-session";
import { filmWorkspaceUIHost } from "../../src/lib/plugins/builtin/film-workspace-ui";
import { filmWorkspaceSubmissionHost } from "../../src/lib/plugins/builtin/film-workspace-submission";
import { createFilmWorkspace } from "../../../plugin-packages/beeftv-plugin-film-workbench/workspace.js";
import { FilmCanvasPicker } from "../../src/lib/plugins/builtin/film-workspace-picker";
import type { TimelineProject } from "../../src/types/timeline";
import { fetchingTaskOutcome, readyTaskOutcome } from "../../src/lib/task-outcome";

const node = (id: string, number?: number) => ({ id, type: "video", title: number ? `视频 ${number}` : "原始视频",
    metadata: { storageKey: `resource:${id}`, prompt: "保留原提示词", model: "节点预设模型",
        ...(number ? { videoSegmentPlan: { sourceVideoNumber: number, videoMotionPrompt: `本轮片段 ${number}：演出现场。` } } : {}) } });
const canvases = [{ id: "a", title: "民谣演出", nodes: [node("upload-source"), node("clip-2", 2), node("clip-1", 1), node("shot-source"),
    { ...node("render-output"), metadata: { storageKey: "resource:final", resultOrigin: "timeline" } }] },
    { id: "b", title: "第二个画布", nodes: [node("clip-b", 1)] }];
const preview = new URLSearchParams(location.search).has("preview");
if (new URLSearchParams(location.search).has("script")) {
    for (const item of canvases[0].nodes.filter(item => item.metadata.videoSegmentPlan))
        Object.assign(item.metadata, { redrawOutput: { controllerNodeId: "recognition", executionId: "round" } });
    canvases[0].nodes.push({ id: "recognition", type: "text", metadata: { referenceNodeIds: ["upload-source"],
        shotAnalysisState: { executionId: "round", sourceResourceId: "upload-source" },
        redrawWorkflow: { executionId: "round", steps: [{ stage: "script", nodeId: "script" }] } } } as any,
    { id: "script", type: "text", metadata: { content: "本轮整理剧本：歌手在舞台上与旧友重逢。" } } as any,
    { id: "other-script", type: "text", metadata: { content: "无关故事不能带入" } } as any);
}
if (new URLSearchParams(location.search).has("empty")) canvases[0].nodes = [];
if (new URLSearchParams(location.search).has("pending")) Object.assign(canvases[0].nodes[1].metadata, { taskOutcome: fetchingTaskOutcome() });
if (new URLSearchParams(location.search).has("pendingAll")) {
    for (const item of canvases[0].nodes.filter(item => item.metadata.videoSegmentPlan)) {
        Object.assign(item.metadata, { storageKey: "", taskOutcome: fetchingTaskOutcome() });
        Object.assign(item.metadata.videoSegmentPlan!, { durationSeconds: 4 });
    }
}
if (preview) {
    canvases[0].title = "旧项目测试素材";
    canvases[0].nodes = Array.from({ length: 6 }, (_, index) => node(`clip-${index + 1}`, index + 1));
}
const saved = new Map<string, TimelineProject>();
const fixture = { submitted: [] as any[], tasks: [] as any[], complete: false, source: structuredClone(canvases), store: null as any,
    failNextRender: 0, admissionVisible: true, transcriptions: [] as string[],
    covers: [] as any[], publications: [] as any[], textSaves: [] as any[], coverComplete: false, saves: [] as any[], directories: new Map<string, string>(), failCoverSubmit: 0,
    coverWaiters: [] as Array<() => void>, pausePublication: false, publicationWaiters: [] as Array<() => void>,
    finishPublication: () => { fixture.pausePublication = false; fixture.publicationWaiters.splice(0).forEach(resolve => resolve()); },
    finishCover: () => { fixture.coverComplete = true; fixture.coverWaiters.splice(0).forEach(resolve => resolve()); },
    changeText: (text: string) => { Object.assign(canvases[0].nodes[1].metadata.videoSegmentPlan!, { videoMotionPrompt: text }); },
    addSegment: (id: string, number: number) => { canvases[0].nodes.push(node(id, number)); },
    finishSegment: (key = "resource:clip-2", id = "clip-2") => Object.assign(canvases[0].nodes.find(item => item.id === id)!.metadata,
        { storageKey: key, taskOutcome: readyTaskOutcome() }) };
(window as any).__finish = fixture;
const Workspace = createFilmWorkspace({ React, ...filmWorkspaceUIHost, ...filmWorkspaceSubmissionHost, PageHeader, useTimeline: useEditorStoreContext,
    saveSrt: async () => {},
    resourceKey: (item: any) => item.metadata.storageKey,
    resource: async () => ({ status: "ready", width: 640, height: 360, durationMs: preview ? 1500 : 4000 }),
    refreshCanvas: async (id: string) => structuredClone(canvases.find(canvas => canvas.id === id)),
    flushStore: flushFilmEditor,
    listTasks: async (id: string) => fixture.admissionVisible ? fixture.tasks.filter(task => task.projectId === id && task.type === "timeline_render") : [],
    render: async (payload: any) => {
        fixture.submitted.push(structuredClone(payload));
        const failure = fixture.failNextRender; fixture.failNextRender = 0;
        if (failure === 400) throw Object.assign(new Error("导出参数不正确"), { status: 400 });
        const task = { id: `render-${fixture.submitted.length}`, type: "timeline_render", projectId: payload.projectId, clientOperationId: payload.clientOperationId, status: "queued", createdAt: new Date().toISOString() };
        fixture.tasks.push(task);
        if (failure) throw Object.assign(new Error("提交连接中断"), { status: failure });
        return task;
    },
    getTask: async (id: string) => {
        const task = fixture.tasks.find(item => item.id === id);
        const complete = task.type === "canvas_image" ? fixture.coverComplete : fixture.complete;
        Object.assign(task, { status: complete ? "succeeded" : "running", progress: complete ? 100 : 40 });
        return { ...task };
    },
    isActive: (task: any) => ["queued", "running"].includes(task.status),
    findTask: async (operationId: string, canvasId: string) => {
        const task = fixture.admissionVisible ? fixture.tasks.find(task => task.clientOperationId === operationId && task.projectId === canvasId) : null;
        if (task?.type === "canvas_image") Object.assign(task, { status: fixture.coverComplete ? "succeeded" : "running" });
        return task;
    },
    taskOutput: async () => ({ storageKey: "resource:final", durationMs: 8000 }),
    saveOutput: async () => {},
    loadDirectory: async (id: string) => ({ directory: fixture.directories.get(id) || "", supported: true }),
    chooseDirectory: async (id: string) => { const directory = `test-exports/${id}`; fixture.directories.set(id, directory); return { directory, supported: true }; },
    saveToDirectory: async (id: string, storageKey: string, fileName: string) => {
        fixture.saves.push({ canvasId: id, storageKey, fileName });
        return { savedPath: `${fixture.directories.get(id)}/${fileName}`, directory: fixture.directories.get(id) };
    },
    CoverModel: ({ value, onChange, disabled }: any) => <select aria-label="封面模型" value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
        <option value="">选择模型</option><option value="image-a">出图模型 A</option><option value="image-b">出图模型 B</option></select>,
    PublicationModel: ({ value, onChange, disabled }: any) => <select aria-label="发布信息文本模型" value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
        <option value="">跟随默认文本模型</option><option value="text-a">文本模型 A</option><option value="text-b">文本模型 B</option></select>,
    defaultPublicationModel: () => "text-a",
    generatePublication: async (payload: any) => {
        fixture.publications.push(structuredClone(payload));
        const task = { id: `publication-${fixture.publications.length}`, type: "canvas_text", projectId: payload.canvasId,
            clientOperationId: payload.operationId, status: "succeeded" };
        fixture.tasks.push(task);
        return task;
    },
    publicationText: async (id: string) => {
        if (fixture.pausePublication) await new Promise<void>(resolve => fixture.publicationWaiters.push(resolve));
        const request = fixture.publications[Number(id.split("-")[1]) - 1];
        return JSON.stringify({ title: "舞台上的重逢", coverDescription: request.prompt.split("【本轮整理剧本】\n")[1], topics: ["民谣", "演出"] });
    },
    savePublicationText: async (canvasId: string, fileName: string, text: string, directory: string) => { fixture.textSaves.push({ canvasId, fileName, text, directory }); },
    CoverPreview: () => <img alt="当前视频生成的封面" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='180'%3E%3Crect width='320' height='180' fill='orange'/%3E%3C/svg%3E" />,
    generateCover: async (payload: any) => {
        fixture.covers.push(structuredClone(payload));
        const task = { id: `cover-${fixture.covers.length}`, type: "canvas_image", projectId: payload.canvasId, clientOperationId: payload.operationId,
            status: "queued", createdAt: new Date().toISOString() };
        fixture.tasks.push(task);
        if (fixture.failCoverSubmit) { fixture.failCoverSubmit = 0; throw Object.assign(new Error("封面提交连接中断"), { status: 503 }); }
        return task;
    },
    coverOutput: async (id: string) => ({ storageKey: `resource:${id}`, mimeType: "image/png" }),
    waitCover: async () => { if (!fixture.coverComplete) await new Promise<void>(resolve => fixture.coverWaiters.push(resolve)); }, saveCover: async () => {},
    transcribe: async (_canvas: string, key: string) => { fixture.transcriptions.push(key); return [{ startMs: 0, endMs: 1200, text: "新生成声音对应的字幕" }]; },
    uploadAudio: async (file: File) => ({ storageKey: "resource:music", name: file.name, durationMs: 3000 }),
});
function Session({ index, change }: { index: number; change: (index: number) => void }) {
    const canvas = React.useMemo(() => structuredClone(canvases[index]), [index]);
    const store = React.useMemo(() => createFilmEditorStore(canvas.id, saved.get(canvas.id), async (id, timeline) => {
        saved.set(id, structuredClone(timeline));
    }), [canvas.id]);
    fixture.store = store;
    return <EditorStoreProvider store={store} host={{ projectId: canvas.id, assets: [], refreshAssets: async () => [] }}>
        <Workspace canvas={canvas} store={store} onBack={async () => change(index ? 0 : 1)} onOpenCanvas={async () => {}}
            canvasPicker={new URLSearchParams(location.search).has("picker") ? <FilmCanvasPicker value={canvas.id} title={canvas.title}
                onChange={async id => { await flushFilmEditor(store); change(id === "b" ? 1 : 0); }} /> : null} />
    </EditorStoreProvider>;
}
function Harness() {
    const [index, setIndex] = React.useState(0);
    return <div style={{ height: "100dvh", display: "flex", flexDirection: "column" }}>
        {!preview && <button onClick={() => { fixture.complete = true; }}>模拟导出完成</button>}
        <Session key={index} index={index} change={setIndex} />
    </div>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
