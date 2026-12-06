import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publishRecognition} from '../runtime-recognition.mjs';
import {workflowBinding} from '../model.mjs';
function fixture(){
  const nodes=[{id:'source',type:'video',metadata:{storageKey:'resource:source'}},
    {id:'recognition',type:'text',metadata:{redrawWorkflow:{executionId:'flow',steps:[]}}},
    {id:'folder',type:'frame',metadata:{}}];
  for(const round of ['previous','current'])for(const type of ['text','video'])nodes.push({id:round+'-'+type,type,parentId:'folder',metadata:{shotAnalysisExecutionId:round,shot:{index:1},content:round}});
  return {id:'canvas',nodes,connections:[{fromNodeId:'source',toNodeId:'recognition'},{fromNodeId:'recognition',toNodeId:'folder'}]};
}
test('re-recognition publishes only its current outputs while preserving older results',async()=>{
  const doc=fixture();let changed;
  await publishRecognition({read:async()=>doc,patch:async(_,nodes)=>{changed=nodes;}},doc,workflowBinding(doc),
    {executionId:'current',shotCount:1,output:{folderId:'folder'}},'## 完整原声逐句清单\n本次原文');
  assert.deepEqual(changed.filter(n=>n.metadata.redrawOutput).map(n=>n.id).sort(),['current-text','current-video']);
  assert.deepEqual(changed.find(n=>n.id==='recognition').metadata.shotAnalysisInput.sourceNodeIds,['current-text']);
  assert.equal(doc.nodes.find(n=>n.id==='previous-text').metadata.content,'previous');
});
test('older outputs never make an incomplete current publication look complete',async()=>{
  const doc=fixture();doc.nodes=doc.nodes.filter(n=>n.id!=='current-video');let committed=false;
  await assert.rejects(publishRecognition({read:async()=>doc,patch:async()=>{committed=true;}},doc,workflowBinding(doc),
    {executionId:'current',shotCount:1,output:{folderId:'folder'}},'## 完整原声逐句清单'),/视频数量/);
  assert.equal(committed,false);
});
