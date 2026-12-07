import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAssets, composeAssets, planRules, parseAuthoredPlan, coveredSegments } from '../asset-prompts.mjs';
import { assetExecutor } from '../runtime-assets.mjs';

test('original English and Chinese character fields retain descriptions, aliases and the exact prefix', () => {
  const body = '8岁；灰衣，黑裤。这个人叫“少年”。';
  const items = parseAssets('character', JSON.stringify([
    { name:'少年', aliases:'小齐,齐宇', description:body },
    { 姓名:'老人', 别名:'老齐，爷爷', 提示词:'灰白短发，深灰T恤。' },
  ]));
  assert.deepEqual(items[0], {name:'少年', body, aliases:['小齐','齐宇']});
  assert.deepEqual(items[1].aliases, ['老齐','爷爷']);
  const prefix = '无头正面躯干，从锁骨上方自然截断至鞋底。\r\n严格90度左侧躯干，从从完整头部。';
  assert.equal(planRules({metadata:{composerContent:prefix}}), prefix);
  assert.equal(composeAssets('character', items, prefix)[0].prompt, prefix+'\n\n'+body);
});

test('repeated scene names remain separate, and scene wording is never rewritten to match the prefix', () => {
  const scene = (index, body) => `【切场景 ${index}】\n场景名称：客舱\n图片生成提示词：\n${body}\n负面提示词：\n人物，动物。`;
  const items = parseAssets('scene', scene('01','竖屏构图，暖光。')+'\n\n'+scene('02','竖屏构图，夜景。'));
  assert.equal(items.length, 2);
  assert.deepEqual(items.map(item=>item.name), ['客舱','客舱']);
  const plans = composeAssets('scene',items,'横版16:9；浅景深。\r\n');
  assert.equal(plans[0].prompt,'横版16:9；浅景深。\r\n\n\n'+items[0].body);
  assert(plans[1].prompt.includes('竖屏构图，夜景。'));
  const saved = plans.map((p,i)=>`## 图片节点 ${i+1}：${p.name}\n\n${p.prompt}`).join('\n\n');
  assert.deepEqual(parseAuthoredPlan(saved,items), plans);
});

test('a scene cut records which script segments it covers, in any common numbering', () => {
  const [cut] = parseAssets('scene', '【切场景 01】\n场景名称：洗衣房\n对应原文段落／分镜编号：第０３—０６段\n图片生成提示词：\n洗衣房\n负面提示词：\n人物');
  assert.deepEqual(cut.segments, [3, 4, 5, 6]);
  assert.deepEqual(coveredSegments('对应原文段落 / 分镜编号：第01段、第02段，0—10秒'), [1, 2]);
  assert.deepEqual(coveredSegments('对应原文段落：第7段至第8段'), [7, 8]);
  assert.deepEqual(coveredSegments('场景名称：客舱'), []);
});

test('prop prompts keep all four views and do not require or add a plan prefix', () => {
  const items = parseAssets('prop','【木车】\n道具提示词：\n2×2，正面、侧面、背面、45°立体；木架，橡胶轮胎。\n负面词：\n人手，文字。\n---');
  assert.equal(composeAssets('prop',items,'')[0].prompt,items[0].body);
  assert.equal(composeAssets('prop',items,'人物前缀')[0].prompt,items[0].body);
  assert.deepEqual(parseAssets('prop','暂无道具'),[]);
});

test('real asset planning creates both repeated scene entries with original text and distinct node identities', async () => {
  const stage = 'scenePlan';
  const extraction = '【切场景 01】\n场景名称：客舱\n图片生成提示词：白昼客舱\n负面提示词：人物\n'
    + '【切场景 02】\n场景名称：客舱\n图片生成提示词：夜晚客舱\n负面提示词：人物';
  let doc = {id:'canvas', revision:1,nodes:[
    {id:'control',metadata:{redrawWorkflow:{executionId:'round',steps:['scenes','scenePlan','sceneImages'].map(stage=>({stage,nodeId:stage}))}}},
    {id:'scenes',metadata:{content:extraction}},
    {id:stage,metadata:{composerContent:'原场景前缀'}},
    {id:'sceneImages',type:'image',position:{x:0,y:0},metadata:{model:'chosen'}},
    {id:'finished',type:'image',metadata:{taskId:'original-task',storageKey:'resource:original'}},
  ],connections:[]};
  const original = structuredClone(doc.nodes.at(-1));
  const runtime = {read:async()=>doc,exclusive:async fn=>fn(),commitUnlocked:async(_,next)=>{doc=next;}};
  const {workflowBinding} = await import('../model.mjs');
  const result = await assetExecutor(runtime,stage,doc,workflowBinding(doc));
  assert.equal(result.count,2);
  assert.equal(new Set(result.nodeIds).size,2);
  assert(doc.nodes.find(n=>n.id===result.nodeIds[0]).metadata.prompt.includes('白昼客舱'));
  assert(doc.nodes.find(n=>n.id===result.nodeIds[1]).metadata.prompt.includes('夜晚客舱'));
  assert.deepEqual(doc.nodes.find(n=>n.id==='finished'),original);
});
