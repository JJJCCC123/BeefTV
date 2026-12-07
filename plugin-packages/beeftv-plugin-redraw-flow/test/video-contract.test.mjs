import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertVideoDraft} from '../video-contract.mjs';
import {hash} from '../shared.mjs';
import {generationExecutor} from '../runtime-generation.mjs';

function fixture() {
  const script='## 第01段 · 开场\n| 秒 | 画面 | 台词 |\n| 3 | 女主推门 | 小满：“我回来了。” |';
  const prompt='模板前缀\n\n<Subject 1> is 小满 in @[node:face]';
  const node={id:'video',type:'video',metadata:{composerContent:prompt,prompt,redrawTemplateApplied:{prompt},
    redrawSegment:{index:1,scriptHash:hash(script)}}};
  const doc={nodes:[{id:'control',metadata:{redrawWorkflow:{executionId:'run',steps:[{stage:'script',nodeId:'script'}]}}},
    {id:'script',metadata:{content:script}},node]};
  return {node,doc};
}

test('a segment video built from the current script passes unchanged',()=>{
  const {doc,node}=fixture();
  assert.doesNotThrow(()=>assertVideoDraft(doc,node));
});

test('the actual native submission entry rejects an edited segment before asking for a generation proposal',async()=>{
  const {doc,node}=fixture();
  node.metadata.redrawOutput={executionId:'run'};
  node.metadata.composerContent=node.metadata.prompt='改成另一段戏';
  let calls=0;
  const runtime={read:async()=>doc,client:{call:async()=>{calls++;throw new Error('unexpected paid boundary');}}};
  const executor=generationExecutor(runtime,{readJSON:async()=>null},'unused');
  await assert.rejects(executor.submitGeneration(node.id,'video'),{flowCode:'video-storyboard-changed'});
  assert.equal(calls,0);
  node.metadata.taskId='accepted-original';
  assert.equal((await executor.submitGeneration(node.id,'video')).taskId,'accepted-original');
  assert.equal(calls,0,'original accepted tasks are collected, not resubmitted');
});

test('a draft from an older script, a missing script or a hand-edited prompt cannot submit',()=>{
  for(const change of [
    ({node})=>delete node.metadata.redrawSegment,
    ({doc})=>doc.nodes[1].metadata.content+='\n用户改了剧本',
    ({doc})=>{doc.nodes[1].metadata.content='';},
    ({node})=>{node.metadata.prompt=node.metadata.composerContent='手改的提示词';},
    ({node})=>{node.metadata.composerContent+='。';},
  ]) {
    const data=fixture();change(data);
    assert.throws(()=>assertVideoDraft(data.doc,data.node),{flowCode:'video-storyboard-changed'});
  }
});
