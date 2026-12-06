import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadTemplate } from '../template.mjs';
import { labels, workflowBinding, executionOrder } from '../model.mjs';
import { scheduleWorkflow, stageDependencies } from '../schedule.mjs';
import { syncRedrawExtractionPrompts } from '../../../scripts/sync-redraw-extraction-prompts.mjs';
import { syncRedrawRewriteRules } from '../../../scripts/sync-redraw-rewrite-rules.mjs';

const assetStages = ['characters', 'scenes', 'props'];
const prompts = JSON.parse(await readFile(new URL('../assets/extraction-prompts.json', import.meta.url), 'utf8'));

test('default loading shares the rewritten story with script and assets and preserves edited canvases', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-defaults-'));
  const skill = join(directory, 'manju-initial-canvas');
  try {
    await mkdir(join(skill, 'assets'), { recursive: true });
    const stages = Object.keys(labels).filter(stage => !['action', 'delivery'].includes(stage));
    const id = stage => 'blue-' + stage;
    const blueprint = { optionalNodes: [{id:'blue-action', type:'text', metadata:{}}], nodes: [{ id: 'source', type: 'video', metadata: {} }, ...stages.map(stage => ({
      id: id(stage), type: 'text', title: labels[stage], metadata: { model: 'saved-model', prompt: '', composerContent: '',
        ...(stage === 'recognition' ? { redrawWorkflow: { steps: stages.filter(key => key !== stage).map(key => ({ stage: key, nodeId: id(key) })) } } : {}) },
    }))], connections: [{ id: 'source-edge', fromNodeId: 'source', toNodeId: id('recognition') }] };
    for (const [from, to] of [['recognition', 'restoration'], ['restoration', 'script'], ['script', 'storyboard'],
      ['storyboard', 'matching'], ['matching', 'video']]) {
      blueprint.connections.push({ id: from + '-' + to, fromNodeId: id(from), toNodeId: id(to) });
    }
    for (const stage of assetStages) {
      blueprint.nodes.find(node => node.id === id(stage)).metadata.referenceNodeIds = [id('script')];
      blueprint.connections.push({ id: 'old-' + stage, fromNodeId: id('script'), toNodeId: id(stage) });
    }
    const file = join(skill, 'assets/blueprint.json');
    await writeFile(file, JSON.stringify(blueprint));
    await syncRedrawRewriteRules(skill);
    const synced = await syncRedrawExtractionPrompts(skill);
    assert.equal(synced.nodeIds.length, 9);
    const first = await loadTemplate({ id: 'canvas', nodes: [], connections: [] }, skill);
    const binding = workflowBinding(first);
    for (const stage of [...assetStages, 'script', 'characterPlan', 'scenePlan', 'propPlan', 'storyboard']) {
      assert.equal(binding.stages[stage].metadata.composerContent, prompts[stage]);
      assert.equal(binding.stages[stage].metadata.prompt, prompts[stage]);
    }
    const dependencies = stageDependencies(first, executionOrder(first));
    for (const stage of assetStages) {
      assert(dependencies.get(stage).has('rewrite'));
      assert(!dependencies.get(stage).has('script'));
      assert.deepEqual(binding.stages[stage].metadata.referenceNodeIds, ['blue-rewrite']);
      assert(!first.connections.some(edge => edge.fromNodeId === 'blue-script' && edge.toNodeId === id(stage)));
    }
    let releaseScript, enteredScript;
    const holdScript = new Promise(resolve => { releaseScript = resolve; });
    const scriptEntered = new Promise(resolve => { enteredScript = resolve; });
    const started = [], completed = new Set();
    const running = scheduleWorkflow(async () => first, {}, async stage => {
      started.push(stage);
      if (stage === 'script') { enteredScript(); await holdScript; }
      if (assetStages.includes(stage)) assert(completed.has('rewrite'));
      if (stage === 'storyboard') assert(completed.has('script'));
      completed.add(stage);
    }, () => false);
    try {
      await scriptEntered;
      await new Promise(resolve => setImmediate(resolve));
      assert(assetStages.every(stage => started.includes(stage)));
      assert(!started.includes('storyboard'));
    } finally { releaseScript(); }
    await running;
    assert(started.indexOf('recognition') < started.indexOf('restoration'));
    assert(started.indexOf('restoration') < started.indexOf('script'));
    assert(started.indexOf('restoration') < started.indexOf('rewrite'));
    assert(started.indexOf('rewrite') < started.indexOf('script'));
    const edited = structuredClone(first);
    const character = workflowBinding(edited).stages.characters;
    character.metadata = { ...character.metadata, composerContent: '用户的完整规则', prompt: '用户的完整规则',
      model: 'user-model', taskId: 'original-task', content: '已有资产结果' };
    edited.connections = edited.connections.filter(edge => !(edge.fromNodeId === 'blue-rewrite' && edge.toNodeId === character.id));
    const second = await loadTemplate(edited, skill);
    assert.deepEqual(second, edited);
    const missing = structuredClone(edited);
    missing.nodes = missing.nodes.filter(node => node.id !== 'blue-scenes');
    const restored = await loadTemplate(missing, skill);
    const restoredBinding = workflowBinding(restored);
    assert.equal(restoredBinding.stages.scenes.metadata.composerContent, prompts.scenes);
    assert.deepEqual(restoredBinding.stages.scenes.metadata.referenceNodeIds, ['blue-rewrite']);
    assert.deepEqual(restoredBinding.stages.characters.metadata, character.metadata);
    assert.equal(restored.nodes.length, first.nodes.length);
  } finally {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});
