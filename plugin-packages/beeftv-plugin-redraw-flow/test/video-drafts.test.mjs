import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeVideos, prepareVideoDrafts, videoDraftFailure, completeMatching } from '../runtime-videos.mjs';
import { executeWorkflow } from '../runner-core.mjs';
import { publicFailure } from '../faults.mjs';
import { hash, serialExecutor } from '../shared.mjs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';

test('blocked drafting reports the actual shot, reference count and current model limits', () => {
  const error = videoDraftFailure({ status: 'storyboardConflict', plan: {
    limits: { maxImages: 5, maxSeconds: 12 },
    blocked: [{ shotId: '2:4', referenceCount: 7, duration: 2.5 }, { shotId: '3:1', referenceCount: 3, duration: 16 }],
  } });
  const failure = publicFailure(error);
  assert.equal(failure.code, 'video-shot-over-limit');
  assert.match(failure.message, /最多5张参考图、12秒/);
  assert.match(failure.message, /镜头2:4：7张、2.5秒/);
  assert.match(failure.message, /镜头3:1：3张、16秒/);
  assert.match(failure.message, /尚未提交视频生成/);
  assert.equal(error.retryable, undefined);
});

test('matching can materialize video drafts without submitting generation and repeated preparation reuses them', async () => {
  const directory=await mkdtemp(join(tmpdir(),'redraw-video-drafts-'));
  try {
    const skill=join(directory,'skill');await mkdir(join(skill,'scripts'),{recursive:true});
    await writeFile(join(skill,'scripts/canvas-state.mjs'),"import {readFile,writeFile} from 'node:fs/promises'; export const readJSON=async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return null;}}; export const atomicJSON=async(path,data)=>writeFile(path,JSON.stringify(data));");
    await writeFile(join(skill,'scripts/canvas-videos.mjs'),"export const execute=async(task,client)=>client.call('drafts',{canvasId:task.canvasId});");
    const steps=['matching','storyboard','video'].map(stage=>({stage,nodeId:stage}));
    const doc={id:'canvas',nodes:[{id:'controller',metadata:{redrawWorkflow:{steps,executionId:'run'}}},
      ...steps.map(({nodeId})=>({id:nodeId,metadata:{content:nodeId,model:'chosen-model'}}))],connections:[]};
    let drafts=0;
    let firstFailure=true;
    const runtime={boot:{skills:{'manju-hit-redraw':skill}},task:{canvasId:'canvas',directory},read:async()=>doc,bind:async()=>{}, videoParameters:async()=>({size:'16:9',vquality:'720p'}),
      client:{call:async tool=>{assert.equal(tool,'drafts');drafts++;if(firstFailure){firstFailure=false;throw new Error('invalid storyboard input');}doc.nodes.push({id:'video-1',type:'video',metadata:{redrawOutput:{controllerNodeId:'controller',executionId:'run',stage:'video'}}});return{status:'video-drafts-ready',videoNodeIds:['video-1']};}},
      generate:async()=>assert.fail('preparing drafts must not generate')};
    await assert.rejects(prepareVideoDrafts(runtime),/invalid storyboard input/);
    doc.nodes.find(n=>n.id==='storyboard').metadata.content='corrected storyboard';
    assert.deepEqual(await prepareVideoDrafts(runtime),{nodeIds:['video-1'],executionId:'run'});
    assert.equal(doc.nodes.at(-1).type,'video');assert.equal(doc.nodes.at(-1).metadata.taskId,undefined);
    assert.deepEqual(await prepareVideoDrafts(runtime),{nodeIds:['video-1'],executionId:'run'});
    assert.equal(drafts,2);
    doc.nodes.find(n=>n.id==='storyboard').metadata.content='edited after materialization';
    await assert.rejects(prepareVideoDrafts(runtime),/上游内容发生变化/);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('stopping a video stage collects the accepted segment and does not submit the next one', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-video-stop-'));
  try {
    const skill = join(directory, 'skill');
    await mkdir(join(skill, 'scripts'), { recursive: true });
    await writeFile(join(skill, 'scripts/canvas-state.mjs'), "import {readFile} from 'node:fs/promises'; export const readJSON = async path => JSON.parse(await readFile(path, 'utf8')); export const atomicJSON = async () => {};\n");
    const steps = ['matching', 'storyboard', 'video'].map(stage => ({ stage, nodeId: stage }));
    const doc = { id: 'canvas', nodes: [{ id: 'controller', metadata: { redrawWorkflow: { steps, executionId: 'run' } } },
      ...steps.map(({ nodeId }) => ({ id: nodeId, metadata: { content: nodeId, model: 'chosen-model' } })),
      ...['a', 'b'].map(id => ({ id, metadata: { taskId: 'accepted-' + id, redrawOutput: { executionId: 'run', stage: 'video' } } }))], connections: [] };
    await writeFile(join(directory, 'video-drafts-' + hash('run') + '.json'), JSON.stringify({ nodeIds: ['a', 'b'], matching: 'matching', storyboard: 'storyboard' }));
    let stopped = false, accepted, complete;
    const entered = new Promise(resolve => { accepted = resolve; });
    const gate = new Promise(resolve => { complete = resolve; });
    const collected = [];
    const runtime = { boot: { skills: { 'manju-hit-redraw': skill } }, task: { directory },
      bind: async () => {}, read: async () => doc, exclusive: serialExecutor(), delay: async () => {}, addVoiceReferences: async () => {},
      submitGeneration: async id => { stopped = true; accepted(); return { nodeId: id, taskId: 'accepted-' + id }; },
      collectGeneration: async receipt => { await gate; collected.push(receipt.nodeId); } };
    const running = executeVideos(runtime, () => stopped);
    await entered;
    stopped = true;
    assert.deepEqual(collected, []);
    complete();
    await assert.rejects(running, error => error.flowCode === 'flow-stopped');
    assert.deepEqual(collected, ['a']);
    assert.equal(doc.nodes.find(n => n.id === 'a').metadata.taskId, 'accepted-a');
  } finally {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('a single-shot capacity conflict leaves matching successful and retries only the blocked video step', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-matching-capacity-'));
  try {
    const skill = join(directory, 'skill'); await mkdir(join(skill, 'scripts'), { recursive: true });
    await writeFile(join(skill, 'scripts/canvas-state.mjs'), "import {readFile,writeFile} from 'node:fs/promises'; export const readJSON=async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return null;}}; export const atomicJSON=async(path,data)=>writeFile(path,JSON.stringify(data));");
    await writeFile(join(skill, 'scripts/canvas-videos.mjs'), "export const execute=async(task,client)=>client.call('drafts',task);");
    const steps = ['matching', 'storyboard', 'video'].map(stage => ({ stage, nodeId: stage }));
    const doc = { id: 'canvas', nodes: [{ id: 'controller', metadata: { redrawWorkflow: { steps, executionId: 'run' } } },
      ...steps.map(({ nodeId }) => ({ id: nodeId, metadata: { content: nodeId, model: 'chosen-model' } }))], connections: [] };
    let matches = 0, drafts = 0;
    const runtime = { boot: { skills: { 'manju-hit-redraw': skill } }, task: { canvasId: doc.id, directory },
      videoParameters: async () => ({ size: '16:9', vquality: '720p' }),
      read: async () => doc, bind: async () => {}, basis: async (_, node, stage) => stage, delivered: async () => true, delay: async () => {},
      updateRun: async (_, run) => { doc.nodes[0].metadata.pluginData = { redrawRun: structuredClone(run) }; },
      client: { call: async tool => { assert.equal(tool, 'drafts'); drafts++; return { status: 'storyboardConflict', plan: {
        limits: { maxImages: 9, maxSeconds: 15 }, blocked: [{ shotId: '1:1', referenceCount: 10, duration: 2.5 }],
      } }; } },
    };
    runtime.execute = async stage => {
      if (stage === 'matching') { matches++; return completeMatching(runtime, { validation: 'full-text-delivered', taskIds: ['matching-original'] }); }
      return executeVideos(runtime);
    };
    const request = stage => ({ action: 'run', canvasId: doc.id, operationId: crypto.randomUUID(), stage });
    const matching = await executeWorkflow(request('matching'), runtime);
    assert.equal(matching.steps.matching.status, 'succeeded');
    assert.equal(matching.steps.video.status, 'failed');
    assert.match(matching.steps.video.error, /镜头1:1：10张/);
    await assert.rejects(executeWorkflow(request('video'), runtime), /最多9张/);
    assert.equal(matches, 1, 'successful matching is never regenerated for capacity');
    assert.equal(drafts, 5, 'initial automatic drafting plus four video-step attempts');
    assert.equal(doc.nodes[0].metadata.pluginData.redrawRun.steps.video.attempt, 4);
    assert.deepEqual(doc.nodes.find(node => node.id === 'matching').metadata.content, 'matching');
    assert.equal(doc.nodes.length, 4, 'no rewritten or partial videos are created');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
