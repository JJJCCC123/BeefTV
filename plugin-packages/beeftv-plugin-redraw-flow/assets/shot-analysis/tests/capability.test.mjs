import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeCapability } from '../scripts/capability.mjs';
import { groupShots, exportBatch } from '../scripts/pipeline.mjs';
import { recognizeSampled } from '../scripts/sampled.mjs';

const exec = promisify(execFile);
const tools = process.env.SHOT_ANALYSIS_RUNTIME
  ? JSON.parse(await readFile(process.env.SHOT_ANALYSIS_RUNTIME, 'utf8')) : { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };
const resultFor = batch => ({ uncertainties: [], utterances: [], shots: batch.shots.map(s => ({
  index: s.index, start: s.start - batch.clipStart, end: s.end - batch.clipStart,
  action_and_expression: '识别内容' + s.index,
})) });

for (const method of ['sampled_av', 'sampled_asr']) test(`upgrading defaults to ${method} reuses a completed task and its recorded method without a new model call`, () => fixture(async f => {
  let calls = 0;
  const ops = { ...f.ops, recognize: async (runtime, dir, batch) => { calls++; batch.result = resultFor(batch); } };
  const first = await executeCapability(f.task, f.config, f.mcp, 'unused', ops);
  const second = await executeCapability(f.task, { ...f.config, recognitionMethod: method }, f.mcp, 'unused', ops);
  assert.equal(first.stage, 'completed'); assert.equal(second.stage, 'completed'); assert.equal(calls, 3);
  assert.equal(second.executionId, first.executionId); assert.equal(second.recognitionMethod, 'continuous_av');
  assert.equal(second.taskDirectory, first.taskDirectory);
}));

for (const change of ['model', 'composerContent']) test(`recognition preserves the new ${change} when an earlier request completes`, () => fixture(async f => {
  let changed = false;
  const result = await executeCapability(f.task, f.config, f.mcp, 'unused', { ...f.ops, recognize: async (runtime, dir, batch) => {
    const rule = f.canvas().nodes.find(node => node.id === 'rule');
    rule.metadata[change] = change === 'model' ? 'toonflow-text-fixture::new-model' : '用户修改的新规则';
    rule.metadata.content = '当前新内容';
    rule.metadata.shotAnalysisState = { executionId: 'new-execution', stage: 'recognizing' };
    changed = true;
    batch.result = resultFor(batch);
  } });
  assert.equal(changed, true);
  assert.match(result.publishError, /规则或模型已变化/);
  const rule = f.canvas().nodes.find(node => node.id === 'rule');
  assert.equal(rule.metadata.content, '当前新内容');
  assert.deepEqual(rule.metadata.shotAnalysisState, { executionId: 'new-execution', stage: 'recognizing' });
  const local = JSON.parse(await readFile(join(result.taskDirectory, 'state.json'), 'utf8'));
  assert.equal(local.batches[0].status, 'completed');
  assert.match(local.batches[0].result.shots[0].action_and_expression, /识别内容/);
}));

test('sampled recognition keeps the original video/text contract and gates completion on both modalities', () => fixture(async f => {
  const config = { ...f.config, recognitionMethod: 'sampled_av', targetSeconds: 60 };
  const detect = async () => {
    const manifest = await f.ops.detect();
    manifest.sampledFrames = manifest.shots.map(shot => ({ id: `F${shot.index}`, time: (shot.start + shot.end) / 2, shotIndex: shot.index }));
    return manifest;
  };
  let requests = 0;
  const result = await executeCapability(f.task, config, f.mcp, 'unused', { ...f.ops, detect,
    recognize: async (runtime, dir, batch, signal) => recognizeSampled(runtime, dir, batch, signal, {
      media: async () => [], send: async (_, prompt) => {
        requests++;
        assert.equal(f.canvas().nodes.find(n => n.id === 'rule').metadata.shotAnalysisInput.complete, false);
        const value = prompt.includes('【本次只识别独立原声音轨】')
          ? { audio_access: true, utterances: [], sounds: [], uncertainties: [] }
          : { visual_access: true, frames: runtime.manifest.sampledFrames.map(frame => ({ id: frame.id, visual: '本帧人物持旗', screen_text: '无', people: [], scenes: [], props: [], uncertainties: [] })) };
        return { status: 200, raw: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] }) };
      },
    }),
  });
  assert.equal(requests, 2); assert.equal(result.stage, 'completed'); assert.equal(result.recognitionMethod, 'sampled_av');
  assert.equal(f.canvas().nodes.find(n => n.id === 'rule').metadata.shotAnalysisInput.complete, true);
  assert.equal(f.canvas().nodes.filter(n => n.parentId === 'folder').length, 6);
  assert.equal(f.canvas().nodes.find(n => n.id === 'rule').metadata.composerContent, '保留当前完整规则');
}));

test('audio fills the live canvas before picture recognition and is recovered without another model call', () => fixture(async f => {
  const config = { ...f.config, recognitionMethod: 'sampled_av', targetSeconds: 60 };
  let requests = 0;
  const result = await executeCapability(f.task, config, f.mcp, 'unused', { ...f.ops,
    detect: async () => {
      const manifest = await f.ops.detect();
      manifest.sampledFrames = manifest.shots.map(shot => ({ id: `F${shot.index}`, time: (shot.start + shot.end) / 2, shotIndex: shot.index }));
      return manifest;
    },
    recognize: (runtime, dir, batch, signal) => recognizeSampled(runtime, dir, batch, signal, {
      media: async () => [], send: async () => {
        requests++;
        if (requests === 1) return { status: 200, raw: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          audio_access: true, utterances: [{ id: 'u1', start: 0, end: 0.3, speaker: '男声候选', type: '对白', text: '保留成功原声' }], sounds: [], uncertainties: [],
        }) } }] }) };
        const rule = f.canvas().nodes.find(n => n.id === 'rule');
        assert.match(rule.metadata.content, /保留成功原声/);
        assert.equal(rule.metadata.shotAnalysisInput.complete, false);
        throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('closed'), { code: 'ECONNRESET' }) });
      },
    }),
  });
  assert.equal(result.stage, 'incomplete'); assert.equal(result.uncertain, 1);
  const retry = await executeCapability({ ...f.task, action: 'publish' }, config, f.mcp, 'unused', f.ops);
  assert.equal(retry.stage, 'incomplete'); assert.equal(requests, 2);
  const rule = f.canvas().nodes.find(n => n.id === 'rule');
  assert.match(rule.metadata.content, /1 句识别对白/);
  assert.match(f.canvas().nodes.find(n => n.type === 'text' && n.parentId === 'folder').metadata.content, /保留成功原声/);
  assert.equal(rule.metadata.shotAnalysisInput.complete, false);
}));

async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'shot-capability-'));
  try {
    await mkdir(join(dir, 'resources'));
    await exec(tools.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=25:d=1.2',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', join(dir, 'resources/source.mp4')], { windowsHide: true });
    const providerSettings = join(dir, 'providers.json');
    await writeFile(providerSettings, JSON.stringify({ settings: { customProviders: [{ id: 'fixture', apiUrl: 'https://example.invalid', apiKey: 'test-placeholder' }] } }));
    const config = { ...tools, recognitionMethod: 'continuous_av', dataDir: dir, providerSettings, concurrency: 1, targetSeconds: 0.4, contextSeconds: 0 };
    let canvas = { id: 'canvas', revision: 1, nodes: [
      { id: 'source', type: 'video', position: { x: 0, y: 0 }, metadata: { storageKey: 'resource:source' } },
      { id: 'rule', type: 'text', position: { x: 0, y: 0 }, metadata: { composerContent: '保留当前完整规则', model: 'toonflow-text-fixture::test' } },
      { id: 'folder', type: 'frame', position: { x: 1000, y: 0 }, metadata: {} },
    ], connections: [] };
    let uploads = 0;
    const context = { dir, config, task: { action: 'run', canvasId: 'canvas', sourceNodeId: 'source', ruleNodeId: 'rule', outputFolderId: 'folder', outputDirectory: dir },
      canvas: () => canvas, uploads: () => uploads, beforeCommit: () => {} };
    context.mcp = { call: async (name, args) => {
      if (name === 'canvas_get') return { canvas: structuredClone(canvas) };
      if (name === 'business_call' && args.tool === 'business_get_resources_id') return { resource: { provider: 'local', kind: 'video', objectKey: 'source.mp4' } };
      if (name === 'business_call' && args.tool === 'business_post_resources') {
        assert((await stat(args.filePath)).size > 0); uploads++;
        return { resource: { id: 'clip-' + uploads } };
      }
      assert.equal(name, 'canvas_document_commit');
      assert.equal(args.expectedRevision, canvas.revision);
      assert(args.operationId);
      await context.beforeCommit(args.document);
      canvas = structuredClone({ ...args.document, revision: canvas.revision + 1 });
      return { canvas };
    } };
    context.ops = {
      detect: async runtime => ({ sourceHash: 'fixture', duration: 1.2, shots: [0, 0.4, 0.8].map((start, i) => ({ index: i + 1, start, end: [0.4, 0.8, 1.2][i] })) }),
      groupShots,
      exportBatch: async (runtime, output, batch) => { batch.file = 'batch-' + batch.index + '.mp4'; },
    };
    await run(context);
  } finally {
    assert.equal(dir.startsWith(join(tmpdir(), 'shot-capability-')), true);
    await rm(dir, { recursive: true, force: true });
  }
}

test('an interrupted batch export never leaves a ready file receipt', () => fixture(async f => {
  const control = new AbortController(); control.abort();
  const batch = { index: 1, clipStart: 0, clipEnd: 0.4 };
  await assert.rejects(exportBatch({ ...f.config, sourcePath: join(f.dir, 'resources/source.mp4') }, f.dir, batch, control.signal), { name: 'AbortError' });
  assert.equal(batch.file, undefined); assert.equal(batch.hash, undefined);
}));

test('clips appear before recognition; each batch fills its text and keeps user edits and current rules', () => fixture(async f => {
  const seen = [];
  const result = await executeCapability(f.task, f.config, f.mcp, 'unused', { ...f.ops, recognize: async (runtime, dir, batch) => {
    const canvas = f.canvas(), texts = canvas.nodes.filter(n => n.type === 'text' && n.parentId === 'folder');
    assert.equal(canvas.nodes.filter(n => n.type === 'video' && n.parentId === 'folder').length, 3);
    assert.equal(texts.length, 3);
    assert.equal(canvas.nodes.find(n => n.id === 'rule').metadata.shotAnalysisInput.complete, false);
    assert.equal(canvas.nodes.find(n => n.id === 'rule').metadata.composerContent, '保留当前完整规则');
    if (batch.index === 1) assert(texts.every(n => n.metadata.status === 'pending'));
    if (batch.index === 2) {
      assert.match(texts[0].metadata.content, /识别内容1/);
      assert.equal(texts[1].metadata.status, 'pending');
      texts[0].metadata.content = '用户自行编辑的文字';
    }
    if (batch.index === 3) {
      assert.equal(texts[0].metadata.content, '用户自行编辑的文字');
      assert.match(texts[1].metadata.content, /识别内容2/);
    }
    seen.push(batch.index); batch.result = resultFor(batch);
  } });
  assert.deepEqual(seen, [1, 2, 3]); assert.equal(result.stage, 'completed');
  assert.equal(result.publishError, undefined); assert.equal(f.uploads(), 3);
  assert.equal(f.canvas().nodes.find(n => n.id === 'rule').metadata.shotAnalysisInput.complete, true);
  assert.equal(f.canvas().nodes.filter(n => n.parentId === 'folder').length, 6);
}));

test('stop keeps completed clips and text, marks only the interrupted batch uncertain, and does not submit the next', () => fixture(async f => {
  const control = new AbortController(), seen = [];
  const result = await executeCapability(f.task, f.config, f.mcp, 'unused', { ...f.ops, signal: control.signal, recognize: async (runtime, dir, batch, signal) => {
    seen.push(batch.index);
    if (batch.index === 2) { control.abort(); signal.throwIfAborted(); }
    batch.result = resultFor(batch);
  } });
  assert.deepEqual(seen, [1, 2]); assert.equal(result.stage, 'stopped'); assert.equal(result.running, false);
  const saved = JSON.parse(await readFile(join(result.taskDirectory, 'state.json'), 'utf8'));
  assert.deepEqual(saved.batches.map(b => b.status), ['completed', 'uncertain', 'pending']);
  assert.equal(f.canvas().nodes.filter(n => n.type === 'video' && n.parentId === 'folder').length, 3);
  assert.match(f.canvas().nodes.find(n => n.metadata.shot?.index === 1 && n.type === 'text').metadata.content, /识别内容1/);
  const recovered = await executeCapability({ ...f.task, action: 'publish' }, f.config, f.mcp, 'unused', {
    recognize: () => assert.fail('publish must never request recognition'),
  });
  assert.equal(recovered.stage, 'incomplete'); assert.equal(recovered.publishError, undefined);
  assert.equal(f.uploads(), 3); assert.equal(f.canvas().nodes.filter(n => n.parentId === 'folder').length, 6);
}));

test('a final canvas failure can publish saved recognition without cutting again, duplicating nodes or requesting a model', () => fixture(async f => {
  f.beforeCommit = doc => { if (doc.nodes.find(n => n.id === 'rule').metadata.shotAnalysisState?.stage === 'completed') throw new Error('fixture canvas temporarily offline'); };
  const result = await executeCapability(f.task, f.config, f.mcp, 'unused', { ...f.ops, recognize: async (runtime, dir, batch) => { batch.result = resultFor(batch); } });
  assert.equal(result.stage, 'completed'); assert.match(result.publishError, /temporarily offline/);
  f.beforeCommit = () => {};
  const recovered = await executeCapability({ ...f.task, action: 'publish' }, f.config, f.mcp, 'unused', {
    recognize: () => assert.fail('publish must never request recognition'),
    detect: () => assert.fail('publish must reuse the saved cuts'),
  });
  assert.equal(recovered.stage, 'completed'); assert.equal(recovered.publishError, undefined);
  assert.equal(f.uploads(), 3); assert.equal(f.canvas().nodes.filter(n => n.parentId === 'folder').length, 6);
  const content = await readFile(recovered.resultPath, 'utf8');
  for (const index of [1, 2, 3]) assert.match(content, new RegExp('识别内容' + index));
}));
