import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTemplate } from '../template.mjs';
import { assetBranches, labels, workflowBinding, executionOrder, nodeConfiguration, stageState, missingStepInputs, settingsPatch, reconcileRun } from '../model.mjs';
import { executeWorkflow } from '../runner-core.mjs';
import { assetExecutor, syncImageTemplate } from '../runtime-assets.mjs';
import { resetSource } from '../runtime.mjs';
import { generationExecutor, generationFailure } from '../runtime-generation.mjs';
import { hash, retryingClient, serialExecutor } from '../shared.mjs';
import { h3Capabilities, h3Fields } from '../runtime-h3.mjs';
import { resumeH3Queue } from '../h3-queue.mjs';
import { publishRecognition, recognitionOutputFolder } from '../runtime-recognition.mjs';
import { prepareTextStage } from '../runtime-text.mjs';
import { attachReferences, referenceNodes, validateReferences, validateReferenceConfiguration, syncVoiceReferences } from '../references.mjs';
import { sourceFiles, archiveSource } from '../source-directory.mjs';
import { enableAction } from '../action.mjs';
import { flowFault, publicFailure } from '../faults.mjs';
import { mkdtemp, readFile, writeFile, rm, readdir, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';

function fixture() {
  const stages = Object.keys(labels).filter(s => !['action','delivery'].includes(s));
  const nodes = [{ id:'source', type:'video', metadata:{ storageKey:'resource:source1' } },
    ...stages.map(stage => ({ id:stage, type:stage.endsWith('Images') ? 'image' : stage === 'video' ? 'video' : 'text',
      title:stage, position:{x:0,y:0}, metadata:{ model:'model-A', composerContent:stage.endsWith('Images') || stage === 'video' ? '' : stage + '完整规则', ...(stage === 'recognition' ? { redrawWorkflow:{ executionId:'round1', preservedNodeIds:['source'], steps:stages.filter(s=>s!==stage).map(s=>({stage:s,nodeId:s,...(s.endsWith('Plan')?{preserveContent:true}:{})})) } } : {}) } }))];
  const pairs = [['source','recognition'],['recognition','restoration'],['restoration','script'],['script','storyboard'],['storyboard','matching'],['matching','video'],
    ...assetBranches.flatMap(b=>[['restoration',b.stages[0]],[b.stages[0],b.stages[1]],[b.stages[1],b.stages[2]],[b.stages[2],'matching']])];
  return { id:'canvas1', revision:1, nodes, connections:pairs.map(([fromNodeId,toNodeId],i)=>({id:'e'+i,fromNodeId,toNodeId})) };
}
const get = (doc,id) => doc.nodes.find(n=>n.id===id);

test('mode projection reads live models, rules, references and changed edges', () => {
  const doc = fixture();
  get(doc,'script').metadata.model = 'Google';
  get(doc,'matching').metadata.model = 'GPT';
  assert.equal(workflowBinding(doc).stages.script.metadata.model, 'Google');
  get(doc,'script').metadata.composerContent = '新规则';
  assert.equal(nodeConfiguration(workflowBinding(doc).stages.script).composerContent, '新规则');
  doc.connections.push({fromNodeId:'matching',toNodeId:'script'});
  assert.throws(()=>executionOrder(doc), /循环/);
});

test('an exited workflow clears stale running lights without losing receipts or completed stages', () => {
  const stored={status:'running',steps:{recognition:{status:'running',receiptId:'original'},script:{status:'succeeded'}}};
  assert.equal(reconcileRun(stored,{}),stored);
  assert.equal(reconcileRun(stored,{running:true}),stored);
  const stopped=reconcileRun(stored,{running:false});
  assert.equal(stopped.status,'stopped');
  assert.equal(stopped.steps.recognition.status,'pending');
  assert.equal(stopped.steps.recognition.receiptId,'original');
  assert.equal(stopped.steps.script.status,'succeeded');
  assert.equal(stageState(fixture(),'recognition',stopped).status,'pending');
  const failed=reconcileRun(stored,{running:false,error:'执行器连接失败'});
  assert.equal(failed.status,'failed');assert.equal(failed.steps.recognition.error,'执行器连接失败');
  assert.equal(stored.steps.recognition.status,'running');
});

test('video progress exposes the failed reviewed segment and ignores a review from a previous task', () => {
  const doc = fixture();
  const node = { id: 'segment', type: 'video', title: '视频 01-B', metadata: {
    taskId: 'old-task', storageKey: 'resource:clip', taskOutcome: { phase: 'ready' },
    redrawOutput: { controllerNodeId: 'recognition', executionId: 'round1', stage: 'video' },
    redrawVideoReview: { taskId: 'old-task', status: 'failed', issues: ['人物不匹配'] },
  } };
  doc.nodes.push(node);
  assert.deepEqual(stageState(doc, 'video'), { status: 'failed', detail: '视频 01-B：人物不匹配' });
  node.metadata.taskId = 'new-task';
  assert.equal(stageState(doc, 'video').status, 'succeeded');
});

test('loading the reference layout restores media templates to their branches and preserves task results', () => {
  const blueprint = fixture(), original = structuredClone(blueprint);
  const mediaStages = [...assetBranches.map(branch => branch.stages[2]), 'video'];
  for (const [index, stage] of mediaStages.entries()) {
    const node = get(blueprint, stage);
    node.title = stage + ' · 流程模板';
    node.position = {x: 1000, y: index * 800};
    node.metadata.redrawTemplate = {stage, baseTitle: node.title};
  }
  original.nodes.push({id:'settings-folder',type:'frame',metadata:{pluginData:{redrawTemplateSettings:true}}});
  get(original,'recognition').metadata.redrawWorkflow.preservedNodeIds.push('settings-folder');
  for (const stage of mediaStages) {
    const node=get(original,stage);
    node.parentId='settings-folder'; node.metadata.redrawTemplate={stage, baseTitle: stage + '设置'};
    node.metadata.model='user-image-model'; node.metadata.composerContent='用户出图规则';
  }
  get(original,'sceneImages').metadata.taskId='accepted-task';
  get(original,'sceneImages').metadata.storageKey='resource:existing-image';
  const next=applyTemplate(original,blueprint);
  assert(!get(next,'settings-folder'));
  for(const stage of mediaStages){
    const node=get(next,stage);
    assert.equal(node.parentId,undefined);
    assert.equal(node.metadata.model,'user-image-model');
    assert.equal(node.metadata.composerContent,'用户出图规则');
    assert.equal(node.metadata.redrawTemplate.baseTitle,get(blueprint,stage).title);
    assert.deepEqual(node.position,get(blueprint,stage).position);
  }
  assert.equal(get(next,'sceneImages').metadata.taskId,'accepted-task');
  assert.equal(get(next,'sceneImages').metadata.storageKey,'resource:existing-image');
  assert.deepEqual(applyTemplate(next,blueprint),next);
  const reset=resetSource(next,workflowBinding(next),get(next,'source'),{id:'source2'},{identity:'source2'});
  assert.equal(get(reset,'characterImages').title,get(blueprint,'characterImages').title);
  assert.equal(get(reset,'characterImages').metadata.composerContent,'用户出图规则');
});

test('binding a completed generation does not change rules or trigger another paid attempt', async () => {
  const {runtime, doc, executions} = fakeRuntime();
  runtime.sources = async () => [null];
  const original = runtime.execute;
  runtime.execute = async (stage, intent) => {
    const completedBasis = await runtime.basis(doc, get(doc, stage), stage);
    const result = await original(stage, intent);
    Object.assign(get(doc, stage).metadata, {
      content: '完整还原结果', taskId: 'original-task', taskOutcome: {phase: 'ready'},
      generationEffectKeys: ['attach-node:original-task:restoration:0'], outputParameterWarning: '输出说明',
    });
    return {...result, completedBasis};
  };
  const request = {action: 'run', canvasId: doc.id, stage: 'restoration'};
  assert.equal((await executeWorkflow({...request, operationId: 'first'}, runtime)).status, 'succeeded');
  assert.equal((await executeWorkflow({...request, operationId: 'continue'}, runtime)).status, 'succeeded');
  assert.equal(executions.length, 1);
  get(doc, 'restoration').metadata.composerContent = '用户修改后的规则';
  await executeWorkflow({...request, operationId: 'edited'}, runtime);
  assert.equal(executions.length, 2);
});

test('template load is idempotent, joins matching to video, retains edits and disconnected edges', () => {
  const blueprint = fixture();
  blueprint.nodes.push({id:'results',type:'frame',metadata:{}});
  get(blueprint,'recognition').metadata.redrawWorkflow.preservedNodeIds.push('results');
  const first = applyTemplate({id:'empty',nodes:[],connections:[]}, blueprint);
  const count = first.nodes.length;
  get(first,'script').metadata.composerContent = '用户完整剧本要求';
  get(first,'script').metadata.content = '已返回正文';
  first.connections = first.connections.filter(e=>!(e.fromNodeId==='script'&&e.toNodeId==='storyboard'));
  const second = applyTemplate(first, blueprint);
  assert.equal(second.nodes.length,count);
  assert.equal(get(second,'script').metadata.composerContent,'用户完整剧本要求');
  assert.equal(get(second,'script').metadata.content,'已返回正文');
  assert(!second.connections.some(e=>e.fromNodeId==='script'&&e.toNodeId==='storyboard'));
  assert(second.connections.some(e=>e.fromNodeId==='matching'&&e.toNodeId==='video'));
  for (const edge of second.connections) assert(second.nodes.some(n=>n.id===edge.fromNodeId)&&second.nodes.some(n=>n.id===edge.toNodeId));
});

test('optional action runs only when it is the actual storyboard input', () => {
  const doc=fixture(), action={id:'action',type:'text',metadata:{}};
  doc.nodes.push(action);
  get(doc,'recognition').metadata.redrawWorkflow.steps.push({stage:'action',nodeId:'action'});
  assert(!executionOrder(doc).includes('action'));
  assert.equal(stageState(doc,'action').status,'skipped');
  doc.connections=doc.connections.filter(e=>!(e.fromNodeId==='script'&&e.toNodeId==='storyboard'));
  doc.connections.push({fromNodeId:'script',toNodeId:'action'},{fromNodeId:'action',toNodeId:'storyboard'});
  assert(executionOrder(doc).indexOf('action')<executionOrder(doc).indexOf('storyboard'));
});

test('clicking action changes references, preserves the original V8 prompt, and reuses its editable node', () => {
  const doc=fixture();
  get(doc,'storyboard').metadata.referenceNodeIds=['script'];
  get(doc,'storyboard').metadata.composerContent='完整V8规则\n禁止生成背景音乐。';
  const first=enableAction(doc,'完整动作规则');
  const action=workflowBinding(first).stages.action;
  assert.equal(action.metadata.model,'model-A');
  assert.equal(action.metadata.composerContent,'完整动作规则');
  assert.equal(get(first,'storyboard').metadata.composerContent,get(doc,'storyboard').metadata.composerContent);
  assert.deepEqual(get(first,'storyboard').metadata.referenceNodeIds,[action.id]);
  assert(!missingStepInputs(first,'storyboard').includes('script'));
  assert(!first.connections.some(e=>e.fromNodeId==='script'&&e.toNodeId==='storyboard'));
  action.metadata.composerContent='用户新规则';action.metadata.model='用户模型';
  const second=enableAction(first,'不能覆盖');
  assert.equal(second.nodes.length,first.nodes.length);
  assert.equal(workflowBinding(second).stages.action.metadata.model,'用户模型');
  assert.equal(workflowBinding(second).stages.action.metadata.composerContent,'用户新规则');
  assert.equal(executionOrder(second).filter(s=>s==='action').length,1);
});

test('existing image/audio nodes can be manually connected; rename follows live role and disconnect releases it', () => {
  const doc=fixture();
  doc.nodes.push({id:'face',type:'image',title:'小明,哥哥.png',metadata:{storageKey:'resource:face'}});
  doc.connections.push({fromNodeId:'face',toNodeId:'characterPlan'});
  assert.equal(referenceNodes(doc,'characters')[0].role,'小明,哥哥');
  get(doc,'face').title='小红';
  assert.equal(referenceNodes(doc,'characters')[0].role,'小红');
  const next=resetSource(doc,workflowBinding(doc),get(doc,'source'),{id:'next'},{identity:'next'});
  assert(get(next,'face'));
  doc.connections=doc.connections.filter(e=>e.fromNodeId!=='face');
  assert.deepEqual(referenceNodes(doc,'characters'),[]);
});

test('new source removes only owned results and retains fixed prompts, references and unrelated nodes', () => {
  const doc=fixture(), binding=workflowBinding(doc);
  binding.controller.metadata.pluginData={redrawMode:{characters:[{nodeId:'face',role:'演员'}]},redrawDelivery:{savedPath:'old'}};
  doc.nodes.push({id:'face',type:'image',metadata:{redrawOutput:{controllerNodeId:'recognition',executionId:'round1'},storageKey:'resource:face'}},
    {id:'old-image',type:'image',metadata:{redrawOutput:{controllerNodeId:'recognition',executionId:'round1'}}},
    {id:'persistent',type:'image',metadata:{redrawPersistent:true,redrawOutput:{controllerNodeId:'recognition',executionId:'round1'}}},
    {id:'other',type:'text',metadata:{content:'独立手稿'}});
  get(doc,'script').metadata.taskId='old-task';get(doc,'script').metadata.content='上一片';
  get(doc,'characterPlan').metadata.content='固定完整前缀';
  get(doc,'source').metadata.videoPreview={storageKey:'resource:old-preview'};
  get(doc,'source').metadata.durationMs=999;
  const result=resetSource(doc,workflowBinding(doc),get(doc,'source'),{id:'source2',size:123}, {identity:'file2',name:'第二集.mp4'});
  assert(!get(result,'old-image'));assert(get(result,'face'));assert.equal(get(result,'other').metadata.content,'独立手稿');
  assert(get(result,'persistent'));
  assert.equal(get(result,'script').metadata.composerContent,'script完整规则');
  assert.equal(get(result,'characterPlan').metadata.content,'固定完整前缀');
  assert(!get(result,'script').metadata.taskId);assert(!get(result,'script').metadata.content);
  assert.equal(get(result,'source').metadata.storageKey,'resource:source2');
  assert.equal(get(result,'source').title,'第二集.mp4');
  assert.equal(get(result,'source').metadata.bytes,123);
  assert(!get(result,'source').metadata.videoPreview);assert(!get(result,'source').metadata.durationMs);
  assert(!get(result,'recognition').metadata.pluginData.redrawDelivery);
});

function fakeRuntime(doc=fixture()) {
  const executions=[], imports=[];
  const runtime={read:async()=>structuredClone(doc), updateRun:async(_,run)=>{get(doc,'recognition').metadata.pluginData={redrawRun:structuredClone(run)};},
    sources:async()=>[{name:'1.mp4',identity:'file1'},{name:'2.mp4',identity:'file2'}],
    importSource:async(_,file)=>{imports.push(file.identity);},
    basis:async(_,node)=>hash(nodeConfiguration(node)), delivered:async()=>true, delay:async()=>{},
    execute:async(stage)=>{executions.push({stage,model:get(doc,stage)?.metadata.model});return {};}};
  return {runtime,doc,executions,imports};
}

test('a stop between video segments remains resumable without marking the video stage successful or failed', async () => {
  const { runtime, doc } = fakeRuntime();
  runtime.sources = async () => [null];
  let stopped = false, attempts = 0;
  runtime.execute = async (stage, intent) => {
    assert.equal(stage, 'video');
    attempts++;
    stopped = true;
    assert.equal(intent.stopped(), true);
    throw flowFault('flow-stopped', '已保留原任务');
  };
  const result = await executeWorkflow({ action: 'run', canvasId: doc.id, stage: 'video', operationId: 'stop' }, runtime, () => stopped);
  assert.equal(result.status, 'stopped');
  assert.equal(result.error, '');
  assert.equal(result.steps.video.status, 'pending');
  assert.equal(attempts, 1);
});

test('single step imports only into an empty current source and never completes or archives the directory file',async()=>{
  const {runtime,doc,imports,executions}=fakeRuntime();
  delete get(doc,'source').metadata.storageKey;
  doc.sourceDirectory='configured';
  let choices=0;
  runtime.sourceForStep=async current=>{
    choices++;
    return get(current,'source').metadata.storageKey ? null : {name:'1.mp4',identity:'file1'};
  };
  runtime.importSource=async(_,file)=>{imports.push(file.identity);get(doc,'source').metadata.storageKey='resource:new';};
  runtime.ensureSource=async()=>false;
  runtime.finishSource=async()=>{throw new Error('单步不能归档');};
  let run=await executeWorkflow({action:'run',canvasId:doc.id,operationId:'one',stage:'recognition'},runtime);
  assert.deepEqual(imports,['file1']);assert.deepEqual(run.completed,[]);
  assert.deepEqual(executions.map(e=>e.stage),['recognition']);
  await executeWorkflow({action:'run',canvasId:doc.id,operationId:'two',stage:'restoration'},runtime);
  assert.equal(choices,2);assert.deepEqual(imports,['file1']);
  assert.deepEqual(executions.map(e=>e.stage),['recognition','restoration']);
});

test('downstream single step may prepare an empty directory source but never auto-runs missing prerequisites',async()=>{
  const {runtime,doc,imports,executions}=fakeRuntime();
  runtime.sourceForStep=async()=>({name:'1.mp4',identity:'file1'});
  runtime.validateStep=(_,stage)=>{const missing=missingStepInputs(doc,stage);if(missing.length)throw Error('请先完成：'+missing.map(s=>labels[s]).join('、'));};
  await assert.rejects(executeWorkflow({action:'run',canvasId:doc.id,operationId:'one',stage:'characters'},runtime),/请先完成：内容还原/);
  assert.deepEqual(imports,['file1']);assert.deepEqual(executions,[]);
  assert.deepEqual(get(doc,'recognition').metadata.pluginData.redrawRun.completed,[]);
});

test('the asset lane uses current canvas nodes and skips recognition, storyboard, delivery and directory advancement', async () => {
  const {runtime,doc,executions,imports}=fakeRuntime();
  doc.sourceDirectory='configured';
  get(doc,'restoration').metadata.content='已完成还原';
  get(doc,'restoration').metadata.taskOutcome={phase:'ready'};
  runtime.sources=async()=>assert.fail('a lane must not scan or advance the directory');
  runtime.finishSource=async()=>assert.fail('a lane must not archive the source');
  const execute=runtime.execute;
  runtime.execute=async(stage,intent)=>{
    assert.deepEqual(missingStepInputs(doc,stage),[]);
    const result=await execute(stage,intent);
    if(stage==='scenes')get(doc,'scenePlan').metadata.model='画布新模型';
    return result;
  };
  const result=await executeWorkflow({action:'run',canvasId:doc.id,kind:'assets',operationId:'assets-one'},runtime);
  assert.equal(result.status,'succeeded');assert.equal(result.kind,'assets');
  for (const branch of assetBranches) assert.deepEqual(executions.map(item=>item.stage).filter(stage=>branch.stages.includes(stage)),branch.stages);
  assert.equal(executions.length,9);
  assert.equal(executions.find(item=>item.stage==='scenePlan').model,'画布新模型');
  assert.deepEqual(imports,[]);assert.deepEqual(result.completed,[]);
  assert.equal(get(doc,'source').metadata.storageKey,'resource:source1');
});

test('an asset branch failure stops new steps and resuming reuses completed work in every category', async () => {
  const {runtime,doc,executions}=fakeRuntime();
  runtime.sources=async()=>assert.fail('a lane must not advance sources');
  const execute=runtime.execute;let fail=true;
  runtime.execute=async(stage,intent)=>{
    if(stage==='characterPlan'&&fail)throw Error('用户需要修正方案');
    return execute(stage,intent);
  };
  const request={action:'run',canvasId:doc.id,kind:'assets'};
  await assert.rejects(executeWorkflow({...request,operationId:'first'},runtime),/用户需要修正方案/);
  assert.equal(executions.filter(item=>item.stage==='characters').length,1);
  assert(!executions.some(item=>item.stage==='characterImages'));
  fail=false;
  const result=await executeWorkflow({...request,operationId:'resume'},runtime);
  assert.equal(result.status,'succeeded');
  for (const branch of assetBranches) assert.deepEqual(executions.map(item=>item.stage).filter(stage=>branch.stages.includes(stage)),branch.stages);
  assert.equal(executions.length,9);
  assert.deepEqual(result.completed,[]);
});

test('asset lane rejects missing upstream and invalid lane requests before starting other steps', async () => {
  const {runtime,doc,executions}=fakeRuntime();
  runtime.validateStep=(current,stage)=>{
    const missing=missingStepInputs(current,stage);
    if(missing.length)throw Error('请先完成：'+missing.map(key=>labels[key]).join('、'));
  };
  await assert.rejects(executeWorkflow({action:'run',canvasId:doc.id,kind:'assets',operationId:'blocked'},runtime),/请先完成：内容还原/);
  assert.deepEqual(executions,[]);
  assert.throws(()=>executionOrder(doc,{lane:'unknown'}),/未知执行线路/);
  assert.throws(()=>executionOrder(doc,{lane:'assets',only:'characters'}),/分别选择/);
});

test('single and full runs use the same executor and read node changes at the next boundary', async()=>{
  const {runtime,doc,executions}=fakeRuntime();
  const execute=runtime.execute;
  runtime.execute=async stage=>{const r=await execute(stage);if(stage==='restoration')get(doc,'script').metadata.model='用户新选模型';return r;};
  await executeWorkflow({action:'run',canvasId:doc.id,operationId:'all'},runtime);
  assert(executions.some(e=>e.stage==='script'&&e.model==='用户新选模型'));
  get(doc,'script').metadata.composerContent='再次修改';
  await executeWorkflow({action:'run',canvasId:doc.id,operationId:'one',stage:'script'},runtime);
  assert.equal(executions.at(-1).stage,'script');
});

test('second file cannot start until the first file has actually exported', async()=>{
  const {runtime,doc,imports}=fakeRuntime();
  let enter, release;
  const entered=new Promise(r=>enter=r), barrier=new Promise(r=>release=r);
  let deliveries=0;
  runtime.execute=async stage=>{if(stage==='delivery'&&deliveries++===0){enter();await barrier;}return {};};
  const running=executeWorkflow({action:'run',canvasId:doc.id,operationId:'all'},runtime);
  await entered;
  assert.deepEqual(imports,['file1']);
  release();await running;
  assert.deepEqual(imports,['file1','file2']);
});

test('asset and storyboard lanes overlap, matching waits for both, and the next node uses live configuration', {timeout: 3000}, async () => {
  const {runtime, doc, executions} = fakeRuntime();runtime.sources = async () => [null];
  let enteredAssets, enteredScript, releaseImages, storyboardDone;
  const assets = new Promise(resolve => enteredAssets = resolve), script = new Promise(resolve => enteredScript = resolve);
  const imageBarrier = new Promise(resolve => releaseImages = resolve), storyboard = new Promise(resolve => storyboardDone = resolve);
  runtime.execute = async stage => {
    executions.push({stage, model: get(doc,stage)?.metadata.model});
    if (stage === 'characters') { enteredAssets(); await script; get(doc,'storyboard').metadata.model='画布新模型'; }
    if (stage === 'script') { enteredScript(); await assets; }
    if (stage === 'characterImages') await imageBarrier;
    if (stage === 'storyboard') storyboardDone();
    return {};
  };
  const running = executeWorkflow({action:'run',canvasId:doc.id,operationId:'parallel'}, runtime);
  try {
    await Promise.all([assets,script,storyboard]);
    assert(!executions.some(e => e.stage === 'matching'));
    assert(executions.some(e => e.stage === 'storyboard' && e.model === '画布新模型'));
  } finally { releaseImages(); }
  await running;
  assert(executions.findIndex(e => e.stage === 'matching') > executions.findIndex(e => e.stage === 'propImages'));
});

test('failure drains the other accepted lane and preserves its success without starting downstream', {timeout:3000}, async () => {
  const {runtime,doc,executions}=fakeRuntime();runtime.sources=async()=>[null];
  let scriptEntered, releaseScript;
  const entered=new Promise(resolve=>scriptEntered=resolve), barrier=new Promise(resolve=>releaseScript=resolve);
  const publish=runtime.updateRun;let failedPublished;
  const failed=new Promise(resolve=>failedPublished=resolve);
  runtime.updateRun=async(id,run)=>{await publish(id,run);if(run.steps.characters?.status==='failed')failedPublished();};
  runtime.execute=async stage=>{
    executions.push({stage});
    if(stage==='script'){scriptEntered();await barrier;}
    if(stage==='characters'){await entered;throw Object.assign(new Error('提交待确认'),{uncertain:true});}
    return {};
  };
  const running=executeWorkflow({action:'run',canvasId:doc.id,operationId:'parallel-failure'},runtime);
  await failed;releaseScript();
  await assert.rejects(running,/提交待确认/);
  const steps=get(doc,'recognition').metadata.pluginData.redrawRun.steps;
  assert.equal(steps.script.status,'succeeded');assert.equal(steps.characters.status,'failed');
  assert.equal(executions.filter(e=>e.stage==='characters').length,4);
  assert(!executions.some(e=>['storyboard','matching','video'].includes(e.stage)));
});

test('only a confirmed failure with backend permission creates a regeneration; ready and recoverable tasks keep their IDs',async()=>{
  const doc=fixture(),files=new Map(),calls=[];
  doc.nodes.push({id:'image',type:'image',title:'人物',metadata:{taskId:'failed-task',taskOutcome:{phase:'failed',regenerate:'allowed'},redrawOutput:{executionId:'round1'}}});
  const runtime={read:async()=>doc,delay:async()=>{},client:{call:async(tool,input)=>{
    calls.push({tool,input});
    if(tool==='canvas.generation.propose')return {proposalId:'retry-quote',source:{canvasRevision:1,modelConfigRevision:1}};
    if(tool==='canvas.generation.regenerate'){get(doc,'image').metadata.taskId='retry-task';get(doc,'image').metadata.taskOutcome={phase:'ready'};return {taskIds:['retry-task']};}
    if(tool==='task.wait')return {completed:true,bound:true};
    throw Error('unexpected '+tool);
  }}};
  Object.assign(runtime,generationExecutor(runtime,{readJSON:async file=>files.get(file),atomicJSON:async(file,value)=>files.set(file,value)},'private'));
  await runtime.collectGeneration(await runtime.submitGeneration('image','image'));
  assert.equal(calls[0].input.regenerate,true);
  assert.equal(calls.filter(c=>c.tool==='canvas.generation.regenerate').length,1);
  await runtime.submitGeneration('image','image');
  get(doc,'image').metadata.taskOutcome={phase:'recoverable',regenerate:'blocked'};
  assert.equal((await runtime.submitGeneration('image','image')).taskId,'retry-task');
  assert.equal(calls.filter(c=>c.tool==='canvas.generation.regenerate').length,1);
  assert.equal(generationFailure(get(doc,'image'),'断线').retryable,false);
});

test('archival failure retains completion across retries and directory changes without regenerating', async()=>{
  const {runtime,doc,executions,imports}=fakeRuntime();
  runtime.sources=async()=>[{identity:'file1',name:'1.mp4'}];
  let fail=true, archived=0;
  runtime.finishSource=async file=>{
    assert(get(doc,'recognition').metadata.pluginData.redrawRun.completed.includes(file.identity));
    archived++; if(fail) throw new Error('移动失败'); return {action:'move',path:'已处理/1.mp4'};
  };
  await assert.rejects(executeWorkflow({action:'run',canvasId:doc.id,operationId:'first'},runtime),/移动失败/);
  const count=executions.length;
  fail=false; doc.sourceDirectory='另一个目录';
  await executeWorkflow({action:'run',canvasId:doc.id,operationId:'again'},runtime);
  assert.equal(executions.length,count);assert.deepEqual(imports,['file1']);assert.equal(archived,2);
});

test('archival copies and verifies actual bytes, never overwrites conflicts and leaves changed source untouched', async()=>{
  const directory=await mkdtemp(join(tmpdir(),'redraw-archive-'));
  try {
    await writeFile(join(directory,'1.mp4'),'original');
    let file=(await sourceFiles(directory)).files[0];
    const archive=join(directory,'已处理');await mkdir(archive);
    const destination=join(archive,'1-'+file.identity.slice(0,12)+'.mp4');
    await writeFile(destination,'existing unrelated');
    await assert.rejects(archiveSource(directory,file),/移动失败/);
    assert.equal(await readFile(destination,'utf8'),'existing unrelated');
    assert.equal(await readFile(file.path,'utf8'),'original');
    await writeFile(destination,'original');
    assert.equal(await archiveSource(directory,file),destination);
    assert.deepEqual((await sourceFiles(directory)).files,[]);
    await writeFile(join(directory,'2.mp4'),'before');file=(await sourceFiles(directory)).files[0];
    await writeFile(file.path,'changed after completion');
    await assert.rejects(archiveSource(directory,file),/文件已变化/);
    assert.equal(await readFile(file.path,'utf8'),'changed after completion');
  }finally{assert.equal(dirname(resolve(directory)),resolve(tmpdir()));await rm(directory,{recursive:true,force:true});}
});

test('transient stage errors retry without a classification flag; uncertain receipts are observed within the same budget', async()=>{
  const {runtime,doc}=fakeRuntime();let count=0;
  runtime.execute=async()=>{if(++count<3){const e=new Error('暂时断线');e.retryable=true;throw e;}return {};};
  await executeWorkflow({action:'run',canvasId:doc.id,operationId:'a',stage:'script'},runtime);assert.equal(count,3);
  get(doc,'script').metadata.model='new';count=0;
  runtime.execute=async()=>{count++;const e=new Error('回执不明');e.uncertain=true;throw e;};
  await assert.rejects(executeWorkflow({action:'run',canvasId:doc.id,operationId:'b',stage:'script'},runtime),/回执不明/);assert.equal(count,4);
});

test('per-item assets isolate prompts and reuse the backend submission queue before collecting originals', async()=>{
  let doc=fixture();get(doc,'characters').metadata.content='A和B';
  const calls=[];
  const runtime={exclusive:serialExecutor(),read:async()=>structuredClone(doc),commitUnlocked:async(_,next)=>{doc=structuredClone(next);},
    assetRules:{parseAssets:()=>[{name:'A'},{name:'B'}],planRules:()=> '前缀',composeAssets:()=>[{name:'A',prompt:'A专属全文'},{name:'B',prompt:'B专属全文'}],parseAuthoredPlan:()=>null},
    delay:async ms=>calls.push(['gap',ms]),submitGeneration:async id=>{calls.push(['submit',id]);return {nodeId:id};},collectGeneration:async receipt=>calls.push(['collect',receipt.nodeId])};
  await assetExecutor(runtime,'characterImages',doc,workflowBinding(doc));
  const outputs=doc.nodes.filter(n=>n.metadata?.redrawAssetItem);
  assert.equal(outputs.length,2);
  assert.equal(outputs[0].metadata.composerContent,'A专属全文');assert.equal(outputs[1].metadata.composerContent,'B专属全文');
  assert(doc.connections.some(e=>e.toNodeId===outputs[0].id&&e.fromNodeId==='characterPlan'));
  assert(!doc.connections.some(e=>e.toNodeId===outputs[0].id&&e.fromNodeId==='characterImages'));
  assert.deepEqual(calls.filter(c=>c[0]==='submit').map(c=>c[1]),outputs.map(n=>n.id));
  assert.deepEqual(calls.filter(c=>c[0]==='collect').map(c=>c[1]),outputs.map(n=>n.id));
  assert(!calls.some(c=>c[0]==='gap'));
  get(doc,'characterImages').metadata.model='model-B';
  get(doc,'characterImages').metadata.composerContent='用户新增的共同出图规则';
  doc.nodes.push({id:'style',type:'image',metadata:{storageKey:'resource:style'}});
  doc.connections.push({fromNodeId:'style',toNodeId:'characterImages'});
  await syncImageTemplate(runtime,outputs[0].id,'characterImages');
  assert.equal(get(doc,outputs[0].id).metadata.model,'model-B');
  assert.equal(get(doc,outputs[0].id).metadata.composerContent,'用户新增的共同出图规则\n\nA专属全文');
  await syncImageTemplate(runtime,outputs[0].id,'characterImages');
  assert.equal(get(doc,outputs[0].id).metadata.composerContent,'用户新增的共同出图规则\n\nA专属全文');
  assert.deepEqual(get(doc,outputs[0].id).metadata.referenceNodeIds,['style']);
  get(doc,outputs[1].id).metadata.taskId='accepted';
  await syncImageTemplate(runtime,outputs[1].id,'characterImages');
  assert.equal(get(doc,outputs[1].id).metadata.model,'model-A');
});

test('native submission replays one stable operation after a lost receipt and never duplicates paid generation',async()=>{
  let doc=fixture();const files=new Map(), seen=[];
  doc.nodes.push({id:'img',type:'image',metadata:{redrawOutput:{executionId:'round1'}}});
  let fail=true;
  const raw={call:async(tool,input)=>{
    if(tool==='canvas.generation.propose')return{proposalId:'quote1',source:{canvasRevision:1,modelConfigRevision:1}};
    if(tool==='canvas.generation.submit'){seen.push(input);get(doc,'img').metadata.taskId='task1';if(fail){fail=false;throw new Error('lost response');}return{taskIds:['task1']};}
    if(tool==='task.wait')return{completed:true,bound:true};
  }};
  const runtime={read:async()=>doc,delay:async()=>{},client:retryingClient(raw,async()=>{})};
  Object.assign(runtime,generationExecutor(runtime,{readJSON:async file=>files.get(file),atomicJSON:async(file,data)=>files.set(file,data)},'private'));
  await runtime.collectGeneration(await runtime.submitGeneration('img','image'));
  assert.equal(seen.length,2);assert.deepEqual(seen[0],seen[1]);
  await runtime.submitGeneration('img','image');assert.equal(seen.length,2);
});

test('APP H3 derives limits from live schema and uses the planned segment duration',()=>{
  const definition={configurableItems:{prompt:{required:true},duration:{required:true,choices:[5,6,7,8]},resolution:{required:true,choices:['720P']},
    input_mode:{choices:['ref']},image_1:{kind:'file',type:'image'},image_2:{kind:'file',type:'image'}}};
  const template={metadata:{appH3:{fields:{resolution:'720P',input_mode:'ref'}}}};
  assert.equal(h3Capabilities(definition,template.metadata.appH3.fields).references.maxImages,2);
  const node={metadata:{videoSegmentPlan:{durationSeconds:6.5,outputSeconds:7,videoMotionPrompt:'本段全文'}}};
  assert.equal(h3Fields(definition,node,template).duration,7);
  node.metadata.videoSegmentPlan.outputSeconds=4;
  assert.throws(()=>h3Fields(definition,node,template),/范围/);
});

test('resuming a failed stage retains its receipt even when node runtime/config changes', async()=>{
  const {runtime,doc}=fakeRuntime();const receipts=[];
  runtime.execute=async(_,intent)=>{receipts.push(intent.receiptId);throw new Error('lost response');};
  await assert.rejects(executeWorkflow({action:'run',canvasId:doc.id,stage:'script',operationId:'a'},runtime));
  get(doc,'script').metadata.taskId='already-accepted';get(doc,'script').metadata.model='new-model';
  runtime.execute=async(_,intent)=>{receipts.push(intent.receiptId);return {};};
  await executeWorkflow({action:'run',canvasId:doc.id,stage:'script',operationId:'b'},runtime);
  assert.equal(receipts[0],receipts[1]);
});

test('graph edits at a boundary change remaining execution order',async()=>{
  const {runtime,doc,executions}=fakeRuntime();runtime.sources=async()=>[null];
  const original=runtime.execute;
  runtime.execute=async(stage,intent)=>{const r=await original(stage,intent);if(stage==='restoration')doc.connections.push({fromNodeId:'scenes',toNodeId:'script'});return r;};
  await executeWorkflow({action:'run',canvasId:doc.id,operationId:'a'},runtime);
  assert(executions.findIndex(e=>e.stage==='scenes')<executions.findIndex(e=>e.stage==='script'));
});

test('APP H3 resumes its original queue item but never starts unrelated pending work',async()=>{
  const calls=[],call=async cmd=>calls.push(cmd),item={queueId:'own',status:'pending'};
  await resumeH3Queue(call,{dispatching:false,items:[item]},'own');
  assert.deepEqual(calls,['queue-start']);calls.length=0;
  await assert.rejects(resumeH3Queue(call,{dispatching:false,items:[item,{queueId:'other',status:'pending'}]},'own'),/其他/);
  assert.equal(calls.length,0);
  await resumeH3Queue(call,{dispatching:true,items:[item]},'own');assert.equal(calls.length,0);
});

test('recognition publishes exact source and all shots; a source switch prevents publication',async()=>{
  const doc=fixture();doc.nodes.push({id:'shot1',type:'text',parentId:'shots',metadata:{shotAnalysisExecutionId:'new-round',shot:{index:1}}},
    {id:'clip1',type:'video',parentId:'shots',metadata:{shotAnalysisExecutionId:'new-round',shot:{index:1}}},
    {id:'shots',type:'frame',title:'待识别',metadata:{}});
  doc.connections.push({fromNodeId:'recognition',toNodeId:'shots'});
  assert.equal(recognitionOutputFolder(doc,get(doc,'recognition')).id,'shots');
  let fresh=structuredClone(doc),patches=[];
  const runtime={read:async()=>fresh,patch:async(_,nodes)=>patches.push(nodes)};
  const result={executionId:'new-round',shotCount:1,output:{folderId:'shots'}};
  await publishRecognition(runtime,doc,workflowBinding(doc),result,'识别全文\n## 完整原声逐句清单\n对白');
  const controller=patches[0].find(n=>n.id==='recognition');
  assert.equal(controller.metadata.shotAnalysisInput.sourceResourceId,'source1');
  assert.deepEqual(controller.metadata.shotAnalysisInput.sourceNodeIds,['shot1']);
  assert(controller.metadata.content.includes('## 完整原声记录'));
  assert.equal(patches[0].find(n=>n.id==='shots').title,'原片识别结果 · 1 镜');
  assert.equal(patches[0].find(n=>n.id==='clip1').metadata.redrawOutput.executionId,'new-round');
  const mismatch=structuredClone(fresh);mismatch.nodes.push({id:'another-folder',type:'frame',metadata:{}});
  mismatch.connections.push({fromNodeId:'recognition',toNodeId:'another-folder'});
  assert.throws(()=>recognitionOutputFolder(mismatch,get(mismatch,'recognition')),/多个结果文件夹/);
  patches=[];get(fresh,'source').metadata.storageKey='resource:another';
  await assert.rejects(publishRecognition(runtime,doc,workflowBinding(doc),result,'## 完整原声逐句清单'),/原片已变化/);
  assert.equal(patches.length,0);
  for(const field of ['model','composerContent']) {
    fresh=structuredClone(doc);get(fresh,'recognition').metadata[field]='changed-after-recognition';
    await assert.rejects(publishRecognition(runtime,doc,workflowBinding(doc),result,'## 完整原声逐句清单'),/规则或模型已变化/);
    assert.equal(patches.length,0);
  }
});

test('edited unsubmitted text quotes can refresh, but accepted or uncertain receipts stay frozen',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'redraw-receipt-'));
  const doc=fixture(),file=join(directory,'native-receipt.json');let created=0,basis='rules-A';
  const state={readJSON:async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}},
    atomicJSON:async(path,value)=>writeFile(path,JSON.stringify(value))};
  const call=async()=>{let value=await state.readJSON(file);if(!value){value={status:'prepared',receiptFile:file,quote:++created};await state.atomicJSON(file,value);}return value;};
  const runtime={read:async()=>doc,basis:async()=>basis};
  try{
    assert.equal((await prepareTextStage(runtime,call,state,directory,'script','one')).basis,'rules-A');
    basis='rules-B';
    assert.equal((await prepareTextStage(runtime,call,state,directory,'script','one')).basis,'rules-B');assert.equal(created,2);
    assert((await readdir(directory)).some(name=>name.includes('.unsubmitted-')));
    await state.atomicJSON(file,{status:'submitting',receiptFile:file,operationId:'original'});basis='rules-C';
    assert.equal((await prepareTextStage(runtime,call,state,directory,'script','one')).basis,'rules-B');assert.equal(created,2);
    assert.equal((await state.readJSON(file)).operationId,'original');
  }finally{assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert(directory.includes('redraw-receipt-'));await rm(directory,{recursive:true,force:true});}
});

test('text retries replace only a confirmed failed receipt permitted by backend outcome',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'redraw-text-retry-')),file=join(directory,'receipt.json'),doc=fixture();
  const state={readJSON:async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}},atomicJSON:async(path,value)=>writeFile(path,JSON.stringify(value))};
  let created=0;
  const call=async()=>{let receipt=await state.readJSON(file);if(!receipt){receipt={status:'prepared',receiptFile:file,quote:++created};await state.atomicJSON(file,receipt);}return receipt;};
  const runtime={read:async()=>doc,basis:async()=> 'same-rules'};
  try{
    await state.atomicJSON(file,{status:'task-needs-attention',receiptFile:file,taskIds:['failed-task']});
    get(doc,'script').metadata.taskOutcome={phase:'recoverable',regenerate:'blocked'};
    await prepareTextStage(runtime,call,state,directory,'script','first');assert.equal(created,0);
    get(doc,'script').metadata.taskOutcome={phase:'failed',regenerate:'allowed'};
    await prepareTextStage(runtime,call,state,directory,'script','first');assert.equal(created,1);
    assert((await readdir(directory)).some(name=>name.includes('.failed-')));
    await prepareTextStage(runtime,call,state,directory,'script','first');assert.equal(created,1);
  }finally{assert.equal(dirname(resolve(directory)),resolve(tmpdir()));await rm(directory,{recursive:true,force:true});}
});

test('reference nodes are independent upload drafts and survive switching the source', () => {
  let doc = fixture();
  for (const [kind, id] of [['characters','face'], ['voices','voice']]) {
    doc.nodes.push({id,type:kind==='characters'?'image':'audio',title:'',metadata:{}});
    doc = attachReferences(doc, kind, [id]);
    assert.deepEqual(validateReferences(doc, kind, [{nodeId:id,role:''}]), [{ nodeId: id, role: '' }]);
    assert.throws(() => validateReferenceConfiguration(doc, kind), /角色名/);
    doc.nodes[doc.nodes.findIndex(n => n.id === 'recognition')] = settingsPatch(workflowBinding(doc).controller, { [kind]: [{ nodeId: id, role: 'A,哥哥' }] });
    assert.throws(() => validateReferenceConfiguration(doc, kind), /上传/);
    get(doc, id).metadata.storageKey = 'resource:' + id;
    validateReferenceConfiguration(doc, kind);
  }
  assert.equal(get(doc, 'face').type, 'image');
  assert.equal(get(doc, 'voice').type, 'audio');
  const next = resetSource(doc, workflowBinding(doc), get(doc,'source'), { id: 'new' }, { identity:'new' });
  assert.equal(get(next,'face').metadata.storageKey,'resource:face');
  assert.equal(get(next,'voice').metadata.storageKey,'resource:voice');
  assert.throws(() => validateReferences(doc,'voices',[{nodeId:'face',role:'A'}]), /类型/);
});

test('faces go only to their own asset images; replacing voices updates only unsubmitted matching segments', async () => {
  let doc = fixture();
  for (const [id, type] of [['face-A','image'],['face-B','image'],['voice-A','audio'],['voice-B','audio'],['voice-new','audio']]) doc.nodes.push({ id, type, metadata:{ storageKey:'resource:'+id } });
  get(doc,'recognition').metadata.pluginData = { redrawMode: {
    characters:[{nodeId:'face-A',role:'A'},{nodeId:'face-B',role:'B'}],
    voices:[{nodeId:'voice-A',role:'A'},{nodeId:'voice-B',role:'B'}] } };
  doc=attachReferences(attachReferences(doc,'characters',['face-A','face-B']),'voices',['voice-A','voice-B']);
  get(doc,'characters').metadata.content='A和B';
  const runtime = { exclusive:serialExecutor(), read:async()=>structuredClone(doc), commitUnlocked:async(_,next)=>{doc=structuredClone(next);},
    commit:(previous,next)=>runtime.exclusive(()=>runtime.commitUnlocked(previous,next)),
    assetRules:{ parseAssets:()=>[{name:'A'},{name:'B'}], planRules:()=>'', composeAssets:()=>[{name:'A',prompt:'A的全文'},{name:'B',prompt:'B的全文'}], parseAuthoredPlan:()=>null } };
  await assetExecutor(runtime,'characterPlan',doc,workflowBinding(doc));
  const images=doc.nodes.filter(n=>n.metadata?.redrawAssetItem);
  assert.deepEqual(images.map(n=>n.metadata.referenceNodeIds),[['face-A'],['face-B']]);
  doc.nodes.push({id:'segment',type:'video',metadata:{composerContent:'A说话',referenceNodeIds:[images[0].id]}});
  await syncVoiceReferences(runtime,'segment');
  assert.deepEqual(get(doc,'segment').metadata.referenceNodeIds,[images[0].id,'voice-A']);
  workflowBinding(doc).controller.metadata.pluginData.redrawMode.voices=[{nodeId:'voice-new',role:'A'}];
  doc.connections=doc.connections.filter(edge=>!(edge.toNodeId==='video'&&edge.fromNodeId.startsWith('voice-')));
  doc=attachReferences(doc,'voices',['voice-new']);
  await syncVoiceReferences(runtime,'segment');
  assert.deepEqual(get(doc,'segment').metadata.referenceNodeIds,[images[0].id,'voice-new']);
  assert(!doc.connections.some(e=>e.toNodeId==='segment'&&e.fromNodeId==='voice-A'));
  get(doc,'segment').metadata.taskId='accepted';
  workflowBinding(doc).controller.metadata.pluginData.redrawMode.voices=[];
  await syncVoiceReferences(runtime,'segment');
  assert.deepEqual(get(doc,'segment').metadata.referenceNodeIds,[images[0].id,'voice-new']);
});

test('single-step missing input fails on that step and does not run upstream or advance to another file', async () => {
  const {runtime,doc,executions,imports}=fakeRuntime();
  runtime.validateStep=(canvas,stage)=>{const missing=missingStepInputs(canvas,stage);if(missing.length)throw flowFault('step-input','请先完成：'+missing.map(s=>labels[s]).join('、'));};
  await assert.rejects(executeWorkflow({action:'run',canvasId:doc.id,operationId:'blocked',stage:'script'},runtime), /内容还原/);
  assert.deepEqual(executions,[]); assert.deepEqual(imports,[]);
  assert.equal(get(doc,'recognition').metadata.pluginData.redrawRun.steps.script.status,'failed');
  get(doc,'restoration').metadata={content:'完整还原',taskOutcome:{phase:'ready'}};
  await executeWorkflow({action:'run',canvasId:doc.id,operationId:'fixed',stage:'script'},runtime);
  assert.deepEqual(executions.map(e=>e.stage),['script']); assert.deepEqual(imports,[]);
});

test('directory selection validates real folders, reports natural-order video counts and keeps diagnostics private',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'redraw-folder-'));
  try {
    await writeFile(join(directory,'10.mp4'),''); await writeFile(join(directory,'2.MOV'),''); await writeFile(join(directory,'notes.txt'),'');
    await mkdir(join(directory,'nested')); await writeFile(join(directory,'nested','1.mp4'),'');
    const result=await sourceFiles(directory);
    assert.deepEqual(result.files.map(f=>f.name),['2.MOV','10.mp4']);
    await assert.rejects(sourceFiles(join(directory,'notes.txt')),/请选择文件夹/);
    await assert.rejects(sourceFiles(join(directory,'absent')),error=>{const failure=publicFailure(error);assert.equal(failure.code,'directory-access');assert(!failure.message.includes(directory));return true;});
    await mkdir(join(directory,'empty')); assert.deepEqual((await sourceFiles(join(directory,'empty'))).files,[]);
    const privateFailure=publicFailure(new Error('https://upstream.invalid?api_key=private secret'));
    assert(!privateFailure.message.includes('private')); assert(!privateFailure.message.includes('upstream'));
  } finally { assert.equal(dirname(resolve(directory)),resolve(tmpdir())); await rm(directory,{recursive:true,force:true}); }
});
