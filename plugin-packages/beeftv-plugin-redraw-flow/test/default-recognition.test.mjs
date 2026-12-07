import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadTemplate } from '../template.mjs';
import { workflowBinding, inputsOf } from '../model.mjs';
import { recognitionDescription, recognitionDefaults, recognitionModelKey, syncRedrawRecognitionRules } from '../../../scripts/sync-redraw-recognition-rules.mjs';

const rules = await readFile(new URL('../assets/recognition-rules.md', import.meta.url), 'utf8');
const directPrompt = (await readFile(new URL('../assets/recognition-prompt.txt', import.meta.url), 'utf8')).trim();

for (const separate of [false, true]) test(`recognition defaults load complete rules and preserve current work (${separate ? 'separate node' : 'controller'})`, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-recognition-'));
  try {
    const analysis = join(directory, 'ability-shot-analysis'), template = join(directory, 'manju-initial-canvas');
    await mkdir(join(analysis, 'references'), { recursive: true });
    await mkdir(join(template, 'assets'), { recursive: true });
    const config = { targetSeconds: 14, contextSeconds: 2, concurrency: 3, dataDir: 'user-workspace',
      providerSettings: 'existing-settings', defaultModelKey: 'saved-model', threshold: 3,
      audioRecognition: { protocol: 'openai-asr', modelKey: 'toonflow-text-speech::asr' } };
    await writeFile(join(analysis, 'references/runtime.json'), JSON.stringify(config));
    const controllerId = separate ? 'script' : 'recognition';
    const blueprint = { nodes: [
      { id: 'source', type: 'video', metadata: {} },
      { id: 'recognition', type: 'text', metadata: { model: 'original-model', content: '待识别', prompt: 'old', composerContent: 'old' } },
      { id: 'restoration', type: 'text', metadata: { prompt: '@[node:recognition]', composerContent: '@[node:recognition]' } },
      ...(separate ? [{ id: 'script', type: 'text', metadata: {} }] : []),
    ], connections: [
      { id: 'input', fromNodeId: 'source', toNodeId: 'recognition' },
      { id: 'restoration-input', fromNodeId: 'recognition', toNodeId: 'restoration' },
      ...(separate ? [{ id: 'control-input', fromNodeId: 'source', toNodeId: controllerId }] : []),
    ] };
    blueprint.nodes.find(n => n.id === controllerId).metadata.redrawWorkflow = {
      ...(separate ? { controllerStage: 'script' } : {}),
      steps: [{ stage: 'restoration', nodeId: 'restoration' }, ...(separate ? [{ stage: 'recognition', nodeId: 'recognition' }] : [])],
    };
    await writeFile(join(template, 'assets/blueprint.json'), JSON.stringify(blueprint));
    assert.equal((await syncRedrawRecognitionRules(analysis, template)).nodeId, 'recognition');
    const installedConfig = JSON.parse(await readFile(join(analysis, 'references/runtime.json'), 'utf8'));
    assert.deepEqual(installedConfig, { ...config, ...recognitionDefaults });
    assert.equal(installedConfig.concurrency, 5);
    assert.equal(await readFile(join(analysis, 'references/recognition-rules.md'), 'utf8'), rules);
    const installed = await import(pathToFileURL(join(analysis, 'scripts/sampled.mjs')).href);
    const plan = installed.planSampled({ index: 1, start: 0, end: 1, clipStart: 0, shots: [{ index: 1, start: 0, end: 1 }] },
      { duration: 1, sampledFrames: [{ id: 'F1', shotIndex: 1, time: 0.5 }] }, installedConfig);
    assert.equal(plan.method, recognitionDefaults.recognitionMethod);
    assert.deepEqual(plan.units.map(unit => unit.kind), ['audio', 'frames']);
    assert.equal(plan.units[0].protocol, 'openai-asr');
    assert.equal(plan.units[0].modelKey, config.audioRecognition.modelKey);

    // A colliding unrelated node must not become the original-video reference.
    const unrelated = { id: 'source', type: 'video', metadata: { storageKey: 'resource:unrelated' } };
    const first = await loadTemplate({ id: 'canvas', nodes: [unrelated], connections: [] }, template);
    const binding = workflowBinding(first), recognition = binding.stages.recognition;
    const source = inputsOf(first, recognition).find(n => n.type === 'video');
    assert.notEqual(source.id, unrelated.id);
    assert.equal(recognition.metadata.prompt, directPrompt);
    assert.equal(recognition.metadata.composerContent, directPrompt);
    assert(directPrompt.includes('"utterances"'));
    assert.equal(recognition.metadata.content, recognitionDescription);
    assert.equal(recognition.metadata.model, recognitionModelKey);

    recognition.metadata = { ...recognition.metadata, prompt: '用户规则', composerContent: '用户规则', content: '已完成全文',
      model: 'chosen-model', taskId: 'accepted-task', storageKey: 'resource:finished',
      shotAnalysisInput: { complete: true, executionId: 'original-execution' } };
    first.connections = first.connections.filter(e => e.fromNodeId !== recognition.id || e.toNodeId !== 'restoration');
    assert.deepEqual(await loadTemplate(first, template), first);

    // Only the old program-generated sampled default is upgraded; its results stay until rerun.
    const legacy = structuredClone(first), legacyNode = workflowBinding(legacy).stages.recognition;
    const oldDefault = '完整执行已安装「拉片」技能的原声音画识别规则，画面使用当前所选模型。\n\n旧规则';
    Object.assign(legacyNode.metadata, { prompt: oldDefault, composerContent: oldDefault, model: 'old-sampled-model' });
    const upgraded = workflowBinding(await loadTemplate(legacy, template)).stages.recognition;
    assert.equal(upgraded.metadata.composerContent, directPrompt);
    assert.equal(upgraded.metadata.prompt, directPrompt);
    assert.equal(upgraded.metadata.model, recognitionModelKey);
    assert.equal(upgraded.metadata.content, '已完成全文');
    assert.equal(upgraded.metadata.taskId, 'accepted-task');

    if (separate) {
      const missing = structuredClone(first);
      missing.nodes = missing.nodes.filter(n => n.id !== recognition.id);
      const restored = await loadTemplate(missing, template), fresh = workflowBinding(restored).stages.recognition;
      assert.equal(fresh.metadata.prompt, directPrompt);
      assert.deepEqual(restored.nodes.find(n => n.id === unrelated.id), unrelated);
      assert.deepEqual(workflowBinding(restored).stages.restoration, binding.stages.restoration);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
