import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App, ConfigProvider } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CanvasNodePromptPanel } from "../../src/components/canvas/canvas-node-prompt-panel";
import { useCanvasGenerationExecutor } from "../../src/pages/canvas/use-canvas-generation-executor";
import { contributeSlot } from "../../src/lib/plugins/slot-registry";
import { createModelChannel, defaultConfig, useConfigStore } from "../../src/stores/use-config-store";
import { createCanvasPageUiStore } from "../../src/stores/canvas/use-canvas-page-ui-store";
import type { CanvasNodeData } from "../../src/types/canvas";

const model="test-channel::test-model";
const config={...defaultConfig,textModel:model,model,channels:[createModelChannel({id:"test-channel",name:"MiMo",scope:"system",enabled:true,models:["test-model"],modelProfiles:[{model:"test-model",displayName:"MiMo",capability:"text"}]})]};
useConfigStore.setState({config});
const pageUi=createCanvasPageUiStore();
const source: CanvasNodeData={id:"video",type:"video",title:"原片",position:{x:0,y:0},width:320,height:180,metadata:{content:"/source.mp4",storageKey:"resource:test",status:"success"}};
const initial: CanvasNodeData={id:"original",type:"text",title:"拉片与识别",position:{x:0,y:0},width:560,height:440,metadata:{content:"完整规则",prompt:"逐镜识别规则",composerContent:"逐镜识别规则",model,referenceNodeIds:[source.id],generationExecutor:{pluginId:"test-plugin",id:"analyze"}}};
let finish=()=>{};
let calls=0;
contributeSlot("test-plugin","canvas.nodeExecutor",{id:"analyze",execute:async context=>{
 calls++;
 document.querySelector("output")!.textContent=JSON.stringify({calls,prompt:context.prompt,nodeId:context.node.id,model:context.model});
 await new Promise<void>(resolve=>{finish=resolve;});
}});
function Harness(){
 const [nodes,setNodes]=useState([initial,source]);
 const nodesRef=useRef(nodes);nodesRef.current=nodes;
 const connectionsRef=useRef([{id:"input",fromNodeId:"video",toNodeId:"original"}]);
 const [running,setRunning]=useState<string|null>(null);
 const generate=useCanvasGenerationExecutor({pageUi,projectId:"test-canvas",assets:[],addedSkills:[],nodesRef,connectionsRef,setNodes,setConnections:()=>{},setRunningNodeId:setRunning,startGenerationRequest:(_a,_b,_c,controller)=>controller??new AbortController(),finishGenerationRequest:()=>{},bindGenerationTask:()=>{},applyGenerationTaskResult:async()=>{throw new Error("不得执行普通生成");}});
 const patch=(id:string,metadata:object)=>setNodes(current=>current.map(node=>node.id===id?{...node,metadata:{...node.metadata,...metadata}}:node));
 return <main style={{width:580,padding:12}}><output/><button onClick={()=>finish()}>完成模拟任务</button><CanvasNodePromptPanel config={config} projectId="test-canvas" node={nodes[0]} isRunning={running==="original"} onPromptChange={(id,prompt)=>patch(id,{prompt,composerContent:prompt})} onConfigChange={patch} onGenerate={generate} onClose={()=>{}} referenceNodes={nodes} referenceConnections={connectionsRef.current}/></main>;
}
createRoot(document.getElementById("root")!).render(<ConfigProvider><App><QueryClientProvider client={new QueryClient()}><Harness/></QueryClientProvider></App></ConfigProvider>);
