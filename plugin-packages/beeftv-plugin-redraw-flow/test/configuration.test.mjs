import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createRuntime } from '../runtime.mjs';
import { workflowBinding } from '../model.mjs';

test('real configuration executor uses the public revision-checked commit contract for directory, references and action', async()=>{
  const root=await mkdtemp(join(tmpdir(),'redraw-config-'));
  try {
    const skill=join(root,'skill'), analysis=join(root,'analysis');
    await mkdir(join(skill,'scripts'),{recursive:true});await mkdir(join(analysis,'references'),{recursive:true});
    await writeFile(join(skill,'scripts','canvas-state.mjs'),'export const connection=()=>{throw new Error("unexpected connection")};');
    await writeFile(join(skill,'scripts','canvas-step.mjs'),'export const execute=()=>{throw new Error("unexpected generation")};');
    await writeFile(join(analysis,'references','runtime.json'),JSON.stringify({dataDir:root}));
    let doc={id:'one',revision:1,nodes:[
      {id:'control',type:'text',metadata:{redrawWorkflow:{steps:['script','storyboard','characterPlan','video'].map(stage=>({stage,nodeId:stage}))}}},
      ...['script','storyboard','characterPlan','video'].map(id=>({id,type:id==='video'?'video':'text',position:{x:0,y:0},metadata:{model:'chosen',composerContent:'完整规则'}})),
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
    await runtime.configure(await runtime.read(),'action');
    assert.equal(workflowBinding(doc).stages.action.metadata.model,'chosen');
    assert.equal(workflowBinding(doc).stages.action.metadata.composerContent,
      await readFile(new URL('../assets/action-prompt.txt', import.meta.url), 'utf8'));
    assert.equal(workflowBinding(doc).stages.storyboard.metadata.composerContent,'完整规则');
    const stale=structuredClone(doc);doc.revision++;
    await assert.rejects(runtime.patch(stale,[]));
    assert(!calls.includes('canvas.document.patch'));
    const storyboard=doc.nodes.find(n=>n.id==='storyboard');
    Object.assign(storyboard.metadata,{content:'【视频编号01】\n尚未完成全稿。',taskOutcome:{phase:'ready',regenerate:'allowed'}});
    assert.equal(await runtime.delivered(await runtime.read(),'storyboard'),false);
    storyboard.metadata.content='【视频编号01】\n人物走到出口。';
    assert.equal(await runtime.delivered(await runtime.read(),'storyboard'),true);
    await runtime.close();
  }finally{assert.equal(dirname(resolve(root)),resolve(tmpdir()));await rm(root,{recursive:true,force:true});}
});
