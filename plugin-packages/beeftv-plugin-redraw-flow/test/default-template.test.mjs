import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTemplate } from '../template.mjs';
import { executionOrder, inputsOf, workflowBinding } from '../model.mjs';
import { configureStoryRewrite } from '../story-routing.mjs';
import { syncRedrawFlowTemplate } from '../../../scripts/sync-redraw-flow-template.mjs';
import { syncRedrawRecognitionRules } from '../../../scripts/sync-redraw-recognition-rules.mjs';

const asset = name => readFile(new URL('../assets/' + name, import.meta.url), 'utf8');
const prompts = JSON.parse(await asset('extraction-prompts.json'));
const oldStages = ['restoration', 'rewrite', 'script', 'storyboard', 'matching', 'characters', 'characterPlan', 'characterImages',
  'scenes', 'scenePlan', 'sceneImages', 'props', 'propPlan', 'propImages', 'video'];
const id = stage => 'blue-' + stage;

async function syncDefaults(skill, runtime) {
  const analysis=join(skill,'..','ability-shot-analysis');
  await mkdir(join(analysis,'references'),{recursive:true});
  await writeFile(join(analysis,'references/runtime.json'),JSON.stringify({defaultModelKey:'channel::chosen'}));
  const result=await syncRedrawFlowTemplate(skill,runtime);
  await syncRedrawRecognitionRules(analysis,skill);
  return result;
}

// The blueprint as it was before the rework: restoration and V8 feed matching and video.
function oldBlueprint() {
  const nodes = [{ id: 'source', type: 'video', metadata: {} },
    { id: id('recognition'), type: 'text', metadata: { model: 'mimo', redrawWorkflow: { flowRevision: 4,
      steps: oldStages.map(stage => ({ stage, nodeId: id(stage) })) } } },
    ...oldStages.map(stage => ({ id: id(stage), type: stage.endsWith('Images') ? 'image' : stage === 'video' ? 'video' : 'text',
      title: stage, position: { x: 0, y: 0 }, metadata: { model: 'saved-model', prompt: 'old ' + stage, composerContent: 'old ' + stage } }))];
  const pairs = [['source', 'recognition'], ['recognition', 'restoration'], ['restoration', 'rewrite'], ['rewrite', 'script'],
    ['script', 'storyboard'], ['storyboard', 'matching'], ['matching', 'video'],
    ...['character', 'scene', 'prop'].flatMap(kind => [['rewrite', kind + 's'], [kind + 's', kind + 'Plan'], [kind + 'Plan', kind + 'Images'], [kind + 'Images', 'matching']])];
  return { optionalNodes: [{ id: 'blue-action', type: 'text', metadata: {} }], nodes,
    connections: pairs.map(([from, to]) => ({ id: from + '-' + to, fromNodeId: from === 'source' ? 'source' : id(from), toNodeId: id(to) })) };
}

const inputIds = (doc, stage) => inputsOf(doc, workflowBinding(doc).stages[stage]).map(node => node.id).sort();

test('the default template wires recognition, rewrite, segmented script and script-fed asset extraction', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-template-'));
  try {
    const skill = join(directory, 'manju-initial-canvas'), runtime = join(directory, 'manju-hit-redraw');
    await mkdir(join(skill, 'assets'), { recursive: true }); await mkdir(join(runtime, 'scripts'), { recursive: true });
    await writeFile(join(skill, 'assets/blueprint.json'), JSON.stringify(oldBlueprint()));
    const result = await syncDefaults(skill, runtime);
    assert.deepEqual(result.removed.sort(), ['blue-action', id('matching'), id('restoration'), id('storyboard')].sort());
    const blueprint = JSON.parse(await readFile(join(skill, 'assets/blueprint.json'), 'utf8'));
    assert(!blueprint.connections.some(edge => result.removed.includes(edge.fromNodeId) || result.removed.includes(edge.toNodeId)));
    assert.equal(await readFile(join(runtime, 'scripts/story-routing.mjs'), 'utf8'), await readFile(new URL('../story-routing.mjs', import.meta.url), 'utf8'));

    const doc = await loadTemplate({ id: 'canvas', nodes: [], connections: [] }, skill);
    const { stages } = workflowBinding(doc);
    assert.equal(stages.rewrite.metadata.composerContent, (await asset('rewrite-prompt.txt')).trim() + `\n\n【本次完整输入】\n@[node:${stages.recognition.id}]`);
    assert.equal(stages.script.metadata.composerContent, (await asset('segment-script-prompt.txt')).trim() + `\n\n【本次完整输入】\n@[node:${stages.rewrite.id}]`);
    assert.equal(stages.script.title, '分段剧本');
    assert.equal(stages.script.metadata.generationInstruction, undefined);
    for (const stage of ['characters', 'scenes', 'props']) {
      assert.equal(stages[stage].metadata.composerContent, prompts[stage]);
      assert.deepEqual(inputIds(doc, stage), [stages.script.id]);
    }
    for (const stage of ['characterPlan', 'scenePlan', 'propPlan']) assert.equal(stages[stage].metadata.content, prompts[stage]);
    // V7: the scene images are real-life film stills with deep focus, so the prefix has no game-engine wording or shallow focus.
    assert.doesNotMatch(prompts.scenePlan, /UE5|游戏|浅景深/);
    assert.deepEqual(inputIds(doc, 'rewrite'), [stages.recognition.id]);
    assert.deepEqual(inputIds(doc, 'script'), [stages.rewrite.id]);
    // V7 order: the keyframe prompts read the script and the three extractions; the keyframes wait for them, the script
    // and all three image lines. The director reads the keyframe prompts too and feeds the video with the keyframes.
    const ids = list => list.map(stage => stages[stage].id).sort();
    assert.deepEqual(inputIds(doc, 'keyframePrompts'), ids(['script', 'characters', 'scenes', 'props']));
    assert(stages.keyframePrompts.metadata.composerContent.startsWith((await asset('keyframe-prompt.txt')).trim() + '\n\n【本次完整输入】\n'));
    assert.deepEqual(inputIds(doc, 'director'), ids(['script', 'keyframePrompts', 'characters', 'scenes', 'props']));
    assert(stages.director.metadata.composerContent.startsWith((await asset('director-prompt.txt')).trim() + '\n\n【本次完整输入】\n'));
    for (const stage of ['keyframePrompts', 'director']) assert.equal(stages[stage].metadata.model, stages.script.metadata.model);
    assert.deepEqual(inputIds(doc, 'keyframes'), ids(['characterImages', 'sceneImages', 'propImages', 'script', 'keyframePrompts']));
    assert.deepEqual(inputIds(doc, 'video'), ids(['keyframes', 'director']));
    assert.equal(stages.keyframes.metadata.model, stages.characterImages.metadata.model);
    const order = executionOrder(doc);
    assert.deepEqual(order.slice(0, 4), ['extraction', 'recognition', 'rewrite', 'script']);
    assert.deepEqual(order.slice(-3), ['keyframes', 'director', 'video']);
    assert(!order.includes('delivery'));

    const off = configureStoryRewrite(doc, workflowBinding(doc), false);
    assert.deepEqual(inputIds(off, 'script'), [stages.recognition.id]);
    assert(workflowBinding(off).stages.script.metadata.composerContent.endsWith(`@[node:${stages.recognition.id}]`));
    assert(!executionOrder(off).includes('rewrite'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('the old recognition results folder leaves the template, and loading drops it from a canvas only while it is empty', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-frame-'));
  try {
    const skill = join(directory, 'manju-initial-canvas'), withFolder = () => {
      const blueprint = oldBlueprint(), workflow = blueprint.nodes[1].metadata.redrawWorkflow;
      blueprint.nodes.push({ id: 'results', type: 'frame', title: '原片识别结果 · 待识别', position: { x: 0, y: 0 }, metadata: {} });
      blueprint.connections.push({ id: 'recognition-results', fromNodeId: id('recognition'), toNodeId: 'results' });
      workflow.preservedNodeIds = ['source', 'results'];
      return blueprint;
    };
    await mkdir(join(skill, 'assets'), { recursive: true });
    await writeFile(join(skill, 'assets/blueprint.json'), JSON.stringify(withFolder()));
    await syncDefaults(skill);
    const blueprint = JSON.parse(await readFile(join(skill, 'assets/blueprint.json'), 'utf8'));
    assert(!blueprint.nodes.some(node => node.type === 'frame'));
    assert(!blueprint.connections.some(edge => edge.toNodeId === 'results'));
    const fresh = await loadTemplate({ id: 'blank', nodes: [], connections: [] }, skill);
    assert(!fresh.nodes.some(node => node.type === 'frame'));
    assert.deepEqual(workflowBinding(fresh).controller.metadata.redrawWorkflow.preservedNodeIds.length, 1);
    const empty = await loadTemplate(withFolder(), skill);
    assert(!empty.nodes.some(node => node.id === 'results'));
    assert(!empty.connections.some(edge => edge.toNodeId === 'results'));
    assert.deepEqual(workflowBinding(empty).controller.metadata.redrawWorkflow.preservedNodeIds, ['source']);
    const holding = withFolder();
    holding.nodes.push({ id: 'kept-shot', type: 'video', parentId: 'results', position: { x: 0, y: 0 }, metadata: {} });
    assert((await loadTemplate(holding, skill)).nodes.some(node => node.id === 'results'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('loading the new template once rewires an older canvas and keeps its results; reloading changes nothing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-migrate-'));
  try {
    const skill = join(directory, 'manju-initial-canvas');
    await mkdir(join(skill, 'assets'), { recursive: true });
    await writeFile(join(skill, 'assets/blueprint.json'), JSON.stringify(oldBlueprint()));
    await syncDefaults(skill);
    const old = structuredClone(oldBlueprint());
    old.id = 'old-canvas';
    for (const node of old.nodes) node.metadata.content = 'result of ' + node.id;
    const migrated = await loadTemplate(old, skill);
    const binding = workflowBinding(migrated);
    assert.deepEqual(Object.keys(binding.stages).filter(stage => ['restoration', 'storyboard', 'matching'].includes(stage)), []);
    assert.deepEqual(inputIds(migrated, 'rewrite'), [id('recognition')]);
    assert.deepEqual(inputIds(migrated, 'script'), [id('rewrite')]);
    for (const stage of ['characters', 'scenes', 'props']) assert.deepEqual(inputIds(migrated, stage), [id('script')]);
    const detached = new Set(['restoration', 'storyboard', 'matching'].map(id));
    const flow = new Set(Object.values(binding.stages).map(node => node.id));
    for (const nodeId of detached) assert.equal(migrated.nodes.find(item => item.id === nodeId).metadata.content, 'result of ' + nodeId);
    assert(!migrated.connections.some(edge => detached.has(edge.fromNodeId) && flow.has(edge.toNodeId) || flow.has(edge.fromNodeId) && detached.has(edge.toNodeId)));
    assert.equal(binding.controller.metadata.redrawWorkflow.flowRevision, 9);
    assert.deepEqual(inputIds(migrated, 'video'), [binding.stages.keyframes.id, binding.stages.director.id].sort());
    // The keyframe prompts and the director arrive wired to this canvas's own script and extraction nodes.
    assert.deepEqual(inputIds(migrated, 'keyframePrompts'), ['script', 'characters', 'scenes', 'props'].map(id).sort());
    assert.deepEqual(inputIds(migrated, 'director'), [...['script', 'characters', 'scenes', 'props'].map(id), binding.stages.keyframePrompts.id].sort());
    assert(inputIds(migrated, 'keyframes').includes(binding.stages.keyframePrompts.id));
    assert.equal(binding.stages.script.metadata.composerContent, 'old script');
    assert.deepEqual(await loadTemplate(migrated, skill), migrated);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a canvas from before the split takes the keyframe prompts and the new director prompt and wiring once', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-split-'));
  try {
    const skill = join(directory, 'manju-initial-canvas');
    await mkdir(join(skill, 'assets'), { recursive: true });
    await writeFile(join(skill, 'assets/blueprint.json'), JSON.stringify(oldBlueprint()));
    await syncDefaults(skill);
    // Revision 7: no keyframe prompts; the director read the script and extractions and fed the keyframes.
    const canvas = await loadTemplate({ id: 'canvas', nodes: [], connections: [] }, skill), old = workflowBinding(canvas);
    const { director, keyframes, keyframePrompts, video } = old.stages;
    canvas.nodes = canvas.nodes.filter(node => node.id !== keyframePrompts.id);
    canvas.connections = canvas.connections.filter(edge => edge.fromNodeId !== keyframePrompts.id && edge.toNodeId !== keyframePrompts.id
      && !(edge.fromNodeId === director.id && edge.toNodeId === video.id));
    canvas.connections.push({ id: 'old', fromNodeId: director.id, toNodeId: keyframes.id });
    const workflow = old.controller.metadata.redrawWorkflow;
    workflow.flowRevision = 7; workflow.steps = workflow.steps.filter(step => step.stage !== 'keyframePrompts');
    Object.assign(director.metadata, { prompt: '旧导演', composerContent: '旧导演', content: '上一版导演方案' });
    const migrated = await loadTemplate(canvas, skill), { stages } = workflowBinding(migrated);
    assert.equal(stages.director.id, director.id);
    assert(stages.director.metadata.composerContent.startsWith((await asset('director-prompt.txt')).trim()));
    assert(stages.director.metadata.composerContent.includes(`@[node:${stages.keyframePrompts.id}]`));
    assert.equal(stages.director.metadata.content, '上一版导演方案');
    assert(!inputIds(migrated, 'keyframes').includes(director.id));
    assert(inputIds(migrated, 'video').includes(director.id));
    assert.deepEqual(executionOrder(migrated).slice(-3), ['keyframes', 'director', 'video']);
    assert.deepEqual(await loadTemplate(migrated, skill), migrated);
    // Revision 8: the wiring is current; only the director prompt moves to the polish layout, once.
    const eight = structuredClone(migrated), eightBinding = workflowBinding(eight);
    eightBinding.controller.metadata.redrawWorkflow.flowRevision = 8;
    Object.assign(eightBinding.stages.director.metadata, { prompt: '旧导演', composerContent: '旧导演' });
    const upgraded = await loadTemplate(eight, skill), upgradedDirector = workflowBinding(upgraded).stages.director;
    assert(upgradedDirector.metadata.composerContent.startsWith((await asset('director-prompt.txt')).trim()));
    assert.equal(upgradedDirector.metadata.content, '上一版导演方案');
    assert.deepEqual(upgraded.connections.map(edge => edge.id).sort(), eight.connections.map(edge => edge.id).sort(), 'the wiring stays');
    Object.assign(upgradedDirector.metadata, { prompt: '我改过的导演', composerContent: '我改过的导演' });
    assert.equal(workflowBinding(await loadTemplate(upgraded, skill)).stages.director.metadata.composerContent, '我改过的导演', 'a later edit stays');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
