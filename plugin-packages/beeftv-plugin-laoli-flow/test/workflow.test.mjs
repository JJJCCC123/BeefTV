import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laoliProfile, activeStages } from '../profile.mjs';
import { applyLaoliTemplate } from '../template.mjs';
import { readFeed, readShots, readAssets } from '../contracts.mjs';
import { approvalStamp, stageBasis, confirmationBefore } from '../state.mjs';
import { workflowBinding, executionOrder } from '../../beeftv-plugin-redraw-flow/model.mjs';
import { executeWorkflow } from '../../beeftv-plugin-redraw-flow/runner-core.mjs';
import { assertVideoDraft } from '../../beeftv-plugin-redraw-flow/video-contract.mjs';
import { filmCoverSource } from '../../beeftv-plugin-film-workbench/workspace-cover-model.mjs';
import { fixture, settings, assets, shots, feed } from './fixture.mjs';

const run = (f, stage) => executeWorkflow({ canvasId: f.get().id, action: 'run', operationId: crypto.randomUUID(), stage }, f.runtime);
const prepare = async (f, extra = {}) => { await f.configure('setup', { ...settings, ...extra }); await f.configure('source', { content: '第1集：小明回家。小明：“我回来了。”' }); };
const approve = async (f, stage, extra = {}) => f.configure('approve', { stage, stamp: approvalStamp(f.get(), stage), ...extra });

test('benchmark binds a real source video and recognition node; other modes retain their creative inputs', () => {
  for (const mode of ['original','adaptation','benchmark','hotspot']) {
    const doc = applyLaoliTemplate({ id: mode, nodes: [], connections: [] }, mode);
    const binding = workflowBinding(doc), order = executionOrder(doc);
    assert.equal(binding.controller.metadata.redrawWorkflow.mode, mode);
    assert.equal(order.includes('recognition'), mode === 'benchmark');
    assert.equal(binding.stages.sourceVideo?.type === 'video', mode === 'benchmark');
    if (mode === 'benchmark') {
      assert(doc.connections.some(e => e.fromNodeId === binding.stages.sourceVideo.id && e.toNodeId === binding.stages.recognition.id));
      assert(doc.connections.some(e => e.fromNodeId === binding.stages.recognition.id && e.toNodeId === binding.stages.recon.id));
      assert.equal(binding.stages.assets.position.y, binding.stages.assetImages.position.y);
      assert.equal(binding.stages.decision.position.y, binding.stages.qc.position.y);
      assert(binding.stages.assets.position.y < binding.stages.decision.position.y);
    }
    assert.equal(Boolean(binding.stages.recon), ['benchmark','hotspot'].includes(mode));
    assert.equal(Boolean(binding.stages.topics), mode === 'hotspot');
    assert(order.indexOf('script') < order.indexOf('roundtable'));
    assert(order.indexOf('assetImages') < order.indexOf('matching'));
    assert.equal(order.at(-1), 'delivery');
  }
  assert(!laoliProfile('adaptation',{sourceType:'script'}).stages.some(s => s.key === 'ip'));
});

test('loading twice preserves authored rules, models, uploaded references and intentional disconnections', () => {
  let doc = applyLaoliTemplate({ id:'a', nodes:[], connections:[] }, 'original');
  const script = workflowBinding(doc).stages.script;
  script.metadata.composerContent = '用户自定义剧本规则'; script.metadata.model = 'my::model';
  doc.nodes.push({ id:'face',type:'image',metadata:{storageKey:'resource:face'} });
  doc.connections = doc.connections.filter(e => e.toNodeId !== script.id);
  doc = applyLaoliTemplate(doc,'original');
  assert.equal(workflowBinding(doc).stages.script.metadata.composerContent, '用户自定义剧本规则');
  assert.equal(workflowBinding(doc).stages.script.metadata.model, 'my::model');
  assert(doc.nodes.some(n=>n.id==='face')); assert(!doc.connections.some(e=>e.toNodeId===script.id));
});

test('feed keeps complete dialogue and sound continuation lines, groups multiple shots, rejects omissions/duplicates', () => {
  assert.equal(readFeed(JSON.stringify(feed),JSON.stringify(shots),JSON.stringify(assets)).length,1);
  const edited=structuredClone(feed);edited.units[0].prompt=edited.units[0].prompt.replace('声音：门响。','');
  assert.throws(()=>readFeed(JSON.stringify(edited),JSON.stringify(shots),JSON.stringify(assets)),/逐字/);
  edited.units[0]=structuredClone(feed.units[0]);edited.units[0].shotIds.push('S01');
  assert.throws(()=>readFeed(JSON.stringify(edited),JSON.stringify(shots),JSON.stringify(assets)),/重复/);
  assert.throws(()=>readShots(JSON.stringify({shots:[{...shots.shots[0],dialogue:['不存在的原词']}]})),/逐字台词/);
  assert.throws(()=>readAssets(JSON.stringify({assets:[{...assets.assets[0],dependsOn:['C01']}]})),/依赖/);
});

test('feed accepts cleaned picture language while retaining exact speech, sound, order and duration', () => {
  const engineering = structuredClone(shots);
  engineering.shots[0].text += '\n状态：低头→抬头\n重音：回来\n卡 ID：CARD-01';
  const cleaned = structuredClone(feed);
  assert.equal(readFeed(JSON.stringify(cleaned), JSON.stringify(engineering), JSON.stringify(assets)).length, 1);
  cleaned.units[0].prompt = cleaned.units[0].prompt.replace('我回来了。', '我到了。');
  assert.throws(() => readFeed(JSON.stringify(cleaned), JSON.stringify(engineering), JSON.stringify(assets)), /逐字.*台词/);
  cleaned.units[0] = { ...feed.units[0], seconds: 6 };
  assert.throws(() => readFeed(JSON.stringify(cleaned), JSON.stringify(engineering), JSON.stringify(assets)), /时长/);
  engineering.shots[0].sound = ['门响。'];
  cleaned.units[0] = { ...feed.units[0], prompt: feed.units[0].prompt.replace('门响。', '风声。') };
  assert.throws(() => readFeed(JSON.stringify(cleaned), JSON.stringify(engineering), JSON.stringify(assets)), /声音正文/);
});

test('initial configuration waits without generation; single-step cannot bypass roundtable', async t => {
  const f = await fixture(t);
  assert.equal((await run(f)).status,'waiting'); assert.equal(f.submissions.length,0);
  await prepare(f);
  const result = await run(f);
  assert.equal(result.status,'waiting'); assert.equal(result.waiting.stage,'roundtable');
  const count=f.submissions.length;
  assert.equal((await run(f,'assetImages')).status,'waiting'); assert.equal(f.submissions.length,count);
  const stamp=approvalStamp(f.get(),'roundtable');
  f.edit(doc=>workflowBinding(doc).stages.script.metadata.content+='改了正文');
  await assert.rejects(f.configure('approve',{stage:'roundtable',stamp}),/已变化/);
});

test('resuming an approved step clears the previous waiting message from live progress', async t => {
  const f = await fixture(t);
  await prepare(f);
  assert.equal((await run(f)).waiting.stage, 'roundtable');
  await approve(f, 'roundtable');
  const done = await run(f, 'assets');
  assert.equal(done.status, 'succeeded');
  assert.equal(done.waiting, undefined);
  const saved = workflowBinding(f.get()).controller.metadata.pluginData.redrawRun;
  assert.equal(saved.status, 'succeeded');
  assert.equal(saved.waiting, undefined);
});

test('full original flow reuses generation and export, preserves references, one video for two shots', async t => {
  const f = await fixture(t); await prepare(f);
  f.edit(doc=>doc.nodes.push({id:'voice',type:'audio',title:'小明',metadata:{storageKey:'resource:voice',content:'/api/resources/voice/file'}}));
  await f.configure('attach-references',{kind:'voices',nodeIds:['voice']});
  assert.equal((await run(f)).waiting.stage,'roundtable'); await approve(f,'roundtable');
  assert.equal((await run(f)).waiting.stage,'assets'); await approve(f,'assets');
  assert.equal((await run(f)).waiting.stage,'assetImages'); await approve(f,'assetImages');
  const done=await run(f); assert.equal(done.status,'succeeded');
  const images=f.submissions.filter(s=>s.kind==='image'), videos=f.submissions.filter(s=>s.kind==='video');
  assert.equal(images.length,2); assert.equal(videos.length,1);
  const doc=f.get(), video=doc.nodes.find(n=>n.id===videos[0].nodeId);
  assertVideoDraft(doc,video);
  assert.deepEqual(video.metadata.videoSegmentPlan.internalShotIds,['S01','S02']);
  assert(video.metadata.referenceNodeIds.includes('voice'));
  assert(doc.connections.some(e=>e.fromNodeId==='voice'&&e.toNodeId===video.id));
  assert.equal(workflowBinding(doc).controller.metadata.pluginData.redrawDelivery.savedPath,'test-export.mp4');
  const count=f.submissions.length; await run(f); assert.equal(f.submissions.length,count,'successful rerun must not resubmit');
  const timeline={clips:[{kind:'video',nodeId:video.id,startMs:0,directMedia:{storageKey:video.metadata.storageKey}}],output:{width:720,height:1280}};
  const cover=filmCoverSource(doc,timeline,n=>n?.metadata?.storageKey);
  assert(!cover.problem); assert(cover.scriptText.includes('我回来了'));
  await f.configure('source',{content:'第二份素材'});
  assert(filmCoverSource(f.get(),timeline,n=>n?.metadata?.storageKey).problem);
});

test('benchmark confirmation and hotspot selection are persisted, valid approvals do not invalidate themselves', async t => {
  const f=await fixture(t,'benchmark');await prepare(f);
  assert.equal((await run(f)).waiting.stage,'recon'); const count=f.submissions.length;
  await approve(f,'recon'); assert.equal((await run(f)).waiting.stage,'roundtable');
  assert.equal(f.submissions.filter(s=>s.stage==='recon').length,1);
  assert(f.submissions.length>count);
  const h=await fixture(t,'hotspot');await prepare(h);
  assert.equal((await run(h)).waiting.stage,'topics'); await approve(h,'topics',{choice:'T01',route:'original'});
  assert(!activeStages(h.get()).some(s=>s.key==='recon'));
  assert.equal((await run(h)).waiting.stage,'roundtable');
  assert.equal(h.submissions.filter(s=>s.stage==='topics').length,1,'choice must not regenerate candidates');
});

test('models and prompts follow each live canvas and upstream edits invalidate downstream bases', async t => {
  const a=await fixture(t),b=await fixture(t,'adaptation');await prepare(a);await prepare(b,{sourceType:'script'});
  a.edit(doc=>{const node=workflowBinding(doc).stages.script;node.metadata.model='one::model';node.metadata.composerContent='本画布新规则';});
  await run(a);await run(b);
  assert(!executionOrder(b.get()).includes('ip'));
  const node=workflowBinding(a.get()).stages.storyboard, before=stageBasis(a.get(),node,'storyboard');
  a.edit(doc=>workflowBinding(doc).stages.script.metadata.content+='变化');
  assert.notEqual(stageBasis(a.get(),workflowBinding(a.get()).stages.storyboard,'storyboard'),before);
  assert.notEqual(workflowBinding(b.get()).stages.script.metadata.model,'one::model');
});
