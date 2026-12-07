import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '../runtime.mjs';
import { retryOperation } from '../retry.mjs';
import { invalidRecordFile } from '../runtime-story.mjs';

const recognition = '## 人物\n- 女孩：十岁，双马尾\n\n## 原声文案\n1. 女孩（内心OS）：他是谁？\n   [原片 0.5—1.5 秒]\n2. 女孩（现场对白）：叔叔，你找谁？\n   [原片 2.5—4 秒]\n\n'
  + '## 原片镜头\n1. 0—2 秒｜傍晚，客厅｜入画 女孩：【中景】女孩推门。\n2. 2—4.5 秒｜傍晚，客厅｜入画 女孩：【近景】女孩停住。\n\n## 故事事实\n1. 女孩推门。\n';
const polished = lines => '## 原声文案\n' + lines.map((line, i) => `${i + 1}. 女孩（现场对白）：${line}`).join('\n') + '\n';
// The first draft is far too long for the film; the repaired draft fits.
const drafts = [polished(['这个站在我家门口的陌生男人他到底是谁啊', '叔叔你站在我家门口到底是要找哪一位']), polished(['他是谁呀？', '叔叔，你找哪位？'])];

test('a rewrite that fails its check is repaired with feedback, and the script is then built by the program without a model', { timeout: 5000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-story-runtime-'));
  try {
    const skill = join(root, 'skill'), analysis = join(root, 'analysis');
    await mkdir(join(skill, 'scripts'), { recursive: true }); await mkdir(join(analysis, 'references'), { recursive: true });
    await writeFile(join(skill, 'scripts', 'canvas-state.mjs'), `
      const files = new Map();
      export const locations = async () => ({bindingFile:'binding'});
      export const readJSON = async file => files.get(file);
      export const atomicJSON = async (file,value) => files.set(file,value);`);
    await writeFile(join(skill, 'scripts', 'canvas-step.mjs'), 'export const execute = (options, client) => client.call("test.step", options);');
    await writeFile(join(analysis, 'references', 'runtime.json'), JSON.stringify({ dataDir: root }));
    let doc = { id: 'canvas', revision: 1, nodes: [
      { id: 'source', type: 'video', metadata: { storageKey: 'resource:s' } },
      { id: 'recognition', type: 'text', metadata: { content: recognition, shotAnalysisInput: { durationSeconds: 4.5 },
        redrawWorkflow: { executionId: 'round', steps: [{ stage: 'rewrite', nodeId: 'rewrite' }, { stage: 'script', nodeId: 'script' }] } } },
      { id: 'rewrite', type: 'text', metadata: { model: 'chosen', prompt: '改写规则', composerContent: '改写规则', taskId: 'task-0' } },
      { id: 'script', type: 'text', metadata: {} },
    ], connections: [{ fromNodeId: 'source', toNodeId: 'recognition' }, { fromNodeId: 'recognition', toNodeId: 'rewrite' }, { fromNodeId: 'rewrite', toNodeId: 'script' }] };
    const instructions = [];
    let receipt, submissions = 0;
    const client = { call: async (tool, args) => {
      if (tool === 'canvas.get') return { canvas: structuredClone(doc) };
      if (tool === 'canvas.document.commit') {
        assert.equal(args.expectedRevision, doc.revision);
        doc = { ...structuredClone(args.document), revision: doc.revision + 1 };
        return { revision: doc.revision };
      }
      assert.equal(tool, 'test.step');
      if (args.op === 'bind') return {};
      const node = doc.nodes.find(item => item.id === 'rewrite');
      if (args.op === 'prepare') {
        // A rejected receipt is archived by renaming its file; only then is a new proposal prepared.
        if (!receipt || !existsSync(receipt.receiptFile)) {
          instructions.push(node.metadata.generationInstruction);
          receipt = { status: 'prepared', receiptFile: join(root, 'receipt-' + instructions.length + '.json') };
          await writeFile(receipt.receiptFile, '{}');
        }
        return receipt;
      }
      if (args.op === 'submit') {
        if (receipt.status === 'prepared') {
          submissions++;
          Object.assign(receipt, { status: 'submitted', taskIds: ['task-' + submissions] });
          node.metadata.taskId = 'task-' + submissions; doc.revision++;
        }
        return receipt;
      }
      Object.assign(node.metadata, { content: drafts[submissions - 1], taskOutcome: { phase: 'ready', regenerate: 'allowed' } });
      doc.revision++;
      receipt.status = 'delivered-unreviewed';
      return receipt;
    } };
    const runtime = await createRuntime({ dataDir: root, request: { canvasId: 'canvas' }, skills: { 'manju-hit-redraw': skill, 'ability-shot-analysis': analysis } }, client);
    // A draft rejected under the rules before this change is on record for the current task: it is not repaired.
    const state = await import(pathToFileURL(join(skill, 'scripts', 'canvas-state.mjs')).href);
    await state.atomicJSON(invalidRecordFile(runtime.task.directory, 'rewrite', 'rewrite-round'), { taskId: 'task-0', basis: 'rules-before', problems: ['旧规则下的问题'], content: '旧规则下的稿子' });
    await retryOperation(attempt => runtime.execute('rewrite', { receiptId: 'rewrite-round', basis: 'rules-now', attempt }), { delay: async () => {} });
    assert.equal(submissions, 2);
    assert.match(instructions[0], /^本次改写方式：.*原片时长 4.5 秒，原声 2 句/);
    assert.doesNotMatch(instructions[0], /上一稿/);
    assert.match(instructions[1], /上一稿没有通过程序检查，问题如下：\n- 台词 2 句/);
    assert.match(instructions[1], /【上一稿】\n## 原声文案\n1\. 女孩（现场对白）：这个站在我家门口/);
    const rewrite = doc.nodes.find(item => item.id === 'rewrite');
    assert.equal(rewrite.metadata.content, drafts[1]);
    assert.deepEqual(rewrite.metadata.storyCheck, { sourceSeconds: 4.5, lines: 2 });
    assert.equal(rewrite.metadata.composerContent, '改写规则');
    // The script costs no request: the source's two shots carry the two polished lines, each at its own seconds.
    assert.equal(await runtime.delivered(doc, 'script'), false);
    await runtime.execute('script', {});
    assert.equal(submissions, 2);
    const script = doc.nodes.find(item => item.id === 'script');
    assert.match(script.metadata.content, /^## 第01段｜客厅｜4\.5秒\n\*\*时间地点：\*\* 傍晚，客厅\n\*\*出场：\*\* 女孩\n\*\*关键帧：\*\* 【中景】女孩推门。$/m);
    assert.match(script.metadata.content, /\| 0—2 \| 【中景】女孩推门。 \| \*\*女孩（现场对白）：\*\* 他是谁呀？ \| — \|\n\| 2—4\.5 \| 【近景】女孩停住。 \| \*\*女孩（现场对白）：\*\* 叔叔，你找哪位？ \| — \|/);
    assert.equal(await runtime.delivered(doc, 'script'), true);
    // The segment length setting decides the grouping, so changing it re-runs the step.
    const basis = await runtime.basis(doc, script, 'script');
    assert.equal(await runtime.basis(structuredClone(doc), script, 'script'), basis);
    const longer = structuredClone(doc);
    longer.nodes.find(item => item.id === 'recognition').metadata.pluginData = { redrawMode: { segmentLength: { preset: 'perCall' } } };
    assert.notEqual(await runtime.basis(longer, script, 'script'), basis);
    await runtime.close();
  } finally { assert.equal(dirname(resolve(root)), resolve(tmpdir())); await rm(root, { recursive: true, force: true }); }
});
