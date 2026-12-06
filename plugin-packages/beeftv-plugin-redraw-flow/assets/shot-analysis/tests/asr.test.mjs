import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { planAsrAudio, parseAsr } from '../scripts/audio-recognition.mjs';
import { recognizeSampled, recoverSampledResponses } from '../scripts/sampled.mjs';
import { requestUnit, sendSampledRequest, recognitionTimeoutMs } from '../scripts/sampled-request.mjs';
import { mergeResults, renderResult } from '../scripts/result.mjs';

const signal = new AbortController().signal;
const voice = { protocol: 'openai-asr', modelKey: 'toonflow-text-speech::fixture-asr', language: 'zh' };
const transcript = '达到三米就够了，还差七层。今天把原木收齐，明天大框就能彻底封顶。灯塔人的速度这么快吗？';
const envelope = content => JSON.stringify({ model: 'fixture', choices: [{ finish_reason: 'stop', message: { content } }] });

test('five-minute ASR plans cover the whole audio exactly once, prefer quiet gaps and preserve actual repeated words', () => {
  const units = planAsrAudio(0, 300.125, 30, [{ start: 27.3, end: 27.9 }, { start: 57.7, end: 58.1 }]);
  assert.equal(units[0].end, 27.6);
  assert.equal(units.at(-1).end, 300.125);
  assert(units.every((unit, index) => unit.clipStart === unit.start && unit.clipEnd === unit.end
    && unit.end > unit.start && unit.end - unit.start <= 30.000001 && (!index || unit.start === units[index - 1].end)));
  const batches = units.map((unit, index) => ({ ...unit, index: index + 1, status: 'completed', result: {
    recognition_method: 'sampled_asr', uncertainties: [], shots: [], utterances: parseAsr('继续努力。', unit).utterances,
  } }));
  const result = mergeResults({ duration: 300.125, shots: [] }, batches);
  assert.equal(result.utterances.length, units.length, 'real repetitions in disjoint audio are never deduplicated');
  assert(result.utterances.every(unit => unit.timing === 'segment'));
});

test('ASR uses its separate configured provider and audio-only protocol; visual JSON stays on the selected model', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shot-asr-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const received = [];
  const server = createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    const body = JSON.parse(text); received.push({ url: req.url, auth: req.headers.authorization, body });
    res.setHeader('Content-Type', 'application/json');
    res.end(envelope(req.url.startsWith('/speech/') ? transcript : JSON.stringify({ visual_access: true,
      frames: [{ id: 'F1', visual: '少年右手持刀，抬起右前臂，袖口横过鼻口。', screen_text: '无', people: [], scenes: [], props: [], uncertainties: [] }] })));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const providerSettings = join(dir, 'settings.json');
  await writeFile(providerSettings, JSON.stringify({ settings: { customProviders: [
    { id: 'speech', apiUrl: url + '/speech', apiKey: 'speech-key' },
    { id: 'visual', apiUrl: url + '/visual', apiKey: 'visual-key' },
  ] } }));
  const batch = { index: 1, start: 0, end: 13.056, clipStart: 0, shots: [{ index: 1, start: 0, end: 13.056 }] };
  const config = { recognitionMethod: 'sampled_asr', providerSettings, providerId: 'visual', model: 'selected-visual',
    audioRecognition: voice, audioConnection: { providerId: 'speech', model: 'fixture-asr' }, concurrency: 5,
    manifest: { duration: 13.056, sampledFrames: [{ id: 'F1', shotIndex: 1, time: 4.5 }] } };
  const overrides = { media: async unit => unit.kind === 'audio'
    ? [{ type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,UklGRg==' } }]
    : [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9g=' } }] };
  await recognizeSampled(config, dir, batch, signal, overrides);
  batch.status = 'completed';
  assert.equal(received.length, 2);
  const audio = received[0], visual = received[1];
  assert.equal(audio.auth, 'Bearer speech-key'); assert.equal(audio.body.model, 'fixture-asr');
  assert.equal(audio.body.messages[0].content.length, 1); assert.equal(audio.body.messages[0].content[0].type, 'input_audio');
  for (const field of ['response_format', 'max_tokens', 'thinking']) assert.equal(audio.body[field], undefined);
  assert.deepEqual(audio.body.asr_options, { language: 'zh' });
  assert.equal(visual.auth, 'Bearer visual-key'); assert.equal(visual.body.model, 'selected-visual');
  assert(!visual.body.messages[0].content.some(item => item.type === 'input_audio'));
  const result = mergeResults({ duration: 13.056, shots: batch.shots }, [batch]);
  const text = renderResult(result);
  assert.equal(result.utterances[0].text, transcript);
  assert.equal(result.utterances[0].timing, 'segment');
  assert.equal(text.split(transcript).length - 1, 1, 'whole-block dialogue appears once, not in every shot');
  assert.match(text, /未逐句对齐/); assert.match(text, /未分析音乐/);
  assert(!text.includes('1 句识别对白'));
  await recognizeSampled(config, dir, batch, signal, overrides);
  assert.equal(received.length, 2, 'resume never resubmits successful requests');
  const saved = JSON.parse(await readFile(join(dir, 'sampled-1.json'), 'utf8'));
  saved.units[0].status = 'uncertain'; delete saved.units[0].result;
  await writeFile(join(dir, 'sampled-1.json'), JSON.stringify(saved));
  batch.status = 'uncertain'; await recoverSampledResponses(dir, [batch]);
  assert.equal(batch.status, 'completed'); assert.equal(received.length, 2);
  assert.equal(batch.result.utterances[0].text, transcript);
});

test('request waits past a shorter caller window and a genuine timeout retains its unknown receipt', async t => {
  assert.equal(recognitionTimeoutMs, 5 * 60 * 1000);
  const dir = await mkdtemp(join(tmpdir(), 'shot-asr-timeout-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* read submitted audio */ }
    await new Promise(resolve => setTimeout(resolve, 80));
    if (!res.destroyed) res.end(envelope(transcript));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const providerSettings = join(dir, 'settings.json');
  await writeFile(providerSettings, JSON.stringify({ settings: { customProviders: [{ id: 'speech',
    apiUrl: 'http://127.0.0.1:' + server.address().port, apiKey: 'private' }] } }));
  const config = { providerSettings, providerId: 'speech', model: 'fixture-asr', requestProtocol: 'openai-asr', audioRecognition: voice };
  const media = [{ type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,UklGRg==' } }];
  const unit = { id: 'a1', protocol: 'openai-asr', kind: 'audio', clipStart: 0, clipEnd: 13.056 };
  await requestUnit(config, dir, unit, '', media, signal, sendSampledRequest, async () => {});
  assert.equal(unit.status, 'completed');
  await assert.rejects(requestUnit({ ...config, requestTimeoutMs: 20 }, dir, unit, '', media, signal, sendSampledRequest, async () => {}), /回执未知/);
  assert.equal(unit.status, 'uncertain');
  assert(!JSON.stringify(unit.diagnostic).includes('private'));
});
