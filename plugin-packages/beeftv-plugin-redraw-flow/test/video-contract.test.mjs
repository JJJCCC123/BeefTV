import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertVideoDraft} from '../video-contract.mjs';
import {hash} from '../shared.mjs';
import {generationExecutor} from '../runtime-generation.mjs';

function fixture() {
  const shots=[{id:'1:1',text:'【镜头1】\n构图：歌手和三位乐手同框。\n声音与台词：演唱：“原歌词。”'},
    {id:'1:2',text:'【镜头2】\n画面进程：歌手抬手，乐队继续伴奏。'}];
  const source='【视频编号01】\n'+shots.map(s=>s.text).join('\n\n');
  const prompt='参考资产：@[node:face]\n\n'+source;
  const node={id:'video',metadata:{composerContent:prompt,prompt,autoBatchDraft:{prompt},
    videoSegmentPlan:{sourceV8NodeId:'v8',storyboardSourceHash:hash(source),sourceShots:shots,
      internalShotIds:shots.map(s=>s.id),videoMotionPrompt:source}}};
  return {node,doc:{nodes:[{id:'v8',metadata:{content:source}},node]}};
}

test('full storyboard shots and the live canvas rules can pass through without changing the words',()=>{
  const {doc,node}=fixture();
  assert.doesNotThrow(()=>assertVideoDraft(doc,node));
  const prompt='本画布当前模型的附加规则\n\n'+node.metadata.prompt;
  Object.assign(node.metadata,{prompt,composerContent:prompt,redrawTemplateApplied:{prompt}});
  assert.doesNotThrow(()=>assertVideoDraft(doc,node));
});

test('the actual native submission entry rejects a rewritten draft before asking for a generation proposal',async()=>{
  const {doc,node}=fixture();
  doc.nodes.push({id:'control',metadata:{redrawWorkflow:{executionId:'run',steps:[]}}});
  node.type='video';node.metadata.redrawOutput={executionId:'run'};
  node.metadata.composerContent=node.metadata.prompt='改成另一首歌';
  let calls=0;
  const runtime={read:async()=>doc,client:{call:async()=>{calls++;throw new Error('unexpected paid boundary');}}};
  const executor=generationExecutor(runtime,{readJSON:async()=>null},'unused');
  await assert.rejects(executor.submitGeneration(node.id,'video'),{flowCode:'video-storyboard-changed'});
  assert.equal(calls,0);
  node.metadata.taskId='accepted-original';
  assert.equal((await executor.submitGeneration(node.id,'video')).taskId,'accepted-original');
  assert.equal(calls,0,'original accepted tasks are collected, not resubmitted');
});

test('an old draft, changed upstream, rewritten shot or individually edited lyrics cannot submit',()=>{
  for(const change of [
    ({node})=>delete node.metadata.videoSegmentPlan.storyboardSourceHash,
    ({doc})=>doc.nodes[0].metadata.content+='\n用户改了分镜',
    ({node})=>node.metadata.videoSegmentPlan.videoMotionPrompt=node.metadata.videoSegmentPlan.videoMotionPrompt.replace('歌手和三位乐手同框','歌手单人近景，乐手在画外'),
    ({node})=>{node.metadata.prompt=node.metadata.composerContent=node.metadata.prompt.replace('原歌词','另一首歌');},
  ]) {
    const data=fixture();change(data);
    assert.throws(()=>assertVideoDraft(data.doc,data.node),{flowCode:'video-storyboard-changed'});
  }
});
