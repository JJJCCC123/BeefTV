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

const recognition = '## 原声文案\n1. 女孩（内心OS）：他是谁？\n2. 女孩（现场对白）：叔叔，你找谁？\n\n## 故事事实\n1. 女孩推门。\n';
const table = rows => '## 第01段｜开门｜20秒\n**时间地点：** 傍晚，客厅\n**出场：** 女孩\n**关键帧：** 女孩推门。\n\n'
  + '| 秒 | 画面 | 台词 | 表情 · 语气 · 内心 |\n|---|---|---|---|\n' + rows.join('\n') + '\n';
// The first draft drops a line; the repaired draft is complete but keeps the model's padded seconds.
const drafts = [
  table(['| 0—10 | 女孩推门 | **女孩（内心OS）：** 他是谁？ | 眉头一紧 |']),
  table(['| 0—10 | 女孩推门 | **女孩（内心OS）：** 他是谁？ | 眉头一紧 |', '| 10—20 | 女孩停住 | **女孩：** 叔叔，你找谁？ | 声音发细 |']),
];

test('the segmented script gets its instruction before submission, a failed check is repaired with feedback, and seconds are retimed', { timeout: 5000 }, async () => {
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
        pluginData: { redrawMode: { rewriteEnabled: false } }, redrawWorkflow: { executionId: 'round', steps: [{ stage: 'script', nodeId: 'script' }] } } },
      { id: 'script', type: 'text', metadata: { model: 'chosen', prompt: '分段剧本规则', composerContent: '分段剧本规则', taskId: 'task-0' } },
    ], connections: [{ fromNodeId: 'source', toNodeId: 'recognition' }, { fromNodeId: 'recognition', toNodeId: 'script' }] };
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
      const node = doc.nodes.find(item => item.id === 'script');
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
    await state.atomicJSON(invalidRecordFile(runtime.task.directory, 'script', 'script-round'), { taskId: 'task-0', basis: 'rules-before', problems: ['旧规则下的问题'], content: '旧规则下的稿子' });
    await retryOperation(attempt => runtime.execute('script', { receiptId: 'script-round', basis: 'rules-now', attempt }), { delay: async () => {} });
    assert.equal(submissions, 2);
    assert.match(instructions[0], /^原片时长 4.5 秒。.*每段 10—15 秒/);
    assert.doesNotMatch(instructions[0], /上一稿/);
    // The director splits the acting cell later, so the script is asked to put the inner thought in it.
    assert.match(instructions[0], /「表情 · 语气 · 内心」栏：.*接一句此刻的内心/);
    assert.match(instructions[1], /上一稿没有通过程序检查，问题如下：\n/);
    assert.match(instructions[1], /\n- 台词与上游原声文案不一致/);
    // Rewrite is off: the original lines are verbatim, so the film length follows them and is not sent back.
    assert.doesNotMatch(instructions[1], /\n- 总时长/);
    assert.match(instructions[0], /本次不改写，原片台词逐字照用/);
    assert.match(instructions[1], /【上一稿】\n## 第01段｜开门/);
    const script = doc.nodes.find(item => item.id === 'script');
    assert.match(script.metadata.content, /^## 第01段｜开门｜3秒$/m);
    assert.match(script.metadata.content, /\| 0—1\.5 \| 女孩推门/);
    assert.match(script.metadata.content, /\| 1\.5—3 \| 女孩停住/);
    assert.deepEqual(script.metadata.storyCheck, { sourceSeconds: 4.5, minSegmentSeconds: 10, maxSegmentSeconds: 15, verbatimSource: true });
    assert.equal(script.metadata.composerContent, '分段剧本规则');
    // The program's request is part of what the step must produce: a change only the request sees re-runs the step,
    // even though the node and its inputs are unchanged.
    const basis = await runtime.basis(doc, script, 'script');
    assert.equal(await runtime.basis(structuredClone(doc), script, 'script'), basis);
    const longer = structuredClone(doc);
    longer.nodes.find(item => item.id === 'recognition').metadata.shotAnalysisInput.durationSeconds = 9;
    assert.notEqual(await runtime.basis(longer, script, 'script'), basis);
    await runtime.close();
  } finally { assert.equal(dirname(resolve(root)), resolve(tmpdir())); await rm(root, { recursive: true, force: true }); }
});
