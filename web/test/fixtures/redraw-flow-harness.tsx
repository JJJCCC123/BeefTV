import * as React from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { App, ConfigProvider, theme } from "antd";
import * as icons from "lucide-react";
import { AppModal } from "../../src/components/ui/product/app-modal";
import { useCanvasKeyboard } from "../../src/pages/canvas/use-canvas-keyboard";
import { createCanvasPageUiStore } from "../../src/stores/canvas/use-canvas-page-ui-store";
import { createRedrawFlowView } from "../../../plugin-packages/beeftv-plugin-redraw-flow/view.jsx";
import { labels } from "../../../plugin-packages/beeftv-plugin-redraw-flow/model.mjs";
import { configureStoryRewrite } from "../../../plugin-packages/beeftv-plugin-redraw-flow/story-routing.mjs";
import { attachReferences } from "../../../plugin-packages/beeftv-plugin-redraw-flow/references.mjs";
import { CanvasUploadModal } from "../../src/components/canvas/canvas-upload-modal";
import { useCanvasUploadDnd, type CanvasUploadTarget } from "../../src/pages/canvas/use-canvas-upload-dnd";
import { useCanvasOwnerLifetime } from "../../src/pages/canvas/canvas-owner-epoch";
import { settingsPatch, workflowBinding } from "../../../plugin-packages/beeftv-plugin-redraw-flow/model.mjs";
import type { CanvasNodeData } from "../../src/types/canvas";

const View = createRedrawFlowView(React, icons), pageUi = createCanvasPageUiStore(), noop = () => {};
document.documentElement.classList.toggle("dark", new URLSearchParams(location.search).get("theme") === "dark");
document.body.classList.add("app-user-overlays");
const stages = Object.keys(labels).filter(s => s !== "delivery");
const initial = { id: "canvas", sourceDirectory: "", nodes: stages.map(stage => ({ id: stage, type: stage === "video" ? "video" : stage.endsWith("Images") ? "image" : "text",
    title: labels[stage] + " · 固定提示词及流程模板完整标题", position: { x: 0, y: 0 }, metadata: { model: "model-A", composerContent: stage + "完整规则",
        ...(stage === "recognition" ? { redrawWorkflow: { executionId: "round", steps: stages.filter(s => s !== stage).map(s => ({ stage: s, nodeId: s })) } } : {}) } })), connections: [] };
const fixture = { executions: [] as (string | undefined)[], lanes: [] as string[], focus: "", saves: [] as unknown[], uploads: [] as string[], failSave: true, pick: "video-directory", pickerCalls: 0,
    nativeReads: 0, clientReads: 0, holdNative: false, nativeError: "", clientError: "", resolveNative: undefined as (() => void) | undefined };
(window as any).__redraw = fixture;

function Harness() {
    const [canvas, setCanvas] = React.useState(initial), [run, setRun] = React.useState<any>(), [deleted, setDeleted] = React.useState(0);
    const [importKind, setImportKind] = React.useState<"image" | "audio">();
    (window as any).__redraw.canvas = canvas;
    (window as any).__redraw.setCanvas = setCanvas;
    const nodes = React.useRef(initial.nodes as CanvasNodeData[]), selected = React.useRef(new Set(["script"]));
    const canvasRef = React.useRef(canvas); canvasRef.current = canvas; nodes.current = canvas.nodes as CanvasNodeData[];
    const connections = React.useRef(canvas.connections), canvasIdRef = React.useRef('canvas'), uploadTargetRef = React.useRef<CanvasUploadTarget | null>(null);
    connections.current = canvas.connections;
    const { lifetime, mountedRef } = useCanvasOwnerLifetime('canvas');
    const dnd = useCanvasUploadDnd({ pageUi, canvasId:'canvas', canvasIdRef, lifetime, mountedRef, nodesRef:nodes, connectionsRef:connections,
        selectedNodeIdsRef:selected, uploadTargetRef, getCanvasCenter:()=>({x:0,y:0}), screenToCanvas:()=>({x:0,y:0}),
        setNodes: update => setCanvas(old=>({...old,nodes: typeof update === 'function' ? update(old.nodes as any) : update as any})),
        setConnections: update => setCanvas(old=>({...old,connections: typeof update === 'function' ? update(old.connections) as any : update as any})),
        selectInsertedNode:noop, persistMediaNode:async()=>true, createImageAssetNode:async()=>{}, createTextNodeFromClipboard:()=>false,
        handleProjectChapterInsert:async()=>{}, message:{success:noop,warning:noop,error:noop},
        createFileNode:async(file,position)=>{
            const id='import-'+crypto.randomUUID(); fixture.uploads.push(id);
            const node:any={id,type:file.type.startsWith('audio/')?'audio':'image',title:file.name,position,metadata:{storageKey:'resource:'+id,status:'success'}};
            nodes.current=[...nodes.current,node]; canvasRef.current={...canvasRef.current,nodes:nodes.current as any};
            setCanvas(canvasRef.current); return id;
        } });
    useCanvasKeyboard({ pageUi, projectId: "canvas", nodesRef: nodes, selectedNodeIdsRef: selected, selectedConnectionId: null,
        setShortcutRequestNonce: noop, setInfoNodeId: noop, setCropNodeId: noop, setMaskEditNodeId: noop, setAnnotationNodeId: noop,
        saveCanvasProject: noop, zoomToActualSize: noop, fitCanvasContent: noop, fitCanvasSelection: noop, undoCanvas: noop, redoCanvas: noop,
        cancelSelectionBox: noop, copySelectedNodes: noop, pasteCopiedNodes: () => false, restoreCopiedNodesFromText: () => false,
        shouldPreferCopiedNodes: () => false, pasteSystemClipboard: () => false, deleteNodes: () => setDeleted(v => v + 1), deleteConnection: noop, deselectCanvas: noop,
        zoomCanvasIn: noop, zoomCanvasOut: noop, autoArrangeCanvasNodes: noop, focusMode: false, exitFocusMode: noop, toggleFocusMode: noop, onOpenSearch: noop, beginBatchConnection: noop });
    const dark = new URLSearchParams(location.search).get("theme") === "dark";
    return <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm, token: { motion: false } }}><App>
        <button onClick={() => setCanvas(old => ({ ...old, nodes: old.nodes.map(n => n.id === "script" ? { ...n, title: "新剧本规则", metadata: { ...n.metadata, model: "Google-new", composerContent: "用户修改后的完整规则" } } : n) }))}>修改节点</button>
        <button onClick={() => { fixture.failSave = false; }}>允许保存</button><output>{deleted}</output>
        <button onClick={() => setRun({ status: "failed", error: "上游无内容", steps: { script: { status: "failed", error: "上游无内容" } } })}>模拟旧失败</button>
        <button onClick={() => setRun({ status: "running", steps: { video: { status: "running", queue: { concurrencyLimit: 3, occupied: 2, waiting: 4 } } } })}>模拟云端队列</button>
        <div data-canvas-root="canvas" tabIndex={-1} style={{ height: 300, margin: 20 }}>测试画布</div>
        <div className="canvas-main-toolbar" style={{ position: "fixed", bottom: 20, left: "50%", transform: "translateX(-50%)", display: "flex", minHeight: 52, alignItems: "center" }}>
            <button type="button" style={{ minHeight: 44 }}>画布快捷栏</button>
            <View canvas={canvas} run={run} Modal={AppModal} busy={run?.status === 'running'} settingsBusy={false} error={run?.status === 'failed' ? "流程已停止，请查看对应步骤的失败原因" : ""} load={async () => true}
                videoRoute={{ mode: new URLSearchParams(location.search).get('route') || 'client' }}
                renderPanel={(children: React.ReactNode) => createPortal(children, document.body)}
                addReference={async (kind:string)=>{
                    const mediaKind=kind==='characters'?'image':'audio';
                    uploadTargetRef.current={mediaKind,onImported:async ids=>{
                        const next=attachReferences(canvasRef.current,kind,ids); canvasRef.current=next; setCanvas(next);
                    }}; setImportKind(mediaKind);
                }}
                execute={async (stage?: string, value?: unknown) => { fixture.executions.push(stage); (fixture as any).retryRequest = value; setRun({ status: "running", steps: { [stage || "recognition"]: { status: "running" } } }); }}
                executeLane={async () => { fixture.lanes.push('assets'); setRun({ status: "running", kind: "assets", steps: { characters: { status: "running" } } }); }}
                focus={(id: string) => { fixture.focus = id; }} stop={async () => setRun(undefined)} openEditor={() => { fixture.focus = "editor"; }}
                configure={async (kind: string, value: unknown) => { if (fixture.failSave) throw new Error("配置未保存，请检查目录"); fixture.saves.push({ kind, value });
                    setCanvas(old => kind === "rewrite" ? configureStoryRewrite(old, workflowBinding(old), (value as any).enabled, (value as any).mode)
                        : kind === "segment-length" ? { ...old, nodes: old.nodes.map(n => n.id === "recognition" ? settingsPatch(n, { segmentLength: value }) : n) as any }
                        : kind === "video" ? { ...old, nodes: old.nodes.map(n => n.id === "video" ? { ...n, metadata: { ...n.metadata, ...(value as object) } } : n) }
                        : kind === "directory" ? { ...old, sourceDirectory: (value as any).path, nodes:old.nodes.map(n=>n.id==='recognition'?settingsPatch(n,{completedAction:(value as any).completedAction,videoLimit:(value as any).videoLimit,archiveDirectory:(value as any).archiveDirectory}):n) } : { ...old, nodes: old.nodes.map(n => n.id === "recognition" ? settingsPatch(workflowBinding(old).controller, { [kind]: value }) : n) }); return true; }}
                chooseDirectory={async () => { fixture.pickerCalls++; if (fixture.pick === "error") throw new Error("系统目录窗口未能打开"); return fixture.pick; }}
                videoOptions={async () => { fixture.nativeReads++; if (fixture.holdNative) await new Promise<void>(resolve => { fixture.resolveNative = resolve; });
                    if (fixture.nativeError) throw new Error(fixture.nativeError); return { models: [
                    {key:'model-A',mode:'api',channel:'测试API',label:'当前模型',capability:{ratios:['16:9','9:16'],defaultRatio:'16:9',resolutions:['720p'],defaultResolution:'720p'}},
                    {key:'local::h3',mode:'local',channel:'测试ComfyUI',label:'本地H3',capability:{ratios:['16:9','9:16'],defaultRatio:'16:9',resolutions:['720p'],defaultResolution:'720p'}}] }; }}
                h3Options={async () => { fixture.clientReads++; if (fixture.clientError) throw new Error(fixture.clientError); return { workflows: [{ name: 'test-cloud', configurableItems: {
                    prompt: { required: true }, duration: { required: true, choices: [5, 6, 7] },
                    input_mode: { label: '生成方式', choices: ['参考图'] }, resolution: { label: '分辨率', choices: ['720P'] },
                } }] }; }} />
        </div>
        <CanvasUploadModal open={Boolean(importKind)} mediaKind={importKind} onClose={()=>{setImportKind(undefined);uploadTargetRef.current=null;}}
            onUpload={dnd.handleUploadFiles} onImportUrl={dnd.handleImportUrl}/>
    </App></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
