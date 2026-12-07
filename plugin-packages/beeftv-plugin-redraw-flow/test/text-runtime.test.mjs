import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createRuntime } from '../runtime.mjs';
import { extractionInstructions } from '../asset-prompts.mjs';

test('real text runtime submits each parallel extraction once and resumes each original task', { timeout: 3000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-text-runtime-'));
  const stages = ['characters', 'scenes', 'props'];
  const script = '第一集\n片段 1-1\n场：门口·日·内\n甲：“先开门。”\n\n第二集\n片段 2-1\n场：屋里·日·内\n乙：“请坐。”\n\n第三集\n片段 3-1\n场：屋里·夜·内\n甲：“再见。”\n△ 他关灯离开。';
  try {
    const skill = join(root, 'skill'), analysis = join(root, 'analysis');
    await mkdir(join(skill, 'scripts'), { recursive: true });
    await mkdir(join(analysis, 'references'), { recursive: true });
    await writeFile(join(skill, 'scripts', 'canvas-state.mjs'), `
      const files = new Map();
      export const locations = async () => ({bindingFile:'binding'});
      export const readJSON = async file => files.get(file);
      export const atomicJSON = async (file,value) => files.set(file,value);
    `);
    await writeFile(join(skill, 'scripts', 'canvas-step.mjs'),
      'export const execute = (options, client) => client.call("test.step", options);');
    await writeFile(join(analysis, 'references', 'runtime.json'), JSON.stringify({ dataDir: root }));
    let doc = { id: 'canvas', revision: 1, nodes: [
      { id: 'controller', type: 'text', metadata: { redrawWorkflow: { executionId: 'round',
        steps: ['script', ...stages].map(stage => ({ stage, nodeId: stage })) } } },
      { id: 'script', type: 'text', metadata: { content: script, taskId: 'finished-script',
        taskOutcome: { phase: 'ready', regenerate: 'allowed' } } },
      ...stages.map(id => ({ id, type: 'text', metadata: { model: 'chosen-model',
        prompt: '用户完整规则', composerContent: '用户完整规则', content: '' } })),
      { id: 'finished-image', type: 'image', metadata: { storageKey: 'resource:existing-image' } },
    ], connections: stages.map(stage => ({ fromNodeId: 'script', toNodeId: stage })) };
    const original = structuredClone(doc), events = [], receipts = new Map();
    let release;
    const allSubmitted = new Promise(done => { release = done; });
    const client = { call: async (tool, args) => {
      if (tool === 'canvas.get') return { canvas: structuredClone(doc) };
      if (tool === 'canvas.document.commit') {
        assert.equal(args.expectedRevision, doc.revision);
        doc = { ...structuredClone(args.document), revision: doc.revision + 1 };
        return { revision: doc.revision };
      }
      assert.equal(tool, 'test.step');
      if (args.op === 'bind') return {};
      const { stage, op } = args, node = doc.nodes.find(node => node.id === stage);
      if (op === 'prepare') {
        assert.equal(node.metadata.composerContent, '用户完整规则');
        assert.equal(node.metadata.prompt, '用户完整规则');
        assert.equal(doc.nodes.find(node => node.id === 'script').metadata.content, script);
        if (!receipts.has(stage)) {
          // The scene note is on the node before anything is submitted.
          if (stage === 'scenes') assert.match(node.metadata.generationInstruction, /只是视频生成单位，不是场景段落/);
          receipts.set(stage, { status: 'prepared', receiptFile: join(root, stage + '.json') });
          events.push(stage + ':prepare');
        }
        return receipts.get(stage);
      }
      if (op === 'submit') {
        const receipt = receipts.get(stage);
        if (receipt.status === 'prepared') {
          events.push(stage + ':submit');
          Object.assign(receipt, { status: 'submitted', taskIds: ['task-' + stage] });
          node.metadata.taskId = 'task-' + stage;
          doc.revision++;
          if (events.filter(event => event.endsWith(':submit')).length === stages.length) release();
        }
        return receipt;
      }
      assert.equal(op, 'collect');
      const receipt = receipts.get(stage);
      if (events.filter(event => event.endsWith(':submit')).length < stages.length) return receipt;
      node.metadata.content = '完整结果-' + stage;
      node.metadata.taskOutcome = { phase: 'ready', regenerate: 'allowed' };
      receipt.status = 'delivered-unreviewed';
      return receipt;
    } };
    const runtime = await createRuntime({ dataDir: root, request: { canvasId: 'canvas' }, skills: {
      'manju-hit-redraw': skill, 'ability-shot-analysis': analysis,
    } }, client);
    runtime.delay = async () => allSubmitted;
    const results = await Promise.all(stages.map(stage => runtime.execute(stage, { receiptId: 'original-' + stage })));
    assert.equal(results.length, stages.length);
    assert.equal(events.length, stages.length * 2);
    for (const stage of stages) {
      assert.deepEqual(events.filter(event => event.startsWith(stage + ':')), [stage + ':prepare', stage + ':submit']);
    }
    for (const stage of stages) {
      assert.equal(doc.nodes.find(node => node.id === stage).metadata.model, 'chosen-model');
      assert.equal(doc.nodes.find(node => node.id === stage).metadata.taskId, 'task-' + stage);
      assert.equal(doc.nodes.find(node => node.id === stage).metadata.composerContent, '用户完整规则');
      assert.equal(doc.nodes.find(node => node.id === stage).metadata.generationInstruction, stage === 'scenes' ? extractionInstructions.scenes : undefined);
    }
    assert.deepEqual(doc.nodes.find(node => node.id === 'script'), original.nodes[1]);
    assert.deepEqual(doc.nodes.at(-1), original.nodes.at(-1));
    assert.equal(doc.nodes.find(node => node.id === 'props').metadata.content, '完整结果-props');
    assert.deepEqual(results[stages.indexOf('props')].taskIds, ['task-props']);
    await Promise.all(stages.map(stage => runtime.execute(stage, { receiptId: 'original-' + stage })));
    assert.equal(events.length, stages.length * 2, 'resuming accepted receipts must not submit again');
    await runtime.close();
  } finally {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true });
  }
});
