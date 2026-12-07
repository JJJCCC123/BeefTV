import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createRuntime } from '../runtime.mjs';
import { workflowBinding } from '../model.mjs';

test('real configuration executor uses the public revision-checked commit contract for directory, references and story settings', async()=>{
  const root=await mkdtemp(join(tmpdir(),'redraw-config-'));
  try {
    const skill=join(root,'skill'), analysis=join(root,'analysis');
    await mkdir(join(skill,'scripts'),{recursive:true});await mkdir(join(analysis,'references'),{recursive:true});
    await writeFile(join(skill,'scripts','canvas-state.mjs'),'export const connection=()=>{throw new Error("unexpected connection")};');
    await writeFile(join(skill,'scripts','canvas-step.mjs'),'export const execute=()=>{throw new Error("unexpected generation")};');
    await writeFile(join(analysis,'references','runtime.json'),JSON.stringify({dataDir:root}));
    let doc={id:'one',revision:1,nodes:[
      {id:'control',type:'text',metadata:{redrawWorkflow:{steps:['rewrite','script','characterPlan','video'].map(stage=>({stage,nodeId:stage}))}}},
      ...['rewrite','script','characterPlan','video'].map(id=>({id,type:id==='video'?'video':'text',position:{x:0,y:0},metadata:{model:'chosen',composerContent:'完整规则'}})),
      {id:'face',type:'image',title:'小明.png',metadata:{storageKey:'resource:face'}}],connections:[]};
    const calls=[];
    const client={call:async(tool,args)=>{
      calls.push(tool);
      if(tool==='canvas.get')return {canvas:structuredClone(doc)};
      if(tool!=='canvas.document.commit')throw new Error('工作区未提供 '+tool);
      assert.equal(args.expectedRevision,doc.revision);
      doc={...structuredClone(args.document),revision:doc.revision+1};return {revision:doc.revision};
    }};
    const runtime=await createRuntime({dataDir:root,request:{canvasId:'one'},skills:{'manju-hit-redraw':skill,'ability-shot-analysis':analysis}},client);
    const result=await runtime.configure(await runtime.read(),'directory',{path:root,completedAction:'move'});
    assert.equal(result.count,0);assert.equal(doc.sourceDirectory,result.directory);
    assert.equal(workflowBinding(doc).settings.completedAction,'move');
    await runtime.configure(await runtime.read(),'directory',{path:root,completedAction:'move',videoLimit:'5',archiveDirectory:join(root,'custom-done')});
    assert.equal(workflowBinding(doc).settings.videoLimit,5);
    assert.equal(workflowBinding(doc).settings.archiveDirectory,join(root,'custom-done'));
    await assert.rejects(runtime.configure(await runtime.read(),'directory',{path:root,completedAction:'move',videoLimit:'1.5'}),/正整数/);
    await assert.rejects(runtime.configure(await runtime.read(),'directory',{path:root,completedAction:'move',archiveDirectory:root}),/不能与导入目录相同/);
    await runtime.configure(await runtime.read(),'directory',{path:root,completedAction:'move',videoLimit:null,archiveDirectory:''});
    assert.equal(workflowBinding(doc).settings.videoLimit,null);
    assert.equal(workflowBinding(doc).settings.archiveDirectory,'');
    doc.nodes.push({id:'source',type:'video',metadata:{}});
    doc.connections.push({fromNodeId:'source',toNodeId:'control'});
    await writeFile(join(root,'1.mp4'),'test video');
    await writeFile(join(root,'2.mp4'),'test video 2');
    const first=await runtime.sourceForStep(await runtime.read(),[]);
    assert.equal(first.name,'1.mp4');
    assert.equal((await runtime.sourceForStep(await runtime.read(),[first.identity])).name,'2.mp4');
    await assert.rejects(runtime.sourceForStep(await runtime.read(),[first.identity,(await runtime.sourceForStep(await runtime.read(),[first.identity])).identity]),/没有待处理视频/);
    doc.nodes.find(n=>n.id==='source').metadata.storageKey='resource:current';
    assert.equal(await runtime.sourceForStep(await runtime.read(),[]),null);
    await runtime.configure(await runtime.read(),'attach-references',{kind:'characters',nodeIds:['face']});
    assert(doc.connections.some(e=>e.fromNodeId==='face'&&e.toNodeId==='characterPlan'));
    assert.equal(doc.nodes.find(n=>n.id==='script').metadata.composerContent,'完整规则');
    await runtime.configure(await runtime.read(),'rewrite',{enabled:true,mode:'light'});
    assert.equal(workflowBinding(doc).settings.rewriteMode,'light');
    assert(doc.connections.some(e=>e.fromNodeId==='rewrite'&&e.toNodeId==='script'));
    await runtime.configure(await runtime.read(),'rewrite',{enabled:false});
    assert(doc.connections.some(e=>e.fromNodeId==='control'&&e.toNodeId==='script'));
    assert(!doc.connections.some(e=>e.fromNodeId==='rewrite'&&e.toNodeId==='script'));
    assert.equal(workflowBinding(doc).settings.rewriteMode,'light');
    await runtime.configure(await runtime.read(),'rewrite',{enabled:true});
    assert.deepEqual(await runtime.configure(await runtime.read(),'segment-length',{preset:'perCall'}),{preset:'perCall'});
    assert.deepEqual(workflowBinding(doc).settings.segmentLength,{preset:'perCall'});
    await runtime.configure(await runtime.read(),'segment-length',{preset:'custom',min:'8',max:'12'});
    assert.deepEqual(workflowBinding(doc).settings.segmentLength,{preset:'custom',min:8,max:12});
    await assert.rejects(runtime.configure(await runtime.read(),'segment-length',{preset:'custom',min:12,max:8}),/最长不小于最短/);
    assert.deepEqual(await runtime.configure(await runtime.read(),'trial-segments',{segments:['7',3,3]}),{segments:[3,7]});
    assert.deepEqual(workflowBinding(doc).settings.trialSegments,[3,7]);
    await assert.rejects(runtime.configure(await runtime.read(),'trial-segments',{segments:['三']}),/试拍分段请填写段号/);
    await runtime.configure(await runtime.read(),'trial-segments',{segments:[]});
    assert.deepEqual(workflowBinding(doc).settings.trialSegments,[]);
    const stale=structuredClone(doc);doc.revision++;
    await assert.rejects(runtime.patch(stale,[]));
    assert(!calls.includes('canvas.document.patch'));
    Object.assign(doc.nodes.find(n=>n.id==='rewrite').metadata,{content:'## 原声文案\n1. 小诺（内心OS）：他是谁？\n',taskOutcome:{phase:'ready'}});
    const script=doc.nodes.find(n=>n.id==='script');
    Object.assign(script.metadata,{content:'只有一段说明，没有分段',taskOutcome:{phase:'ready',regenerate:'allowed'},storyCheck:{sourceSeconds:4}});
    assert.equal(await runtime.delivered(await runtime.read(),'script'),false);
    script.metadata.content='## 第01段｜开门｜4秒\n**时间地点：** 傍晚，客厅\n**出场：** 小诺\n**关键帧：** 小诺推门。\n\n| 秒 | 画面 | 台词 | 表情 · 语气 · 内心 |\n|---|---|---|---|\n| 0—2 | 小诺推门 | **小诺（内心OS）：** 他是谁？ | 眉头一紧 |\n| 2—4 | 小诺停住 | — | 屏住呼吸 |\n';
    assert.equal(await runtime.delivered(await runtime.read(),'script'),true);
    await runtime.close();
  }finally{assert.equal(dirname(resolve(root)),resolve(tmpdir()));await rm(root,{recursive:true,force:true});}
});
