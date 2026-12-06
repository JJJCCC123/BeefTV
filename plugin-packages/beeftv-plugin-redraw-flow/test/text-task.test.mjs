import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyScriptInstruction, scriptInstruction, applyStoryboardInstruction, storyboardInstruction} from '../text-task.mjs';
import {applyTemplate} from '../template.mjs';
import {workflowBinding} from '../model.mjs';

test('the standard template gains its execution intent without rewriting its text, result or task', () => {
  const node={id:'script',type:'text',metadata:{composerContent:'格式样例',prompt:'格式样例',content:'旧结果',taskId:'original'}};
  applyScriptInstruction(node,'格式样例');
  assert.deepEqual(node.metadata,{composerContent:'格式样例',prompt:'格式样例',content:'旧结果',taskId:'original',generationInstruction:scriptInstruction});
  const custom={metadata:{composerContent:'用户自定规则'}}, configured={metadata:{composerContent:'格式样例',generationInstruction:'用户执行要求'}};
  applyScriptInstruction(custom,'格式样例');applyScriptInstruction(configured,'格式样例');
  assert.deepEqual(custom.metadata,{composerContent:'用户自定规则'});
  assert.equal(configured.metadata.generationInstruction,'用户执行要求');
});

test('V8 execution intent preserves the full authored rules and existing results on blank, missing and repeat loads', () => {
  const blueprint={nodes:[{id:'source',type:'video',metadata:{}},
    {id:'recognition',type:'text',metadata:{redrawWorkflow:{steps:[{stage:'storyboard',nodeId:'storyboard'}]}}},
    {id:'storyboard',type:'text',metadata:{composerContent:'完整V8及启动词',prompt:'完整V8及启动词'}}],
    connections:[{fromNodeId:'source',toNodeId:'recognition'}]};
  applyStoryboardInstruction(blueprint.nodes[2], '完整V8及启动词');
  const blank=applyTemplate({id:'canvas',nodes:[],connections:[]},blueprint);
  const node=workflowBinding(blank).stages.storyboard;
  assert.equal(node.metadata.generationInstruction,storyboardInstruction);
  delete node.metadata.generationInstruction;
  Object.assign(node.metadata,{content:'已返回的分镜全文',taskId:'original',taskOutcome:{phase:'ready'}});
  const before=structuredClone(blank);
  const loaded=applyTemplate(blank,blueprint);
  workflowBinding(before).stages.storyboard.metadata.generationInstruction=storyboardInstruction;
  assert.deepEqual(loaded,before);
  assert.deepEqual(applyTemplate(loaded,blueprint),loaded);
  const missing={...blank,nodes:blank.nodes.filter(n=>n.id!=='storyboard')};
  assert.equal(workflowBinding(applyTemplate(missing,blueprint)).stages.storyboard.metadata.generationInstruction,storyboardInstruction);
  const custom={metadata:{composerContent:'自定义V8'}},configured={metadata:{composerContent:'完整V8及启动词',generationInstruction:'我的执行要求'}};
  applyStoryboardInstruction(custom,'完整V8及启动词');applyStoryboardInstruction(configured,'完整V8及启动词');
  assert.equal(custom.metadata.generationInstruction,undefined);
  assert.equal(configured.metadata.generationInstruction,'我的执行要求');
});

test('blank, missing-node and existing standard canvas loading all get the execution intent', () => {
  const blueprint={nodes:[{id:'source',type:'video',metadata:{}},{id:'recognition',type:'text',metadata:{redrawWorkflow:{steps:[{stage:'script',nodeId:'script'}]}}},
    {id:'script',type:'text',metadata:{composerContent:'格式样例',prompt:'格式样例',generationInstruction:scriptInstruction}}],connections:[{fromNodeId:'source',toNodeId:'recognition'}]};
  const empty={id:'canvas',nodes:[],connections:[]};
  const blank=applyTemplate(empty,blueprint);
  assert.equal(workflowBinding(blank).stages.script.metadata.generationInstruction,scriptInstruction);
  const old=structuredClone(blank);delete workflowBinding(old).stages.script.metadata.generationInstruction;
  Object.assign(workflowBinding(old).stages.script.metadata,{content:'旧结果',taskId:'original'});
  const loaded=applyTemplate(old,blueprint);
  assert.equal(workflowBinding(loaded).stages.script.metadata.generationInstruction,scriptInstruction);
  assert.equal(workflowBinding(loaded).stages.script.metadata.content,'旧结果');
  assert.equal(workflowBinding(loaded).stages.script.metadata.taskId,'original');
  const missing={...old,nodes:old.nodes.filter(n=>n.id!=='script')};
  assert.equal(workflowBinding(applyTemplate(missing,blueprint)).stages.script.metadata.generationInstruction,scriptInstruction);
});
