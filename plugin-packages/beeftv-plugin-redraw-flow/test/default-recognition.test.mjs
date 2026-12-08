import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTemplate } from '../template.mjs';
import { workflowBinding, inputsOf } from '../model.mjs';
import { recognitionDescription, syncRedrawRecognitionRules } from '../../../scripts/sync-redraw-recognition-rules.mjs';

const prompt = await readFile(new URL('../assets/organization-prompt.txt',import.meta.url),'utf8');
test('loading empty/missing nodes gets the new two-stage defaults and preserves authored work and receipts', async () => {
 const dir=await mkdtemp(join(tmpdir(),'redraw-defaults-'));
 try {
  const analysis=join(dir,'ability-shot-analysis'),template=join(dir,'manju-initial-canvas');
  await mkdir(join(analysis,'references'),{recursive:true});await mkdir(join(template,'assets'),{recursive:true});
  const config={dataDir:'workspace',providerSettings:'private-settings',defaultModelKey:'channel::chosen',audioRecognition:{protocol:'openai-asr',modelKey:'speech::chosen'}};
  await writeFile(join(analysis,'references/runtime.json'),JSON.stringify(config));
  const blueprint={nodes:[{id:'source',type:'video',metadata:{}},{id:'recognition',type:'text',position:{x:0,y:0},metadata:{model:'old::model',
   prompt:'请看完并听完这段完整带声视频',redrawWorkflow:{steps:[{stage:'recognition',nodeId:'recognition'}]}}}],
   connections:[{id:'input',fromNodeId:'source',toNodeId:'recognition'}]};
  await writeFile(join(template,'assets/blueprint.json'),JSON.stringify(blueprint));
  await syncRedrawRecognitionRules(analysis,template);
  const first=await loadTemplate({id:'canvas',nodes:[],connections:[]},template),binding=workflowBinding(first);
  assert.equal(binding.stages.recognition.metadata.prompt,prompt);
  assert.equal(binding.stages.recognition.metadata.content,recognitionDescription);
  assert.equal(binding.stages.extraction.metadata.model,'channel::chosen');
  assert.equal(inputsOf(first,binding.stages.extraction)[0].type,'video');
  assert.deepEqual(inputsOf(first,binding.stages.recognition).map(n=>n.id),[binding.stages.extraction.id]);
  assert.equal(binding.stages.extraction.metadata.generationExecutor.id,'extraction');
  Object.assign(binding.stages.recognition.metadata,{prompt:'用户规则',composerContent:'用户规则',content:'已完成全文',taskId:'existing-task',model:'my::model'});
  first.connections=first.connections.filter(e=>e.toNodeId!==binding.stages.recognition.id);
  binding.stages.recognition.metadata.referenceNodeIds=[];
  assert.deepEqual(await loadTemplate(first,template),first);
  const missing=structuredClone(first);missing.nodes=missing.nodes.filter(n=>n.id!==binding.stages.extraction.id);
  const repaired=await loadTemplate(missing,template),next=workflowBinding(repaired);
  assert.ok(next.stages.extraction);
  assert.equal(next.stages.recognition.metadata.content,'已完成全文');
  assert.equal(next.stages.recognition.metadata.taskId,'existing-task');
  assert.equal(next.stages.recognition.metadata.model,'my::model');
  assert.deepEqual(repaired.nodes.filter(n=>n.type==='video').map(n=>n.id),first.nodes.filter(n=>n.type==='video').map(n=>n.id));
  assert.deepEqual(await loadTemplate(repaired,template),repaired);
  const persisted=JSON.parse(await readFile(join(analysis,'references/runtime.json'),'utf8'));
  assert.equal(persisted.providerSettings,config.providerSettings);
  assert.deepEqual(persisted.audioRecognition,config.audioRecognition);
 } finally {await rm(dir,{recursive:true,force:true});}
});
