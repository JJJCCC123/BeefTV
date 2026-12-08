import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { organizeSource } from '../organization.mjs';
import { workflowBinding } from '../model.mjs';
import { retryOperation } from '../retry.mjs';
const checklist = '## 人物\n- 母亲：白发\n\n## 原声文案\n1. 母亲（现场对白）：喂，是110吗？\n   [原片 0.0—2.0 秒]\n\n'
  + '## 原片镜头\n1. 0.0—2.0 秒｜庙内｜入画 母亲：【近景】母亲站着。\n\n## 故事事实\n1. 母亲站着。\n';
async function fixture(run) {
  const dir=await mkdtemp(join(tmpdir(),'organization-run-'));
  const settings=join(dir,'settings.json');
  await writeFile(settings,JSON.stringify({settings:{customProviders:[{id:'custom',apiUrl:'https://example.invalid/v1',apiKey:'test-only'}]}}));
  const raw={executionId:'source-run',sourceResourceId:'source',sourceNodeId:'source-node',duration:2,
    audio:[{index:1,start:0,end:2,text:'喂，是110吗？'}],shots:[{index:1,start:0,end:2,narrativeText:[]}]};
  let doc={id:'canvas',nodes:[{id:'raw',type:'text',metadata:{content:JSON.stringify(raw),extractionInput:{complete:true}}},
    {id:'recognition',type:'text',position:{x:0,y:0},metadata:{prompt:'原样规则',model:'toonflow-text-custom::chosen',
      redrawWorkflow:{executionId:'source-run',steps:[{stage:'recognition',nodeId:'recognition'}]}}}],
    connections:[{id:'input',fromNodeId:'raw',toNodeId:'recognition'}]};
  const calls=[],runtime={config:{providerSettings:settings},task:{directory:dir},read:async()=>structuredClone(doc),
    client:{call:async()=>({channels:[{id:'toonflow-text-custom',models:[{id:'chosen'}]}]})},
    fetch:async(_,request)=>{const body=JSON.parse(request.body);calls.push(body);return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:calls.length===1?checklist:'母亲说道：“喂，是110吗？”'}}]}));},
    patch:async(_,updates,fields)=>{const map=new Map(updates.map(n=>[n.id,n]));doc={...doc,...fields,nodes:[...doc.nodes.map(n=>map.get(n.id)||n),...updates.filter(n=>!doc.nodes.some(o=>o.id===n.id))]};}};
  try {await run({runtime,calls,get:()=>doc,checklist});} finally {await rm(dir,{recursive:true,force:true});}
}
test('two calls use the same selected model, whole inputs and exact restoration files',()=>fixture(async f=>{
  const initial=f.get();await organizeSource(f.runtime,initial,workflowBinding(initial),{request:{operationId:'test-run'}});
  assert.equal(f.calls.length,2);assert.equal(f.calls[0].messages[0].content,'原样规则');
  assert.equal(f.calls[0].messages[1].content,initial.nodes[0].metadata.content);
  assert.equal(f.calls[1].messages[1].content,checklist);
  const role=await readFile(new URL('../assets/restoration-role.txt',import.meta.url),'utf8');
  const rules=await readFile(new URL('../assets/restoration-prompt.txt',import.meta.url),'utf8');
  assert.equal(f.calls[1].messages[0].content,role+'\n\n'+rules);
  assert.equal(f.calls[1].model,f.calls[0].model);
  assert.equal(workflowBinding(f.get()).stages.recognition.metadata.shotAnalysisInput.complete,true);
  assert.equal(f.get().nodes.find(n=>n.title==='内容还原 · 小说').metadata.content,'母亲说道：“喂，是110吗？”');
}));
test('content validation stops the retry loop and the second paid call, preserving the exact rejected response',()=>fixture(async f=>{
  f.runtime.fetch=async(_,request)=>{f.calls.push(JSON.parse(request.body));return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:checklist.replace('喂，是110吗？','喂？')}}]}));};
  const initial=f.get();await assert.rejects(retryOperation(attempt=>organizeSource(f.runtime,initial,workflowBinding(initial),{attempt,request:{operationId:'bad-output'}})),/缺字/);
  assert.equal(f.calls.length,1);
  assert.match(workflowBinding(f.get()).stages.recognition.metadata.content,/母亲（现场对白）：喂？/);
}));
test('restoration accepts punctuation changes and split quotes without extra requests',()=>fixture(async f=>{
  const novel = '母亲问：“喂！”她接着说：“是110吗。”歌声：“山河。”';
  f.runtime.fetch=async(_,request)=>{f.calls.push(JSON.parse(request.body));return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:f.calls.length===1?checklist:novel}}]}));};
  const initial=f.get();await organizeSource(f.runtime,initial,workflowBinding(initial),{request:{operationId:'split-quotes'}});
  assert.equal(f.calls.length,2);
  assert.equal(workflowBinding(f.get()).stages.recognition.metadata.shotAnalysisInput.complete,true);
  assert.equal(f.get().nodes.find(n=>n.title==='内容还原 · 小说').metadata.content,novel);
}));
test('missing restored characters stop after two requests and preserve the unedited novel',()=>fixture(async f=>{
  const novel = '母亲问：“喂，是幺幺零吗？”';
  f.runtime.fetch=async(_,request)=>{f.calls.push(JSON.parse(request.body));return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:f.calls.length===1?checklist:novel}}]}));};
  const initial=f.get();await assert.rejects(retryOperation(attempt=>organizeSource(f.runtime,initial,workflowBinding(initial),{attempt,request:{operationId:'missing-restoration'}})),/第 1 句.*110/);
  assert.equal(f.calls.length,2);
  assert.equal(workflowBinding(f.get()).stages.recognition.metadata.shotAnalysisInput.complete,false);
  assert.equal(f.get().nodes.find(n=>n.title==='内容还原 · 小说').metadata.content,novel);
}));
test('a late response cannot replace a changed source or rule',()=>fixture(async f=>{
  const fetch=f.runtime.fetch;
  f.runtime.fetch=async(...args)=>{const response=await fetch(...args);f.get().nodes[1].metadata.prompt='changed';return response;};
  const initial=structuredClone(f.get());
  await assert.rejects(organizeSource(f.runtime,initial,workflowBinding(initial)),/已变化/);
  assert.equal(f.calls.length,1);assert.equal(f.get().nodes[1].metadata.content,undefined);
}));
