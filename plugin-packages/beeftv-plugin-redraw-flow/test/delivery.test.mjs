import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliverCanvas, deliveryVideos } from '../delivery.mjs';
import { replaceEditingMusic } from '../../beeftv-plugin-film-workbench/workspace-model.mjs';

function fixture() {
  const receipt={executionId:'round',status:'waiting',nodeIds:['v1','v2'],sourceName:'第一条.mp4'};
  const canvas={id:'canvas',nodes:[{id:'controller',type:'text',metadata:{redrawWorkflow:{executionId:'round',steps:[]},pluginData:{redrawDelivery:receipt}}},
    ...[1,2].map(i=>({id:'v'+i,type:'video',title:'片段'+i,metadata:{storageKey:'resource:v'+i,durationMs:2000,redrawOutput:{controllerNodeId:'controller',executionId:'round',stage:'video'},videoSegmentPlan:{sourceVideoNumber:i,subsegmentIndex:1}}}))],connections:[],
    timeline:replaceEditingMusic({tracks:[],clips:[],output:{burnSubtitles:true}}, {storageKey:'resource:bgm',name:'画布音乐',durationMs:1000,volume:.2})};
  const calls=[];
  const host={read:async()=>canvas,loadDirectory:async()=>({directory:'output-directory'}),resourceKey:n=>n.metadata.storageKey,
    resource:async()=>({status:'ready',width:720,height:1280,durationMs:2000}),
    transcribe:async(_,clip)=>({segments:[{startMs:0,endMs:1000,text:clip.nodeId+'对白'}]}),
    saveTimeline:async(_,timeline)=>calls.push(['timeline',timeline]),loadPreferences:async()=>({automaticCover:false}),saveIntent:async()=>{},
    render:async(_,timeline)=>{calls.push(['render',timeline]);return{id:'render1'};},renderOutput:async()=>({storageKey:'resource:final'}),
    defaultPublicationModel:()=> 'text-default',
    assertCurrent:async()=>canvas,saveToDirectory:async(...args)=>{calls.push(['save',args]);return{savedPath:'output-directory/第一条.mp4',directory:'output-directory'};},
    update:async(_,__,patch)=>{Object.assign(receipt,patch);calls.push(['update',patch]);}};
  return{canvas,receipt,host,calls};
}

test('delivery uses only this execution, preserves canvas BGM/subtitles and finishes after actual file save',async()=>{
  const {canvas,receipt,host,calls}=fixture();
  canvas.nodes.push({id:'original',type:'video',metadata:{storageKey:'resource:original'}});
  await deliverCanvas(canvas.id,host);
  assert.equal(receipt.status,'succeeded');assert.equal(receipt.savedPath,'output-directory/第一条.mp4');
  const timeline=calls.find(c=>c[0]==='render')[1];
  assert.deepEqual(timeline.clips.filter(c=>c.kind==='video').map(c=>c.nodeId),['v1','v2']);
  assert.equal(timeline.clips.filter(c=>c.trackId==='film-bgm').length,4);
  assert.deepEqual(timeline.clips.filter(c=>c.kind==='subtitle').map(c=>c.text),['v1对白','v2对白']);
  assert.equal(calls.find(c=>c[0]==='save')[1][3],'output-directory');
  assert.equal(calls.at(-1)[1].status,'succeeded');
});

test('missing segments, failed save and source switch never report completed export',async()=>{
  for(const scenario of ['missing','save','source']){
    const {canvas,receipt,host,calls}=fixture();
    if(scenario==='missing')canvas.nodes=canvas.nodes.filter(n=>n.id!=='v2');
    if(scenario==='save')host.saveToDirectory=async()=>({});
    if(scenario==='source')host.assertCurrent=async()=>{throw new Error('原片已变化');};
    await deliverCanvas(canvas.id,host);
    assert.equal(receipt.status,'failed');assert(!receipt.savedPath);
    if(scenario==='missing')assert(!calls.some(c=>c[0]==='render'));
    if(scenario==='source')assert(!calls.some(c=>c[0]==='save'));
  }
});

test('a failed review blocks delivery only for the reviewed task and preserves its real backend outcome', async () => {
  const { canvas, receipt, host, calls } = fixture();
  const node = canvas.nodes.find(n => n.id === 'v1');
  node.metadata.taskId = 'original-task';
  node.metadata.taskOutcome = { phase: 'ready', regenerate: 'allowed' };
  node.metadata.redrawVideoReview = { taskId: 'original-task', status: 'failed', issues: ['出现未匹配人物'] };
  await deliverCanvas(canvas.id, host);
  assert.equal(receipt.status, 'failed');
  assert.match(receipt.error, /出现未匹配人物/);
  assert(!calls.some(c => c[0] === 'render'));
  assert.equal(node.metadata.taskOutcome.phase, 'ready');
  node.metadata.taskId = 'repaired-task';
  assert.equal(deliveryVideos(canvas, receipt).length, 2);
});

function publicationFixture() {
  const value = fixture(), { canvas, host, calls } = value;
  Object.assign(canvas.nodes[0].metadata, { referenceNodeIds: ['original'], shotAnalysisState: { executionId: 'round', sourceResourceId: 'original' } });
  canvas.nodes[0].metadata.redrawWorkflow.steps.push({ stage: 'script', nodeId: 'script' });
  canvas.nodes.push({ id: 'original', type: 'video', metadata: { storageKey: 'resource:original' } },
    { id: 'script', type: 'text', metadata: { content: '整理剧本：旧友在车站重逢。' } },
    { id: 'unrelated', type: 'text', metadata: { content: '禁止带入的其他故事' } });
  for (const node of canvas.nodes.filter(n => n.metadata?.videoSegmentPlan)) node.metadata.videoSegmentPlan.videoMotionPrompt = '分镜草稿';
  const settings = { automaticCover: true, coverModel: 'image-a', topicScope: '情感重逢', manualTopics: '#本地生活 #重逢' };
  const tasks = new Map();
  Object.assign(host, {
    loadPreferences: async () => ({ ...settings }), savePreferences: async (_, next) => Object.assign(settings, next),
    findTask: async operation => tasks.get(operation),
    generatePublication: async request => { calls.push(['publication', request]); const task = { id: 'text1' }; tasks.set(request.operationId, task); return task; },
    publicationText: async () => JSON.stringify({ title: '车站的重逢', coverDescription: '雨中车站，旧友相望。', topics: ['重逢', '情感'] }),
    savePublicationText: async (...args) => calls.push(['text', args]),
    cover: async request => { calls.push(['cover', request]); return { storageKey: 'resource:cover', mimeType: 'image/png' }; },
    saveToDirectory: async (...args) => { calls.push(['save', args]); return { directory: 'output-directory',
      savedPath: 'output-directory/' + (args[2].endsWith('.mp4') ? '车站的重逢 (1).mp4' : args[2]) }; },
  });
  return { ...value, settings };
}

test('automatic delivery uses one script publication task and saves video, cover and topics under the actual collision name', async () => {
  const { canvas, host, calls, receipt } = publicationFixture();
  await deliverCanvas(canvas.id, host);
  assert.equal(receipt.status, 'succeeded');
  const request = calls.find(call => call[0] === 'publication')[1];
  assert(request.prompt.includes('整理剧本：旧友在车站重逢。'));
  assert(!request.prompt.includes('分镜草稿') && !request.prompt.includes('禁止带入的其他故事'));
  assert.equal(calls.find(call => call[0] === 'save')[1][2], '车站的重逢.mp4');
  const text = calls.find(call => call[0] === 'text')[1];
  assert.equal(text[1], '车站的重逢 (1).发布信息.txt');
  assert(text[2].includes('#重逢 #情感 #本地生活'));
  assert.equal(text[3], 'output-directory');
  assert.equal(calls.findLast(call => call[0] === 'save')[1][2], '车站的重逢 (1).封面.png');
  assert(calls.find(call => call[0] === 'cover')[1].prompt.includes('雨中车站，旧友相望。'));
  receipt.status = 'waiting';
  await deliverCanvas(canvas.id, host);
  assert.equal(calls.filter(call => call[0] === 'publication').length, 1);
});

test('publication failures or script changes stop stale delivery before render and cover submission', async () => {
  for (const scenario of ['invalid', 'changed']) {
    const { canvas, host, calls, receipt } = publicationFixture();
    host.publicationText = async () => {
      if (scenario === 'changed') canvas.nodes.find(node => node.id === 'script').metadata.content = '新故事';
      return scenario === 'invalid' ? '{}' : JSON.stringify({ title: '旧标题', coverDescription: '旧描述', topics: [] });
    };
    await deliverCanvas(canvas.id, host);
    assert.equal(receipt.status, 'failed');
    assert(!calls.some(call => ['render', 'cover', 'save'].includes(call[0])));
  }
});

test('manual topics and filename edited during AI generation remain in the final delivery', async () => {
  const { canvas, host, calls, settings, receipt } = publicationFixture();
  const original = host.publicationText;
  host.publicationText = async () => { settings.manualTopics = '#新加话题'; settings.fileName = '手动定名'; return original(); };
  await deliverCanvas(canvas.id, host);
  assert.equal(receipt.status, 'succeeded');
  assert.equal(settings.fileName, '手动定名');
  assert.equal(calls.find(call => call[0] === 'save')[1][2], '手动定名.mp4');
  assert(calls.find(call => call[0] === 'text')[1][2].includes('#新加话题'));
});
