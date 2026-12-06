import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clearPreviousAdaptation} from '../benchmark-adaptation.mjs';
test('a fresh benchmark report sees manual choices and never consumes its previous automatic conclusions',async()=>{
  let doc={nodes:[{id:'setup',metadata:{redrawWorkflow:{controllerStage:'setup',steps:[]},content:'old',pluginData:{redrawMode:{
    autoFields:['style','transition','characterBoard','sceneLayout'],style:'旧风格',transition:'旧画面不可访问',characterBoard:'八格',sceneLayout:'C++',ratio:'16:9',interaction:'full'
  }}}}],connections:[]};
  let writes=0;
  const runtime={read:async()=>doc,exclusive:async work=>work(),commitUnlocked:async(_,next)=>{doc=next;writes++;}};
  await clearPreviousAdaptation(runtime);
  const settings=doc.nodes[0].metadata.pluginData.redrawMode;
  assert.equal(settings.ratio,'16:9');assert.equal(settings.interaction,'full');
  for(const field of settings.autoFields)assert.equal(settings[field],undefined);
  const content=JSON.parse(doc.nodes[0].metadata.content);
  assert.equal(content.transition,undefined);assert.equal(content.ratio,'16:9');
  await clearPreviousAdaptation(runtime);assert.equal(writes,1);
});
