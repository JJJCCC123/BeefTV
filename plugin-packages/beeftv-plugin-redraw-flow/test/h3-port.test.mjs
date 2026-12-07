import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { h3Port } from './fixtures/h3-port.mjs';
import { runVideoQueue } from '../video-queue.mjs';
import { createAppH3, h3Connection } from '../runtime-h3.mjs';
import { retryOperation } from '../retry.mjs';

test('concurrent canvases wake a stopped client once and reuse its connection', { timeout: 10000 }, async t => {
  const mock = await h3Port(t);
  mock.connection({ clientRunning: false, portAlive: false });
  const canvases = await Promise.all([mock.canvas('A'), mock.canvas('B')]);
  assert.equal(mock.events.filter(command => command === 'launch').length, 1);
  await canvases[0].adapter.submitGeneration('1', ['1']);
  assert.equal(mock.events.filter(command => command === 'launch').length, 1);
});

test('a client without its submit channel is not restarted or charged', { timeout: 10000 }, async t => {
  const mock = await h3Port(t);
  mock.connection({ clientRunning: true, portAlive: false });
  const canvas = await mock.canvas('A');
  await assert.rejects(canvas.adapter.submitGeneration('1', ['1']), /提交通道未开启/);
  assert.equal(mock.events.filter(command => command === 'launch').length, 0);
  assert.equal(mock.items.length, 0);
});

test('queue observation falls back to the official CLI when its read API is unavailable', { timeout: 10000 }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  mock.statusAPI(false);
  await a.adapter.submitGeneration('1', ['1']);
  assert(mock.events.includes('status-api'));
  assert(mock.events.includes('queue'));
  assert.equal(mock.items.length, 1);
});

test('real CLI subprocesses admit multiple segments to one port queue and retain exact canvas receipts', { timeout: 15000 }, async t => {
  const mock = await h3Port(t);
  mock.occupy(1);
  const a = await mock.canvas('A'), b = await mock.canvas('B');
  const admit = item => ['1','2','3'].reduce(async (before, id) => {
    const receipts = await before;
    return [...receipts, await item.adapter.submitGeneration(id, ['1','2','3'])];
  }, Promise.resolve([]));
  const [ar, br] = await Promise.all([admit(a), admit(b)]);
  assert.equal(mock.items.length, 6);
  assert.equal(mock.items.filter(item => item.status === 'running').length, 2);
  assert.equal(mock.items.filter(item => item.status === 'pending').length, 4);
  const starts = mock.events.filter(command => command === 'queue-start').length;
  assert(starts >= 1 && starts <= 2, 'concurrent canvases may both issue the idempotent start against the same paused snapshot');
  for (const [canvas, receipts] of [[a, ar],[b, br]]) for (const receipt of receipts) {
    assert.equal(canvas.current().nodes.find(n => n.id === receipt.nodeId).metadata.appH3Receipt.queueId, receipt.queueId);
    const job = JSON.parse(await readFile(receipt.jobFile, 'utf8'));
    assert.equal(job.canvasId, canvas.current().id);
    assert.equal(job.nodeId, receipt.nodeId);
    assert.equal(job.queueId, receipt.queueId);
    const fields = mock.items.find(item => item.queueId === receipt.queueId).fields;
    assert.match(fields.prompt, /保持这句话/);
    assert.match(fields.prompt, /<Picture 1>/);
    assert.doesNotMatch(fields.prompt, /@\[node:/);
    assert.equal(fields.duration, 3);
    assert.equal((await canvas.adapter.submitGeneration(receipt.nodeId, ['1','2','3'])).queueId, receipt.queueId);
  }
  assert.equal(mock.items.length, 6, 'resuming all six tasks must not enqueue again');
  assert(a.observed.some(queue => queue.concurrencyLimit === 3 && queue.occupied === 3 && queue.available === 0));
});

test('a receipt belonging to another canvas cannot submit or collect a segment', { timeout: 10000 }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  const receipt = await a.adapter.submitGeneration('1', ['1']);
  const job = JSON.parse(await readFile(receipt.jobFile, 'utf8'));
  await writeFile(receipt.jobFile, JSON.stringify({ ...job, canvasId: 'another-canvas' }));
  await assert.rejects(a.adapter.submitGeneration('1', ['1']), /不属于当前画布/);
  await assert.rejects(a.adapter.collectGeneration(receipt), /不属于当前画布/);
  assert.equal(mock.items.length, 1);
  assert.equal(a.imported.length, 0);
});

test('a lost enqueue receipt remains uncertain across adapter recreation and is never re-enqueued', { timeout: 10000 }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  mock.loseNextReceipt();
  await assert.rejects(a.adapter.submitGeneration('1', ['1']), /客户端未完成操作/);
  const resumed = await createAppH3(a.runtime, a.current().nodes.find(n => n.id === 'template'), await h3Connection(a.runtime));
  for (let attempt = 0; attempt < 3; attempt++) await assert.rejects(resumed.submitGeneration('1', ['1']), /回执待确认/);
  assert.equal(mock.items.length, 1);
  assert.equal(mock.events.filter(command => command === 'enqueue').length, 1);
  assert.equal(mock.events.filter(command => command === 'queue-start').length, 0);
});

test('missing original queue jobs never duplicate', { timeout: 12000 }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  const first = await a.adapter.submitGeneration('1', ['1']);
  const second = await a.adapter.submitGeneration('1', ['1']);
  assert.equal(second.queueId, first.queueId);
  mock.update(items => { items.splice(0, 1); });
  await assert.rejects(a.adapter.collectGeneration(first), /不存在/);
  await assert.rejects(a.adapter.submitGeneration('1', ['1']), /不存在/);
  assert.equal(mock.events.filter(command => command === 'enqueue').length, 1);
});

test('an unrelated paused task blocks admission without enqueue or queue-start', { timeout: 10000 }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  mock.items.push({ queueId: 'outside', status: 'pending' });
  await assert.rejects(a.adapter.submitGeneration('1', ['1']), /其他等待任务/);
  assert.equal(mock.items.length, 1);
  assert(!mock.events.includes('enqueue'));
  assert(!mock.events.includes('queue-start'));
});

test('an explicit voice is uploaded in its audio slot and never substituted with source audio', { timeout: 10000 }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  const doc = a.current(), node = doc.nodes.find(n => n.id === '1');
  doc.nodes.push({ id: 'voice', type: 'audio', title: '角色A', metadata: { storageKey: 'resource:voice' } });
  node.metadata.referenceNodeIds.push('voice');
  node.metadata.appH3 = { audioMode: 'reference' };
  const prompt = '音色参考 @[node:voice]\n' + node.metadata.prompt;
  node.metadata.prompt = node.metadata.composerContent = node.metadata.redrawTemplateApplied.prompt = prompt;
  await a.adapter.submitGeneration('1', ['1']);
  assert.equal(mock.items.length, 1);
  const { fields, files } = mock.items[0];
  assert.equal(files.audio_1, join(mock.root, 'resources', 'voice.wav'));
  assert.equal(files.image_1, join(mock.root, 'resources', 'face.png'));
  assert.deepEqual(Object.keys(files).sort(), ['audio_1', 'image_1']);
  assert.match(fields.prompt, /音色参考 <Audio 1>/);
  assert.match(fields.prompt, /<Audio 1> 为角色A参考，仅参考声音特征，由模型生成新音轨/);
  assert(fields.prompt.includes(node.metadata.videoSegmentPlan.videoMotionPrompt));
  assert.match(fields.prompt, /对白、歌词、语气、情绪、停顿、音效和音乐严格遵循本段分镜的声音规范/);
  assert.match(fields.prompt, /配音指令：中低音男声，语速自然，尾音利落；环境音：轻风；无背景音乐/);
  assert.doesNotMatch(fields.prompt, /@\[node:/);
});

test('original timbre reference is independent of new segment duration and retains storyboard sound instructions',
  { timeout: 15000, skip: !process.env.REDRAW_TEST_FFPROBE || !process.env.REDRAW_TEST_FFMPEG }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  const exec = promisify(execFile);
  await exec(process.env.REDRAW_TEST_FFMPEG, ['-v','error',
    '-f','lavfi','-i','color=s=16x16:r=10:d=13.056',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=44100:duration=13.056',
    '-map','0:v','-map','1:a','-c:v','libx264','-c:a','pcm_s16le','-shortest', join(mock.root, 'resources/original.mkv')], { windowsHide: true });
  const doc = a.current();
  doc.nodes.push({ id: 'source', type: 'video', metadata: { storageKey: 'resource:original', durationMs: 13056 } });
  doc.connections.push({ fromNodeId: 'source', toNodeId: 'control' });
  doc.nodes.find(n => n.id === 'template').metadata.appH3.audioMode = 'reference';
  const first = doc.nodes.find(n => n.id === '1'), second = doc.nodes.find(n => n.id === '2');
  Object.assign(first.metadata.videoSegmentPlan, { durationSeconds: 13.8, outputSeconds: 14 });
  Object.assign(second.metadata.videoSegmentPlan, { durationSeconds: 7.2, outputSeconds: 7 });
  // Known source ranges remain usable; absent ranges do not inherit new timing.
  first.metadata.videoSegmentPlan.sourceAudioRange = { start: 3, end: 6 };
  a.runtime.config.ffmpeg = process.env.REDRAW_TEST_FFMPEG;
  const call = a.runtime.client.call;
  a.runtime.client.call = async (tool, input) => {
    if (input.path?.id === 'original') return { resource: { provider: 'local', objectKey: 'original.mkv' } };
    return call(tool, input);
  };
  for (const node of [first, second]) {
    await a.adapter.submitGeneration(node.id, ['1','2']);
    const item = mock.items.at(-1);
    assert(item.fields.prompt.includes(node.metadata.videoSegmentPlan.videoMotionPrompt));
    assert.equal(item.fields.duration, node.metadata.videoSegmentPlan.outputSeconds);
    assert.deepEqual(Object.keys(item.files).sort(), ['audio_1', 'image_1']);
    assert.match(item.fields.prompt, /<Audio 1> 为原声音色参考，仅参考声音特征，由模型生成新音轨/);
    assert.match(item.fields.prompt, /不复制参考录音的台词或时间轴；参考音频时长不决定生成时长/);
    assert.match(item.fields.prompt, /配音指令：中低音男声，语速自然，尾音利落；环境音：轻风；无背景音乐/);
    const { stdout } = await exec(process.env.REDRAW_TEST_FFPROBE, ['-v','error','-show_format','-of','json', item.files.audio_1], { windowsHide: true });
    const seconds = Number(JSON.parse(stdout).format.duration);
    assert(Math.abs(seconds - (node === first ? 3 : 13.056)) < .1);
  }
  assert.equal(mock.events.filter(command => command === 'enqueue').length, 2);
});

test('source changes before enqueue or collection cannot charge or bind an old segment', { timeout: 10000 }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  const call = a.runtime.client.call;
  a.runtime.client.call = async (...args) => {
    const result = await call(...args);
    a.current().nodes.find(n => n.id === 'control').metadata.redrawWorkflow.executionId = 'new-source';
    return result;
  };
  await assert.rejects(a.adapter.submitGeneration('1', ['1']), /原片或分镜已变化/);
  assert.equal(mock.items.length, 0);
  const b = await mock.canvas('B');
  const receipt = await b.adapter.submitGeneration('1', ['1']);
  b.current().nodes.find(n => n.id === 'control').metadata.redrawWorkflow.executionId = 'new-source';
  await assert.rejects(b.adapter.collectGeneration(receipt), /原片或分镜任务已变化/);
  assert.equal(b.imported.length, 0);
  assert.equal(mock.items.length, 1);
});

test('an APP segment keeps the original failed receipt without inventing official CLI retry commands', { timeout: 15000 }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A'), budget = {};
  mock.failNewItems();
  await assert.rejects(runVideoQueue(['1'], {
    retryItem: (_, operation) => retryOperation(operation, { state: budget }),
    submit: id => a.adapter.submitGeneration(id, ['1']),
    collect: receipt => a.adapter.collectGeneration(receipt),
  }), /回执保留/);
  assert.equal(budget.attempt, 1);
  assert.equal(budget.exhausted, true);
  assert.equal(mock.items.length, 1);
  assert.equal(mock.events.filter(command => ['queue-retry','queue-redownload'].includes(command)).length, 0);
  const node = a.current().nodes.find(n => n.id === '1');
  assert.equal(node.metadata.appH3Receipt.queueId, 'q1');
  assert.equal(node.metadata.status, 'error');
  const { hash } = await import('../shared.mjs');
  const job = JSON.parse(await readFile(join(a.runtime.task.directory, 'app-h3', hash(['run-A','1']), 'job.json'), 'utf8'));
  assert.equal(job.taskId, 'failed-q1');
  assert.equal(job.retryCount, undefined);
  assert.equal(job.queueId, 'q1');
  assert.equal(job.state, 'failed');
  assert.equal(job.observation.phase, 'failed');
});

test('completed results return to their original canvas and segment despite reversed completion order',
  { timeout: 15000, skip: !process.env.REDRAW_TEST_FFPROBE || !process.env.REDRAW_TEST_FFMPEG }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A'), b = await mock.canvas('B');
  const video = join(mock.root, 'sample.mp4');
  await promisify(execFile)(process.env.REDRAW_TEST_FFMPEG, ['-v','error','-f','lavfi','-i','color=s=16x16:r=1:d=3','-c:v','libx264',video], { windowsHide: true });
  const ready = [];
  const run = canvas => runVideoQueue(['1','2'], {
    retryItem: (_, operation) => operation(),
    submit: async id => {
      const receipt = await canvas.adapter.submitGeneration(id, ['1','2']);
      ready.push(receipt);
      if (ready.length === 4) {
        for (const receipt of [...ready].reverse()) {
          const file = join(mock.root, receipt.queueId + '.mp4');
          await writeFile(file, await readFile(video));
          mock.update(items => {
            const item = items.find(item => item.queueId === receipt.queueId);
            item.status = 'succeeded'; item.downloadPath = file;
          });
        }
      }
      return receipt;
    },
    collect: receipt => canvas.adapter.collectGeneration(receipt),
  });
  const [ar, br] = await Promise.all([run(a), run(b)]);
  for (const [canvas, results] of [[a, ar],[b, br]]) for (const result of results) {
    const node = canvas.current().nodes.find(n => n.metadata?.appH3Receipt?.queueId === result.queueId);
    assert.equal(node.metadata.storageKey, 'resource:' + result.resourceId);
    assert.equal(node.metadata.status, 'idle');
    assert.equal(node.metadata.durationMs, 3000);
    assert(result.resourceId.startsWith(canvas.current().id + '-'));
  }
  assert.equal(mock.items.length, 4);
  assert.equal(a.imported.length, 2); assert.equal(b.imported.length, 2);
});

test('recreated collectors resume an accepted query failure and reuse a delivered resource',
  { timeout: 15000, skip: !process.env.REDRAW_TEST_FFPROBE || !process.env.REDRAW_TEST_FFMPEG }, async t => {
  const mock = await h3Port(t), a = await mock.canvas('A');
  const receipt = await a.adapter.submitGeneration('1', ['1']);
  mock.update(items => Object.assign(items[0], { status: 'failed', taskId: 'original-remote',
    serverAccepted: true, backendStatus: 'CLIENT_TERMINATED', autoRetryCount: 0,
    failure: { reason: 'network_failed', stage: 'poll', httpStatus: 502 } }));
  const delay = a.runtime.delay;
  a.runtime.delay = async ms => {
    assert.equal(a.current().nodes.find(n => n.id === '1').metadata.appH3Receipt.phase, 'checking');
    throw new Error('simulated runner interruption');
  };
  await assert.rejects(a.adapter.collectGeneration(receipt), /simulated runner interruption/);
  assert.equal(a.current().nodes.find(n => n.id === '1').metadata.status, 'loading');
  a.runtime.delay = delay;
  const transport = await h3Connection(a.runtime);
  const resumed = await createAppH3(a.runtime, a.current().nodes.find(n => n.id === 'template'), transport);
  const original = await resumed.submitGeneration('1', ['1']);
  assert.equal(original.queueId, receipt.queueId);
  const video = join(mock.root, 'recovered.mp4');
  await promisify(execFile)(process.env.REDRAW_TEST_FFMPEG,
    ['-v','error','-f','lavfi','-i','color=s=16x16:r=1:d=3','-c:v','libx264',video], { windowsHide: true });
  mock.update(items => Object.assign(items[0], { status: 'completed', progress: 100, downloadPath: video, failure: undefined }));
  await transport.queue.invalidate();
  const result = await resumed.collectGeneration(original);
  const delivered = a.current().nodes.find(n => n.id === '1');
  assert.equal(delivered.metadata.storageKey, 'resource:' + result.resourceId);
  assert.equal(delivered.metadata.appH3Receipt.taskId, 'original-remote');
  assert.equal(delivered.metadata.appH3Receipt.phase, 'delivered');
  assert.equal(mock.items.length, 1);
  assert.equal(mock.events.filter(command => command === 'enqueue').length, 1);
  assert.equal(a.imported.length, 1);
  mock.update(items => { items.length = 0; });
  assert.deepEqual(await resumed.collectGeneration(original), result);
  assert.equal(a.imported.length, 1, 'a delivered result is not imported again after queue cleanup');
});
