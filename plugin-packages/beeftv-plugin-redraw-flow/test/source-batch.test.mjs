import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { executeWorkflow } from '../runner-core.mjs';
import { assetBranches, labels } from '../model.mjs';
import { sourceFiles, archiveSource, archiveDirectory } from '../source-directory.mjs';

function fixture(limit = 5, count = 8) {
  const stages = Object.keys(labels).filter(stage => stage !== 'action');
  const doc = { id: 'canvas', sourceDirectory: 'sources', nodes: stages.map(stage => ({ id: stage, type: 'text', metadata: {
    ...(stage === 'recognition' ? { redrawWorkflow: { steps: stages.filter(stage => stage !== 'recognition').map(stage => ({ stage, nodeId: stage })) },
      pluginData: { redrawMode: { videoLimit: limit } } } : {}),
  } })), connections: [['recognition', 'rewrite'], ['rewrite', 'script'],
    ...assetBranches.flatMap(branch => [['script', branch.stages[0]], [branch.stages[0], branch.stages[1]], [branch.stages[1], branch.stages[2]]])]
    .map(([fromNodeId, toNodeId]) => ({ fromNodeId, toNodeId })) };
  const files = Array.from({ length: count }, (_, i) => ({ identity: String(i + 1), name: `${i + 1}.mp4`, path: `sources/${i + 1}.mp4` }));
  const events = [], outputs = new Set();
  let current, stopped = false;
  const runtime = { read: async () => structuredClone(doc),
    updateRun: async (_, run) => { doc.nodes[0].metadata.pluginData.redrawRun = structuredClone(run); },
    sources: async () => structuredClone(files), sourceForStep: async () => null,
    importSource: async (_, file) => { current = file.identity; events.push(`import:${current}`); },
    basis: async (_, node) => `${current}:${node.id}`, delivered: async (_, stage) => outputs.has(`${current}:${stage}`),
    execute: async stage => { events.push(`${stage}:${current}`); outputs.add(`${current}:${stage}`); return {}; }, delay: async () => {},
    finishSource: async file => { events.push(`move:${file.identity}`); return { action: 'move', path: `done/${file.name}` }; },
  };
  let operation = 0;
  return { doc, files, events, runtime, stop: value => { stopped = value; },
    run: stage => executeWorkflow({ canvasId: doc.id, action: 'run', operationId: `run-${++operation}`, ...(stage ? { stage } : {}) }, runtime, () => stopped) };
}

test('a five-video batch waits for each export and move before importing the next distinct source', { skip: '目录批处理需要剪辑导出步骤；多参考分镜视频接入后恢复' }, async () => {
  const f = fixture();
  let entered, release;
  const waiting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const execute = f.runtime.execute;
  f.runtime.execute = async stage => { if (stage === 'delivery' && !f.events.includes('delivery:1')) { entered(); await gate; } return execute(stage); };
  const running = f.run();
  await waiting;
  assert.deepEqual(f.events.filter(e => e.startsWith('import:')), ['import:1']);
  assert(!f.events.includes('move:1'));
  release();
  const result = await running;
  assert.deepEqual(result.completed, ['1', '2', '3', '4', '5']);
  assert.equal(result.batch.status, 'succeeded');
  for (let i = 1; i <= 5; i++) {
    assert(f.events.indexOf(`delivery:${i}`) < f.events.indexOf(`move:${i}`));
    if (i < 5) assert(f.events.indexOf(`move:${i}`) < f.events.indexOf(`import:${i + 1}`));
  }
  assert(!f.events.includes('import:6'));
  f.events.length = 0;
  assert.deepEqual((await f.run()).completed, ['1', '2', '3', '4', '5', '6', '7', '8']);
  assert.deepEqual(f.events.filter(e => e.startsWith('import:')), ['import:6', 'import:7', 'import:8']);
});

test('restart and an intervening single step retain the original five-video batch and completed receipts', { skip: '目录批处理需要剪辑导出步骤；多参考分镜视频接入后恢复' }, async () => {
  const f = fixture();
  const finish = f.runtime.finishSource;
  f.runtime.finishSource = async file => { const result = await finish(file); if (file.identity === '2') f.stop(true); return result; };
  const stopped = await f.run();
  assert.equal(stopped.status, 'stopped');
  assert.deepEqual(stopped.completed, ['1', '2']);
  f.files.splice(0, 2); // Successfully moved originals disappear from the input folder.
  f.stop(false);
  await f.run('video');
  assert.equal(f.doc.nodes[0].metadata.pluginData.redrawRun.batch.status, 'running');
  f.events.length = 0;
  const resumed = await f.run();
  assert.deepEqual(resumed.completed, ['1', '2', '3', '4', '5']);
  assert.deepEqual(f.events.filter(e => e.startsWith('import:')), ['import:3', 'import:4', 'import:5']);
  assert(!f.events.some(e => /:[12]$/.test(e)));
});

test('archival failure resumes only the move; changed pending originals do not start replacement generation', { skip: '目录批处理需要剪辑导出步骤；多参考分镜视频接入后恢复' }, async () => {
  const f = fixture(2);
  const finish = f.runtime.finishSource;
  f.runtime.finishSource = async () => { throw new Error('移动失败'); };
  await assert.rejects(f.run(), /移动失败/);
  const firstExecutions = f.events.filter(e => e.endsWith(':1') && !e.startsWith('import:')).length;
  f.runtime.finishSource = finish;
  await f.run();
  assert.equal(f.events.filter(e => e.endsWith(':1') && !e.startsWith('import:')).length, firstExecutions + 1);
  const g = fixture(5);
  g.runtime.finishSource = async file => { if (file.identity === '1') g.stop(true); return { action: 'keep' }; };
  await g.run(); g.stop(false); g.files.splice(1, 1);
  const before = g.events.length;
  await assert.rejects(g.run(), /原片已移动或发生变化/);
  assert.equal(g.events.length, before);
});

test('empty limit processes all available files, while a short folder never repeats files to fill the limit', { skip: '目录批处理需要剪辑导出步骤；多参考分镜视频接入后恢复' }, async () => {
  for (const limit of [null, 5]) {
    const f = fixture(limit, 2);
    assert.deepEqual((await f.run()).completed, ['1', '2']);
    assert.deepEqual(f.events.filter(e => e.startsWith('import:')), ['import:1', 'import:2']);
  }
});

test('without an export step one-click handles only the current source and never archives it', async () => {
  const f = fixture();
  const result = await f.run();
  assert.deepEqual(result.completed, []);
  assert.equal(result.batch, undefined);
  assert(!f.events.some(e => e.startsWith('import:') || e.startsWith('move:')));
  assert(f.events.includes('script:undefined'));
});

test('custom archive folder is created, verified and excluded from the source; conflicts retain originals', async () => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-custom-archive-'));
  try {
    const input = join(root, 'input'), output = join(root, 'completed'); await mkdir(input);
    await writeFile(join(input, '1.mp4'), 'original');
    const file = (await sourceFiles(input)).files[0];
    const destination = await archiveSource(input, file, output);
    assert.equal(dirname(destination), await archiveDirectory(input, output));
    assert.equal(await readFile(destination, 'utf8'), 'original');
    assert.deepEqual((await sourceFiles(input)).files, []);
    await assert.rejects(archiveDirectory(input, input), /不能与导入目录相同/);
    await writeFile(join(input, '2.mp4'), 'second');
    const next = (await sourceFiles(input)).files[0];
    await writeFile(join(output, `2-${next.identity.slice(0, 12)}.mp4`), 'different');
    await assert.rejects(archiveSource(input, next, output), /移动失败/);
    assert.equal(await readFile(next.path, 'utf8'), 'second');
  } finally { assert.equal(dirname(resolve(root)), resolve(tmpdir())); await rm(root, { recursive: true, force: true }); }
});
