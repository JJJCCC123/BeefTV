import {test} from 'node:test';
import assert from 'node:assert/strict';
import {refreshAssetHandoff} from '../runtime-assets.mjs';
import {generationExecutor} from '../runtime-generation.mjs';
import {serialExecutor} from '../shared.mjs';

function fixture() {
  return {id:'canvas',revision:1,nodes:[
    {id:'controller',type:'text',metadata:{redrawWorkflow:{executionId:'round',steps:[]}}},
    ...['first','second'].map(id=>({id,type:'image',metadata:{taskId:'task-'+id,
      redrawAssetItem:{executionId:'round'},redrawOutput:{executionId:'round'}}})),
  ],connections:[]};
}

test('waiting on the first image refreshes every ready item before its task finishes',async()=>{
  const doc=fixture(),observed=[],tasks=[];let tick=0;
  const runtime={read:async()=>structuredClone(doc),delay:async()=>{},
    client:{call:async(tool,input)=>{
      assert.equal(tool,'task.wait');tasks.push(input.taskId);
      tick++;
      const ready=doc.nodes.find(n=>n.id===(tick===1?'second':'first'));
      ready.metadata.storageKey='resource:'+ready.id;
      return tick===1?{completed:false}:{completed:true,bound:true};
    }},
    refreshAssets:async executionId=>{
      assert.equal(executionId,'round');
      observed.push(doc.nodes.filter(n=>n.metadata.storageKey).map(n=>n.id));
    },
  };
  const generation=generationExecutor(runtime,{},'unused');
  await generation.collectGeneration({nodeId:'first',taskId:'task-first',executionId:'round'});
  assert.deepEqual(observed,[['second'],['first','second']]);
  assert.deepEqual(tasks,['task-first','task-first']);
});

test('a failed first task still hands off other finished assets without resubmission',async()=>{
  const doc=fixture(),calls=[];
  const runtime={read:async()=>structuredClone(doc),client:{call:async tool=>{
    calls.push(tool);return {failed:true};
  }},refreshAssets:async executionId=>calls.push(executionId)};
  await assert.rejects(generationExecutor(runtime,{},'unused').collectGeneration({
    nodeId:'first',taskId:'task-first',executionId:'round',
  }),/原任务未完整交付/);
  assert.deepEqual(calls,['task.wait','round']);
});

test('normal images and videos do not start an asset catalogue update',async()=>{
  for(const type of ['image','video']){
    const doc=fixture();doc.nodes[1].type=type;delete doc.nodes[1].metadata.redrawAssetItem;
    const runtime={read:async()=>doc,client:{call:async()=>({completed:true,bound:true})},
      refreshAssets:async()=>assert.fail('unrelated media must not refresh assets')};
    await generationExecutor(runtime,{},'unused').collectGeneration({
      nodeId:'first',taskId:'task-first',executionId:'round',
    });
  }
});

test('handoff serializes with canvas edits and uses the current revision and Skill rule',async()=>{
  const doc=fixture(),calls=[];const client={},task={canvasId:doc.id,directory:'workspace'};
  const runtime={client,task,exclusive:serialExecutor(),checkStopped:()=>{},read:async()=>structuredClone(doc)};
  const update=runtime.exclusive(async()=>{doc.revision=8;doc.nodes[0].metadata.userRule='用户新规则';});
  const result=refreshAssetHandoff(runtime,async(c,t,b,current)=>{
    assert.equal(c,client);assert.equal(t,task);
    assert.deepEqual(b,{stages:{recognition:{nodeId:'controller'}}});
    calls.push(current.revision,current.nodes[0].metadata.userRule);
    return {catalogue:{assetsReady:false}};
  },'round');
  await update;assert.deepEqual(await result,{catalogue:{assetsReady:false}});
  assert.deepEqual(calls,[8,'用户新规则']);
});

test('changed sources and stopped workflows cannot write an old asset handoff',async()=>{
  const doc=fixture();let calls=0;
  const runtime={exclusive:serialExecutor(),read:async()=>doc,checkStopped:()=>{}};
  const refresh=async()=>calls++;
  await assert.rejects(refreshAssetHandoff(runtime,refresh,'old-round'),/原片已变化/);
  runtime.checkStopped=()=>{throw new Error('已停止');};
  await assert.rejects(refreshAssetHandoff(runtime,refresh,'round'),/已停止/);
  assert.equal(calls,0);
});
