import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncRedrawRewriteRules, rewriteDescription } from '../../../scripts/sync-redraw-rewrite-rules.mjs';
import { loadTemplate } from '../template.mjs';
import { workflowBinding, inputsOf, labels } from '../model.mjs';
import { configureStoryRewrite, storyConsumers } from '../story-routing.mjs';

function blueprint() {
  const stages = Object.keys(labels).filter(stage => !['action', 'delivery'].includes(stage));
  const nodes = stages.map(stage => ({ id: 'test-' + stage, type: 'text', position: { x: 0, y: 0 }, metadata: {
    model: 'saved-' + stage, prompt: 'original-' + stage, composerContent: 'draft-' + stage, content: 'description-' + stage,
  } }));
  nodes[0].metadata.redrawWorkflow = { version: 1, flowRevision: 4,
    steps: stages.slice(1).map(stage => ({ stage, nodeId: 'test-' + stage })), preservedNodeIds: ['source'] };
  nodes.push({ id: 'source', type: 'video', metadata: {} });
  const pairs = [['source', 'recognition'], ['recognition', 'restoration'], ['restoration', 'rewrite'],
    ...storyConsumers.map(stage => ['rewrite', stage]), ['script', 'storyboard'], ['storyboard', 'matching'], ['matching', 'video']];
  return configureStoryRewrite({ id: 'canvas', nodes,
    connections: pairs.map(([from, to], index) => ({ id: 'edge-' + index,
      fromNodeId: from === 'source' ? from : 'test-' + from, toNodeId: 'test-' + to })) },
  workflowBinding({ nodes }), true);
}

test('rewrite defaults synchronize and load without changing other stage rules or existing work', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-rewrite-'));
  try {
    const template = join(directory, 'manju-initial-canvas'), runtime = join(directory, 'manju-hit-redraw');
    await mkdir(join(template, 'assets'), { recursive: true });
    await mkdir(join(runtime, 'references'), { recursive: true });
    const original = blueprint(), file = join(template, 'assets/blueprint.json');
    await writeFile(file, JSON.stringify(original));
    await syncRedrawRewriteRules(template, runtime);
    const rules = await readFile(new URL('../assets/rewrite-prompt.txt', import.meta.url), 'utf8');
    assert.equal(await readFile(join(runtime, 'references/rewrite-prompt.txt'), 'utf8'), rules);
    const synchronized = JSON.parse(await readFile(file, 'utf8'));
    const restored = structuredClone(synchronized);
    restored.nodes.find(node => node.id === 'test-rewrite').metadata = original.nodes.find(node => node.id === 'test-rewrite').metadata;
    assert.deepEqual(restored, original, 'only the rewrite node defaults changed');

    // Colliding IDs must be remapped in both the actual edge and prompt reference.
    const unrelated = { id: 'test-restoration', type: 'text', metadata: { content: 'unrelated' } };
    const blank = await loadTemplate({ id: 'blank', nodes: [unrelated], connections: [] }, template);
    const binding = workflowBinding(blank);
    const expected = rules.trim() + '\n\n【本次完整还原稿】\n@[node:' + binding.stages.restoration.id + ']';
    assert.notEqual(binding.stages.restoration.id, unrelated.id);
    assert.equal(binding.stages.rewrite.metadata.prompt, expected);
    assert.equal(binding.stages.rewrite.metadata.composerContent, expected);
    assert.equal(binding.stages.rewrite.metadata.content, rewriteDescription);
    assert(inputsOf(blank, binding.stages.rewrite).some(node => node.id === binding.stages.restoration.id));

    const existing = configureStoryRewrite(blank, binding, false);
    const rewrite = workflowBinding(existing).stages.rewrite;
    Object.assign(rewrite.metadata, { prompt: 'submitted-rules', composerContent: 'user-draft', model: 'user-model',
      content: 'completed-story', taskId: 'existing-task', taskOutcome: { phase: 'ready' }, storageKey: 'resource:story' });
    existing.connections = existing.connections.filter(edge => edge.toNodeId !== workflowBinding(existing).stages.props.id);
    workflowBinding(existing).stages.props.metadata.referenceNodeIds = [];
    assert.deepEqual(await loadTemplate(existing, template), existing, 'repeat load preserves user edits, tasks and off state');

    const missing = structuredClone(existing);
    missing.nodes = missing.nodes.filter(node => node.id !== rewrite.id);
    missing.connections = missing.connections.filter(edge => edge.fromNodeId !== rewrite.id && edge.toNodeId !== rewrite.id);
    const repaired = await loadTemplate(missing, template), repairedBinding = workflowBinding(repaired);
    assert.equal(repairedBinding.stages.rewrite.metadata.composerContent, expected);
    assert.equal(repairedBinding.settings.rewriteEnabled, false);
    for (const node of missing.nodes) assert.deepEqual(repaired.nodes.find(item => item.id === node.id), node);
    for (const stage of storyConsumers) {
      assert(!inputsOf(repaired, repairedBinding.stages[stage]).some(node => node.id === repairedBinding.stages.rewrite.id));
    }
    assert.deepEqual(await loadTemplate(repaired, template), repaired);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
