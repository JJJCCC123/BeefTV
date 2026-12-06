import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sampleFrames, planAudio } from '../scripts/sampled-media.mjs';
import { parseFrames, parseAudio } from '../scripts/sampled-contract.mjs';
import { mergeAudio, sameUtterance, assembleSampled } from '../scripts/sampled-result.mjs';
import { planSampled, recognizeSampled, recoverSampledResponses, createRequestLimiter } from '../scripts/sampled.mjs';
import { groupShots } from '../scripts/pipeline.mjs';
import { mergeResults, renderResult } from '../scripts/result.mjs';

const signal = new AbortController().signal;
const frameResult = id => ({ id, visual: '画面左侧人物持红旗，仅见手臂与深蓝衣袖；蓝天背景', screen_text: '无',
  people: [{ localId: 'p1', name: '持旗者（局部）', description: '仅见手臂、蓝色衣袖', region: '左侧' }], scenes: [],
  props: [{ localId: 'o1', name: '红旗', description: '红色布旗，手握旗杆', region: '中央', ownerId: 'p1' }], uncertainties: ['单帧无法确认旗帜挥动过程'] });
const audioResult = () => ({ audio_access: true, utterances: [{ id: 'u1', start: 0, end: 0.8, speaker: '低沉男声候选', type: '对白', text: '你一定不能输啊', delivery: '急切' }], sounds: [], uncertainties: [] });
const envelope = value => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] });
const shotsFor = points => points.slice(0, -1).map((start, index) => ({ index: index + 1, start, end: points[index + 1] }));

test('real PTS sampling covers short shots, each second and the partial tail without crossing a cut', () => {
  const shots = shotsFor([0, 0.2, 0.67, 3.12]);
  const times = Array.from({ length: 94 }, (_, index) => index / 30);
  const frames = sampleFrames(shots, times);
  assert.deepEqual(shots.map(shot => frames.filter(frame => frame.shotIndex === shot.index).length), [1, 1, 3]);
  for (const frame of frames) {
    const shot = shots.find(item => item.index === frame.shotIndex);
    assert.equal(frame.time, times[frame.frameIndex]); assert(frame.time >= shot.start && frame.time < shot.end);
  }
  assert.throws(() => sampleFrames(shotsFor([0.01, 0.02]), times), /没有可用真实帧/);
});

test('five-minute and uninterrupted long-shot plans retain every frame, short shot and audio main interval', () => {
  for (const shots of [shotsFor([0, 0.2, 59.9, 60.1, 119.7, 300]), shotsFor([0, 300])]) {
    const manifest = { duration: 300, shots, sampledFrames: sampleFrames(shots, Array.from({ length: 9000 }, (_, index) => index / 30)) };
    const plans = groupShots(shots, 300).map(batch => planSampled(batch, manifest, {}));
    const frames = plans.flatMap(plan => plan.units.filter(unit => unit.kind === 'frames').flatMap(unit => unit.frames));
    assert.deepEqual(frames.map(frame => frame.id), manifest.sampledFrames.map(frame => frame.id));
    const audio = plans.flatMap(plan => plan.units.filter(unit => unit.kind === 'audio'));
    assert.equal(audio[0].start, 0); assert.equal(audio.at(-1).end, 300);
    audio.forEach((unit, index) => {
      assert.equal(unit.start, index ? audio[index - 1].end : 0);
      assert(unit.end - unit.start <= 30.000001); assert(unit.clipStart <= unit.start && unit.clipEnd >= unit.end);
    });
    assert(plans.every(plan => plan.units.filter(unit => unit.kind === 'frames').every(unit => unit.frames.length <= 8)));
  }
  assert.throws(() => planAudio(0, 1, 1, 0), /参数无效/);
});

test('frame JSON rejects malformed, truncated, duplicate, missing frames and unregistered owners', () => {
  const unit = { frames: [{ id: 'F1' }, { id: 'F2' }] };
  const payload = { visual_access: true, frames: [frameResult('F1'), frameResult('F2')] };
  assert.equal(parseFrames(JSON.stringify(payload), unit).frames.length, 2);
  assert.throws(() => parseFrames(JSON.stringify(payload).slice(0, -2), unit));
  assert.throws(() => parseFrames(JSON.stringify({ ...payload, frames: [frameResult('F1')] }), unit), /覆盖/);
  assert.throws(() => parseFrames(JSON.stringify({ ...payload, frames: [frameResult('F1'), frameResult('F1')] }), unit), /重复/);
  payload.frames[0].props[0].ownerId = 'not-in-this-frame';
  assert.throws(() => parseFrames(JSON.stringify(payload), unit), /归属/);
});

test('audio JSON rejects unavailable audio, invalid time and duplicated speech IDs', () => {
  const unit = { clipStart: 0, clipEnd: 10 }, value = audioResult();
  assert.equal(parseAudio(JSON.stringify(value), unit).utterances.length, 1);
  const structured = parseAudio(JSON.stringify({ ...value, uncertainties: [{ item: '句尾听不清', range: '0—1秒' }] }), unit);
  assert.match(structured.uncertainties[0], /句尾听不清/); assert(!structured.uncertainties[0].includes('[object Object]'));
  assert.throws(() => parseAudio(JSON.stringify({ ...value, audio_access: false }), unit), /未获取/);
  value.utterances.push({ ...value.utterances[0] });
  assert.throws(() => parseAudio(JSON.stringify(value), unit), /无效/);
  value.utterances.pop(); value.utterances[0].end = 11;
  assert.throws(() => parseAudio(JSON.stringify(value), unit), /无效/);
});

test('scene entries require the same position field as people and props, and failures identify the exact frame and field', () => {
  const frame = frameResult('F000025');
  frame.scenes = [{ localId: 's1', name: '私人飞机客舱', description: '米色座椅、木纹舱壁与椭圆舷窗' }];
  const unit = { frames: [{ id: frame.id }] };
  const payload = { visual_access: true, frames: [frame] };
  assert.throws(() => parseFrames(JSON.stringify(payload), unit), /F000025 \/ scenes \/ s1 缺少画面位置（region）/);
  frame.scenes[0].region = '全画面';
  assert.deepEqual(parseFrames(JSON.stringify(payload), unit).frames[0], frame);
  frame.scenes[0].region = '无法确定';
  assert.equal(parseFrames(JSON.stringify(payload), unit).frames[0].scenes[0].region, '无法确定');
});

test('an explicit empty screen text is normalized locally, while missing screen text or visual coverage still fails', () => {
  const frame = { ...frameResult('F000031'), screen_text: '' };
  const unit = { frames: [{ id: frame.id }] };
  const payload = { visual_access: true, frames: [frame] };
  const parsed = parseFrames(JSON.stringify(payload), unit).frames[0];
  assert.equal(parsed.screen_text, '无');
  assert.deepEqual({ ...parsed, screen_text: '' }, frame);
  delete frame.screen_text;
  assert.throws(() => parseFrames(JSON.stringify(payload), unit), /文字记录：F000031/);
  frame.screen_text = '无'; frame.visual = '';
  assert.throws(() => parseFrames(JSON.stringify(payload), unit), /画面或文字记录：F000031/);
});

test('cross-boundary speech keeps a fuller heard version and preserves real repeated utterances', () => {
  const unit = (id, start, end, clipStart, utterances) => ({ id, start, end, clipStart, result: { utterances, sounds: [], uncertainties: [] } });
  const line = (start, end, text) => ({ start, end, text, speaker: '男声候选', type: '对白' });
  const merged = mergeAudio([
    unit('a1', 0, 30, 0, [line(28, 33, '一辈子很短你要开心地过'), line(5, 6, '挣钱')]),
    unit('a2', 30, 60, 26, [line(2, 7, '一辈子很短你要开心地过'), line(10, 11, '挣钱'), line(11.1, 12, '挣钱')]),
  ]);
  assert.equal(merged.utterances.length, 4);
  assert.equal(merged.utterances.filter(item => item.text === '挣钱').length, 3);
  assert.equal(sameUtterance(line(5, 6, '挣钱'), line(6.05, 7, '挣钱')), false);
  assert.equal(sameUtterance(line(28, 33, '一辈子很短你要开心地过'), line(28, 31, '一辈子很短')), true);
  assert(merged.utterances.every(item => item.speaker.includes('身份未确认')));
});

async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'sampled-analysis-'));
  try {
    const shots = shotsFor([0, 1, 2]), manifest = { duration: 2, shots, sampledFrames: [{ id: 'F1', shotIndex: 1, time: 0.5 }, { id: 'F2', shotIndex: 2, time: 1.5 }] };
    const batch = groupShots(shots, 2)[0], config = { manifest, executionRules: '只认当前原片' };
    const options = { media: async () => [] };
    await run({ directory, batch, config, options });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('both modalities must finish; complete frame observations expand directly to the existing shot contract', () => fixture(async f => {
  let calls = 0;
  await recognizeSampled(f.config, f.directory, f.batch, signal, { ...f.options, send: async (_, prompt) => {
    calls++; return { status: 200, raw: envelope(prompt.includes('【本次只识别独立原声音轨】') ? audioResult() : { visual_access: true, frames: [frameResult('F1'), frameResult('F2')] }) };
  } });
  assert.equal(calls, 2); f.batch.status = 'completed';
  const result = mergeResults(f.config.manifest, [f.batch]);
  assert.equal(result.complete, true); assert.equal(result.shots.length, 2); assert.equal(result.utterances.length, 1);
  const rendered = renderResult(result);
  assert.match(rendered, /完整原声逐句清单/); assert.match(rendered, /F1/); assert.match(rendered, /F2/);
  assert.match(rendered, /红旗/); assert.match(rendered, /候选/); assert(!rendered.includes('[object Object]'));
  await recognizeSampled(f.config, f.directory, f.batch, signal, { ...f.options, send: () => { throw new Error('must not submit'); } });
  assert.equal(calls, 2);
}));

test('a failed frame response preserves successful audio; explicit retry submits only the failed unit', () => fixture(async f => {
  let calls = 0;
  await assert.rejects(recognizeSampled(f.config, f.directory, f.batch, signal, { ...f.options, send: async () => {
    calls++; return { status: 200, raw: calls === 1 ? envelope(audioResult()) : envelope({ visual_access: true, frames: [frameResult('F1')] }) };
  } }), /覆盖/);
  f.batch.status = 'failed'; await recoverSampledResponses(f.directory, [f.batch]); assert.equal(f.batch.status, 'failed');
  await assert.rejects(recognizeSampled(f.config, f.directory, f.batch, signal, f.options), /覆盖/);
  await recognizeSampled({ ...f.config, retryFailed: true }, f.directory, f.batch, signal, { ...f.options, send: async () => {
    calls++; return { status: 200, raw: envelope({ visual_access: true, frames: [frameResult('F1'), frameResult('F2')] }) };
  } });
  assert.equal(calls, 3);
  const journal = JSON.parse(await readFile(join(f.directory, 'sampled-1.json'), 'utf8'));
  assert.equal(journal.units[0].attempt, 1); assert.equal(journal.units[1].attempt, 2);
  assert.match(await readFile(join(f.directory, 'sampled-1-frames-1-attempt-1-response.json'), 'utf8'), /F1/);
}));

test('unknown submission never retries, including explicit retry; a late original response recovers locally', () => fixture(async f => {
  let calls = 0;
  await assert.rejects(recognizeSampled(f.config, f.directory, f.batch, signal, { ...f.options, send: async () => { calls++; throw new Error('connection reset'); } }), /回执未知/);
  f.batch.status = 'uncertain'; await recoverSampledResponses(f.directory, [f.batch]); assert.equal(f.batch.status, 'uncertain');
  await assert.rejects(recognizeSampled({ ...f.config, retryFailed: true }, f.directory, f.batch, signal, { ...f.options, send: async () => { calls++; } }), /回执未知/);
  assert.equal(calls, 1);
  await writeFile(join(f.directory, 'sampled-1-audio-1-attempt-1-response.json'), envelope(audioResult()));
  await recoverSampledResponses(f.directory, [f.batch]); assert.equal(f.batch.status, 'pending');
  await recognizeSampled(f.config, f.directory, f.batch, signal, { ...f.options, send: async () => { calls++; return { status: 200, raw: envelope({ visual_access: true, frames: [frameResult('F1'), frameResult('F2')] }) }; } });
  assert.equal(calls, 2);
  const journal = JSON.parse(await readFile(join(f.directory, 'sampled-1.json'), 'utf8'));
  assert.equal(assembleSampled(journal).shots.length, 2);
}));

test('successful audio is visible while picture receipts are unknown and never unlocks downstream completion', () => fixture(async f => {
  let calls = 0;
  const progress = [];
  await assert.rejects(recognizeSampled({ ...f.config, onSampledProgress: async () => {
    const partial = mergeResults(f.config.manifest, [f.batch]);
    progress.push(partial);
  } }, f.directory, f.batch, signal, { ...f.options, send: async () => {
    calls++;
    if (calls === 1) return { status: 200, raw: envelope(audioResult()) };
    throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('private upstream'), { code: 'ECONNRESET' }) });
  } }), /回执未知/);
  assert.equal(calls, 2);
  assert.equal(progress[0].utterances[0].text, audioResult().utterances[0].text);
  assert.equal(progress[0].complete, false);
  f.batch.status = 'uncertain'; delete f.batch.partialResult;
  await recoverSampledResponses(f.directory, [f.batch]);
  const result = mergeResults(f.config.manifest, [f.batch]);
  assert.equal(result.complete, false);
  assert.equal(result.utterances.length, 1);
  assert(result.shots.every(shot => shot.details.length === 0));
  assert.match(renderResult(result), /1 句识别对白/);
  assert.match(renderResult(result), /画面待识别/);
  assert.equal(f.batch.result, undefined);
  const journal = JSON.parse(await readFile(join(f.directory, 'sampled-1.json'), 'utf8'));
  assert.equal(journal.units[0].attempt, 1);
  assert.equal(journal.units[1].attempt, 1);
  assert.equal(journal.units[1].diagnostic.causes[1].code, 'ECONNRESET');
}));

test('a successful frame group remains visible when the next group fails, without inventing missing frames', () => fixture(async f => {
  let calls = 0;
  await assert.rejects(recognizeSampled({ ...f.config, framesPerRequest: 1 }, f.directory, f.batch, signal, {
    ...f.options, send: async () => {
      calls++;
      if (calls === 1) return { status: 200, raw: envelope(audioResult()) };
      if (calls === 2) return { status: 200, raw: envelope({ visual_access: true, frames: [frameResult('F1')] }) };
      return { status: 503, raw: '{}' };
    },
  }), /HTTP 503/);
  f.batch.status = 'failed';
  await recoverSampledResponses(f.directory, [f.batch]);
  const result = mergeResults(f.config.manifest, [f.batch]);
  assert.equal(result.complete, false);
  assert.equal(result.shots[0].details.length, 1);
  assert.equal(result.shots[1].details.length, 0);
  assert.equal(result.utterances.length, 1);
}));

test('a length-limited response is never accepted even if the contained JSON is valid', () => fixture(async f => {
  const raw = JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify(audioResult()) } }] });
  await assert.rejects(recognizeSampled(f.config, f.directory, f.batch, signal, { ...f.options, send: async () => ({ status: 200, raw }) }), /未正常结束/);
  assert.equal(f.batch.result, undefined);
}));

for (const concurrency of [2, 5]) test(`multiple outer batches share ${concurrency} request slots and persist every concurrent child result`, () => fixture(async f => {
  const shots = shotsFor(Array.from({ length: 13 }, (_, index) => index)), manifest = { duration: 12, shots,
    sampledFrames: shots.map(shot => ({ id: `F${shot.index}`, shotIndex: shot.index, time: shot.start + 0.5 })) };
  const batches = groupShots(shots, 12, 6, 0);
  const config = { manifest, concurrency, framesPerRequest: 1, limitSampledRequest: createRequestLimiter(concurrency) };
  let active = 0, maximum = 0, calls = 0;
  const options = { media: async unit => [{ kind: unit.kind, ids: unit.frames?.map(frame => frame.id) }],
    send: async (_, prompt, media) => {
      active++; calls++; maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 15)); active--;
      return { status: 200, raw: envelope(media[0].kind === 'audio' ? audioResult()
        : { visual_access: true, frames: media[0].ids.map(frameResult) }) };
    } };
  await Promise.all(batches.map(batch => recognizeSampled(config, f.directory, batch, signal, options)));
  assert.equal(maximum, concurrency); assert.equal(calls, 14);
  for (const batch of batches) {
    const journal = JSON.parse(await readFile(join(f.directory, `sampled-${batch.index}.json`), 'utf8'));
    assert(journal.units.every(unit => unit.status === 'completed'));
    assert.equal(batch.result.shots.length, 6);
  }
}));
