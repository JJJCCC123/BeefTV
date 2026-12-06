import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, readdir, rm} from 'node:fs/promises';
import {join, dirname, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {validateTextOutput} from '../text-validation.mjs';
import {prepareTextStage, recordTextReviewFailure} from '../runtime-text.mjs';
import {executeWorkflow} from '../runner-core.mjs';
import {hash} from '../shared.mjs';
import {retryOperation} from '../retry.mjs';

function fixture(script, storyboard) {
  return {id:'canvas', nodes:[
    {id:'recognition', type:'text', metadata:{redrawWorkflow:{steps:[
      {stage:'script',nodeId:'script'}, {stage:'storyboard',nodeId:'storyboard'},
    ]}}},
    {id:'script', type:'text', metadata:{content:script}},
    {id:'storyboard', type:'text', metadata:{content:storyboard}},
  ], connections:[{fromNodeId:'script',toNodeId:'storyboard'}]};
}

test('a clarification reply is not a script and stops before V8 without automatic resubmission', async () => {
  const doc = fixture('你提供了两段不同的素材。\n你希望我如何处理？请粘贴需要处理的内容。', '');
  let attempts = 0;
  await assert.rejects(retryOperation(async () => { attempts++; validateTextOutput(doc, 'script'); }), error => {
    assert.equal(error.flowCode, 'text-no-artifact');
    assert.equal(error.retryable, false);
    return /没有生成剧本/.test(error.message);
  });
  assert.equal(attempts, 1);
  doc.nodes[1].metadata.content = '第一集\n片段 1-1\n场：林间·日·外\n人：男子\n△ 男子看向林间。\n男子：“请提供帮助。”';
  assert.doesNotThrow(() => validateTextOutput(doc, 'script'));
});

test('V8 refuses an explicit partial draft, missing numbers and truncated code fences', () => {
  for (const text of [
    '【视频编号01】\n尚未完成全稿。',
    '【视频编号01】\n后续歌词尚未编译',
    '【视频编号01】\n不能视为完整分镜',
    '【视频编号02】\n完整内容',
    '【视频编号01】\n【视频编号03】',
    '【视频编号01】\n【视频编号01】',
    '```plaintext\n【视频编号01】\n内容尚在代码块里',
    '',
  ]) assert.throws(() => validateTextOutput(fixture('',text),'storyboard'), {flowCode:'text-incomplete'});
});

test('V8 reports a declared opening batch as incomplete before dialogue comparison without repeated regeneration', async () => {
  const script = '甲：“开头原话。”\n乙：“结尾原话。”';
  for (const note of ['本批从开头至提问，不代表全剧编译完成。',
    '后续从他的原文台词开始承接；第一集余下内容及第二、三集尚未输出。']) {
    const doc = fixture(script, '【公开预检】\n' + note + '\n【视频编号01】\n声音与台词：甲：“开头原话。”');
    let attempts = 0;
    await assert.rejects(retryOperation(async () => { attempts++; validateTextOutput(doc, 'storyboard'); }), error => {
      assert.equal(error.retryable, false);
      assert.equal(error.flowCode, 'text-incomplete');
      assert.match(error.message, /部分分镜/);
      return true;
    });
    assert.equal(attempts, 1);
  }
});

test('V8 covers split dialogue in order, including repeated lines and common quotation styles', () => {
  const script='甲：“开始，出发！”\n乙：「一起回家。」\n甲：『开始，出发！』';
  const valid='```plaintext\n【视频编号01】\n甲：“开始。”\n甲：“出发！”\n乙："一起回家！"\n```\n```plaintext\n【视频编号02】\n甲：“开始，出发。”\n```';
  assert.doesNotThrow(() => validateTextOutput(fixture(script,valid),'storyboard'));
  const missingRepeat='【视频编号01】\n甲：“开始，出发！”\n乙：“一起回家。”';
  assert.throws(() => validateTextOutput(fixture(script,missingRepeat),'storyboard'), /上游不一致/);
  assert.throws(() => validateTextOutput(fixture('甲：“前句。”\n乙：“后句。”','【视频编号01】\n乙：“后句。”\n甲：“前句。”'),'storyboard'), /上游不一致/);
  assert.doesNotThrow(() => validateTextOutput(fixture('△人物沿通道走到出口。','【视频编号01】\n人物沿通道走到出口。'),'storyboard'));
});

test('an old succeeded but invalid result is collected by its original receipt before any repair', async () => {
  const doc=fixture('', '【视频编号01】\n尚未完成全稿。');
  const prior={directory:'',completed:[],steps:{storyboard:{status:'succeeded',basis:'current-rules',receiptId:'accepted-receipt'}}};
  doc.nodes[0].metadata.pluginData={redrawRun:prior};
  const receipts=[];
  const runtime={read:async()=>doc, sourceForStep:async()=>null, basis:async()=> 'current-rules',
    delivered:async(current,stage)=>{try {validateTextOutput(current,stage);return true;}catch{return false;}},
    updateRun:async(_,run)=>{doc.nodes[0].metadata.pluginData.redrawRun=structuredClone(run);},
    execute:async(_,intent)=>{receipts.push(intent.receiptId);doc.nodes[2].metadata.content='【视频编号01】\n完整结果';return {};},
    delay:async()=>{},
  };
  const request={canvasId:doc.id,stage:'storyboard',action:'run'};
  assert.equal((await executeWorkflow({...request,operationId:'repair'},runtime)).status,'succeeded');
  assert.deepEqual(receipts,['accepted-receipt']);
  await executeWorkflow({...request,operationId:'resume'},runtime);
  assert.equal(receipts.length,1);
  runtime.basis=async()=> 'user-edited-rules';
  await executeWorkflow({...request,operationId:'edited'},runtime);
  assert.deepEqual(receipts,['accepted-receipt','user-edited-rules']);
});

test('text quality repair requires the recorded failed review, matching task and backend permission', async () => {
  const directory=await mkdtemp(join(tmpdir(),'redraw-quality-'));
  const file=join(directory,'native.json'),doc=fixture('', '【视频编号01】\n尚未完成全稿。');
  const node=doc.nodes[2];
  node.metadata.taskId='partial-task';
  node.metadata.taskOutcome={phase:'ready',regenerate:'allowed'};
  const state={readJSON:async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}},
    atomicJSON:async(path,value)=>writeFile(path,JSON.stringify(value))};
  let proposals=0;
  const call=async()=>{
    let receipt=await state.readJSON(file);
    if(!receipt){receipt={status:'prepared',receiptFile:file,proposal:++proposals};await state.atomicJSON(file,receipt);}
    return receipt;
  };
  const runtime={read:async()=>doc,basis:async()=> 'complete-rules',commitUnlocked:async(_,next)=>{Object.assign(node, next.nodes.find(current=>current.id===node.id));}};
  try {
    await state.atomicJSON(file,{status:'delivered-unreviewed',receiptFile:file,taskIds:['partial-task']});
    await prepareTextStage(runtime,call,state,directory,'storyboard','original');
    assert.equal(proposals,0,'normal delivered results never regenerate automatically');
    const invalidFile=join(directory,'stage-invalid-'+hash(['storyboard','original'])+'.json');
    await state.atomicJSON(invalidFile,{taskId:'another-task'});
    await prepareTextStage(runtime,call,state,directory,'storyboard','original');
    assert.equal(proposals,0);
    await state.atomicJSON(invalidFile,{taskId:'partial-task'});
    node.metadata.taskOutcome={phase:'recoverable',regenerate:'blocked'};
    await prepareTextStage(runtime,call,state,directory,'storyboard','original');
    assert.equal(proposals,0,'recoverable tasks retain their accepted receipt');
    node.metadata.taskOutcome={phase:'ready',regenerate:'allowed'};
    await state.atomicJSON(file,{status:'delivered-unreviewed',receiptFile:file,taskIds:['unrelated-task']});
    await prepareTextStage(runtime,call,state,directory,'storyboard','original');
    assert.equal(proposals,0,'a different native task must not be archived');
    await state.atomicJSON(file,{status:'delivered-unreviewed',receiptFile:file,taskIds:['partial-task']});
    await prepareTextStage(runtime,call,state,directory,'storyboard','original');
    assert.equal(proposals,1);
    assert((await readdir(directory)).some(name=>name.includes('.failed-')));
    await prepareTextStage(runtime,call,state,directory,'storyboard','original');
    assert.equal(proposals,1,'a quality retry creates exactly one replacement proposal');
  } finally {
    assert.equal(dirname(resolve(directory)),resolve(tmpdir()));
    await rm(directory,{recursive:true,force:true});
  }
});

test('lyrics reject added words and extra repetitions without needing reference audio', () => {
  const script='女歌手（演唱）：“原词甲，原词乙。”\n△ 女歌手拖长唱出“尾音”，又两次唱到“同一句”。';
  const valid='【视频编号01】\n声音与台词：女歌手演唱：“原词甲，”\n声音与台词：接续：“原词乙。”\n声音与台词：演唱：“尾音”“同一句”“同一句”';
  assert.doesNotThrow(()=>validateTextOutput(fixture(script,valid),'storyboard'));
  for(const bad of [valid.replace('原词乙','新增词原词乙'), valid+'\n声音与台词：“同一句”',valid.replace('“尾音”','')]) {
    assert.throws(()=>validateTextOutput(fixture(script,bad),'storyboard'),/上游不一致/);
  }
});

test('multiline sound fields are checked without treating quoted visual notes as lyrics',()=>{
  const doc=fixture('甲：“原话。”','【视频编号01】\n【构图】\n画面标记“原有标记”\n【声音与台词】\n甲：“原话。”\n【连接节点／继承状态】\n画面保持。');
  assert.doesNotThrow(()=>validateTextOutput(doc,'storyboard'));
  doc.nodes[2].metadata.content=doc.nodes[2].metadata.content.replace('原话','错词');
  assert.throws(()=>validateTextOutput(doc,'storyboard'),/上游不一致/);
});

test('quality failure records its receipt without modifying authored prompts or task results', async () => {
  const doc=fixture('', '【视频编号01】\n尚未完成全稿。'), writes=[];
  Object.assign(doc.nodes[2].metadata,{taskId:'partial',composerContent:'用户的完整V8规则\n逐项要求全部保留'});
  const state={atomicJSON:async(path,value)=>{writes.push(value);}};
  const error=Object.assign(new Error('部分稿'),{flowCode:'text-incomplete'});
  const before = structuredClone(doc);
  const runtime={patch:async()=>{assert.fail('quality review must not change node prompts');}};
  await recordTextReviewFailure(runtime,state,'test',doc,'storyboard','same',error);
  assert.deepEqual(doc, before);
  assert.equal(writes[0].taskId,'partial');
  await recordTextReviewFailure(runtime,state,'test',doc,'storyboard','same',error);
  assert.deepEqual(doc, before);
});

test('complete V8 director, asset, video and CSV sections are accepted without counting dialogue twice', () => {
  const full = '### 第一部分：导演执行表\n【视频编号01】\n原话：“走吧。”\n'
    + '### 第二部分：视觉资产提示词\n标记“车站”\n'
    + '### 第三部分：纯视频生成提示词\n```plaintext\n【视频编号01】\n声音与台词：甲：“走吧。”\n```\n'
    + '### 第四部分：CSV九宫格\n【视频编号01】\n甲：“走吧。”';
  assert.doesNotThrow(() => validateTextOutput(fixture('甲：“走吧。”', full), 'storyboard'));
  assert.throws(() => validateTextOutput(fixture('甲：“原话。”', full), 'storyboard'), /上游不一致/);
});
