import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recognizeDirect, parseTranscript, timelineInstruction, transcriptText } from '../recognition-direct.mjs';
import { workflowBinding } from '../model.mjs';
import { retryOperation } from '../retry.mjs';
import { planPieces, mergePieces, heardShare } from '../shot-table.mjs';

const prompt = '整片直读规则 {"utterances":[]}';
const transcript = {
  access: { video: true, audio: true },
  speakers: [{ id: 's1', label: '女孩' }, { id: 's2', label: '小偷' }],
  utterances: [
    { id: 'u1', speakerId: 's1', kind: '内心OS', text: '他是谁，是小偷', uncertainty: '' },
    { id: 'u2', speakerId: 's1', kind: '现场对白', text: '叔叔，你是帮我爸爸来拿文件的吗', uncertainty: '' },
    { id: 'u3', speakerId: 's2', kind: '现场对白', text: '嗯', uncertainty: '语气词可能为"对"' },
  ],
  events: [{ description: '女孩回家发现陌生男子翻抽屉。', utteranceIds: ['u1'] }],
  uncertainties: ['爸爸的称呼待核'],
};
const reply = (content, finish = 'stop') => JSON.stringify({ choices: [{ finish_reason: finish, message: { content } }] });

// One 16-second film with a cut at 8 s: a single piece, so one paid request reads it.
const piece = { ...transcript,
  utterances: transcript.utterances.map((u, i) => ({ ...u, start: i * 3, end: i * 3 + 2 })),
  shots: [{ start: 0, end: 8, framing: '中景', picture: '女孩推门进屋，男子背对她翻抽屉。' }, { start: 8, end: 16, framing: '近景', picture: '男子转身看向女孩。' }] };

async function setup({ duration = 16, cuts = [8], speech = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'redraw-direct-'));
  await mkdir(join(root, 'resources'), { recursive: true });
  await writeFile(join(root, 'resources', 'source.mp4'), 'video-bytes');
  // Plugins see the workspace channel with its key redacted; the key lives in the local provider settings.
  const providerSettings = join(root, 'providers.json');
  await writeFile(providerSettings, JSON.stringify({ settings: { customProviders: [{ id: 'mimo', apiUrl: 'https://upstream.test/v1', apiKey: 'secret-key' },
    { id: 'asr', apiUrl: 'https://speech.test/v1', apiKey: 'speech-key' }] } }));
  const doc = { id: 'canvas', revision: 1, nodes: [
    { id: 'source', type: 'video', metadata: { storageKey: 'resource:source' } },
    { id: 'recognition', type: 'text', metadata: { prompt, composerContent: prompt, model: 'toonflow-text-mimo::pro', redrawWorkflow: { steps: [] } } },
  ], connections: [{ fromNodeId: 'source', toNodeId: 'recognition' }] };
  const patches = [], channel = { id: 'toonflow-text-mimo', enabled: true, baseUrl: 'https://upstream.test/v1', apiKey: '', models: ['pro'] };
  let fresh = doc;
  const clip = async (dir, name) => { await writeFile(join(dir, name), name); return join(dir, name); };
  const runtime = {
    boot: { dataDir: root }, task: { directory: join(root, 'runs') },
    config: { ffmpeg: 'unused', providerSettings, ...(speech ? { audioRecognition: { protocol: 'openai-asr', modelKey: 'toonflow-text-asr::listen' } } : {}) },
    // The film itself is never decoded in tests: the measured cuts and the clips are given.
    recognitionMedia: { measureSource: async () => ({ duration, cuts }), pieceClip: (_, __, dir, p) => clip(dir, 'piece-' + p.index + '.mp4'),
      audioSpans: async () => [{ index: 1, start: 0, end: duration }], audioClip: (_, __, dir, span) => clip(dir, 'audio-' + span.index + '.wav') },
    client: { call: async (tool, input) => {
      assert.equal(tool, 'business_call');
      if (input.tool === 'business_get_resources_id') return { resource: { provider: 'local', objectKey: 'source.mp4' } };
      if (input.tool === 'business_get_workspace_model_config') return { config: { channels: [channel] } };
      throw new Error('unexpected ' + input.tool);
    } },
    read: async () => fresh, patch: async (_, nodes) => { patches.push(nodes); },
  };
  return { root, doc, runtime, patches, channel, setFresh: value => { fresh = value; } };
}

test('a disabled workspace channel stops before any paid request, and an enabled one uses the local key', async () => {
  const { root, doc, runtime, channel } = await setup();
  const fetch = stubFetch(() => new Response(reply(JSON.stringify(piece))));
  const headers = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => { headers.push(init.headers.Authorization); return original(url, init); };
  try {
    channel.enabled = false;
    await assert.rejects(recognizeDirect(runtime, doc, workflowBinding(doc)), /未配置或已停用/);
    assert.equal(fetch.calls.length, 0);
    channel.enabled = true;
    await recognizeDirect(runtime, doc, workflowBinding(doc), { attempt: 2 });
    assert.deepEqual(headers, ['Bearer secret-key']);
  } finally { globalThis.fetch = original; fetch.restore(); await rm(root, { recursive: true, force: true }); }
});

function stubFetch(handler) {
  const original = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init) => { const call = { url, body: JSON.parse(init.body) }; calls.push(call); return handler(calls.length, call); };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('whole-video transcript is validated and formatted as dialogue copy plus story facts', () => {
  const value = parseTranscript('```json\n' + JSON.stringify(transcript) + '\n```');
  const text = transcriptText(value);
  assert.match(text, /## 原声文案\n1\. 女孩（内心OS）：他是谁，是小偷/);
  assert.match(text, /3\. 小偷（现场对白）：嗯\n   \[待核实：语气词可能为"对"\]/);
  assert.match(text, /## 故事事实\n1\. 女孩回家发现陌生男子翻抽屉。/);
  assert.match(text, /## 待核实\n- 爸爸的称呼待核/);
  assert.throws(() => parseTranscript(JSON.stringify({ ...transcript, access: { video: true, audio: false } })), /画面和声音/);
  assert.throws(() => parseTranscript(JSON.stringify({ ...transcript, utterances: [{ id: 'u1', speakerId: 'ghost', text: 'x' }] })), /原声条目/);
  assert.throws(() => parseTranscript(JSON.stringify({ ...transcript, events: [{ description: 'x', utteranceIds: ['u9'] }] })), /事件条目/);
});

test('source times sit under each line and the source shots get their own section, outside the dialogue list', () => {
  const timed = parseTranscript(JSON.stringify({ ...transcript,
    utterances: transcript.utterances.map((u, i) => ({ ...u, start: String(i * 2), end: i * 2 + 1.25 })),
    shots: [{ start: 0, end: 4.04, picture: '女孩推门进屋，男子背对她翻抽屉。' }, { start: '4.04', end: 9, picture: '男子转身看向女孩。' }] }));
  const text = transcriptText(timed);
  assert.match(text, /1\. 女孩（内心OS）：他是谁，是小偷\n   \[原片 0—1\.3 秒\]\n2\./);
  assert.match(text, /3\. 小偷（现场对白）：嗯\n   \[原片 4—5\.3 秒\]\n   \[待核实：/);
  assert.match(text, /## 原片镜头\n1\. 0—4 秒：女孩推门进屋，男子背对她翻抽屉。\n2\. 4—9 秒：男子转身看向女孩。\n\n## 故事事实/);
  assert.throws(() => parseTranscript(JSON.stringify({ ...transcript, shots: [{ start: 3, end: 2, picture: 'x' }] })), /原片镜头/);
  assert.throws(() => parseTranscript(JSON.stringify({ ...transcript, utterances: [{ ...transcript.utterances[0], start: 'soon', end: 2 }] })), /原声时间/);
});

test('described speakers and a literal "null" speaker become plain names and an unconfirmed speaker', () => {
  const value = parseTranscript(JSON.stringify({ ...transcript,
    speakers: [{ id: 's1', label: '女孩（主角，穿蓝白校服的女童）' }, { id: 's2', label: '小偷' }],
    utterances: [...transcript.utterances, { id: 'u4', speakerId: 'null', kind: '电话对白', text: '小诺别怕', uncertainty: '' }] }));
  const text = transcriptText(value);
  assert.match(text, /^## 人物\n- 女孩：主角，穿蓝白校服的女童\n- 小偷\n/);
  assert.match(text, /1\. 女孩（内心OS）：他是谁，是小偷/);
  assert.match(text, /4\. 说话人未确认（电话对白）：小诺别怕/);
});

test('a reply that failed only in parsing is parsed again without another paid request', async () => {
  const { root, doc, runtime, patches } = await setup();
  let fetch = stubFetch(() => new Response(reply(JSON.stringify({ ...piece, speakers: 'broken' }))));
  try { await assert.rejects(recognizeDirect(runtime, doc, workflowBinding(doc)), /人物、原声或事件/); }
  finally { fetch.restore(); }
  const dir = join(runtime.task.directory, 'recognition');
  const [task] = await (await import('node:fs/promises')).readdir(dir);
  await writeFile(join(dir, task, 'piece-1.response.json'), reply(JSON.stringify(piece)));
  fetch = stubFetch(() => { throw new Error('must not resubmit'); });
  try {
    const result = await recognizeDirect(runtime, doc, workflowBinding(doc));
    assert.equal(result.utterances, 3);
    assert.equal(fetch.calls.length, 0);
    assert.match(patches.at(-1).find(n => n.id === 'recognition').metadata.content, /## 原声文案/);
  } finally { fetch.restore(); await rm(root, { recursive: true, force: true }); }
});

test('a short film is read in one request, and a rerun reuses it without paying again', async () => {
  const { root, doc, runtime, patches } = await setup();
  const fetch = stubFetch(() => new Response(reply(JSON.stringify(piece))));
  try {
    const result = await recognizeDirect(runtime, doc, workflowBinding(doc));
    assert.equal(result.utterances, 3);
    assert.equal(fetch.calls.length, 1);
    assert.equal(fetch.calls[0].url, 'https://upstream.test/v1/chat/completions');
    assert.equal(fetch.calls[0].body.model, 'pro');
    // The authored rule goes out as written; the program's own requests follow it, ending with this piece's clock and cuts.
    const text = fetch.calls[0].body.messages[0].content[0].text;
    assert.ok(text.startsWith(prompt + '\n\n' + timelineInstruction + '\n'));
    assert.match(text, /这段视频长 16 秒.*切镜点在第 8 秒/);
    assert.match(fetch.calls[0].body.messages[0].content[1].video_url.url, /^data:video\/mp4;base64,/);
    const controller = patches[0].find(n => n.id === 'recognition');
    assert.match(controller.metadata.content, /## 原声文案/);
    assert.match(controller.metadata.content, /## 原片镜头\n1\. 0—8 秒：【中景】女孩推门进屋，男子背对她翻抽屉。\n2\. 8—16 秒：【近景】男子转身看向女孩。/);
    assert.equal(controller.metadata.shotAnalysisInput.complete, true);
    assert.equal(controller.metadata.shotAnalysisInput.durationSeconds, 16);
    assert.equal(controller.metadata.shotAnalysisState.stage, 'completed');
    assert.equal(controller.metadata.redrawWorkflow.executionId, result.executionId);
    await recognizeDirect(runtime, doc, workflowBinding(doc));
    assert.equal(fetch.calls.length, 1);
  } finally { fetch.restore(); await rm(root, { recursive: true, force: true }); }
});

test('an interrupted request is held as unknown and never resubmitted by retries', async () => {
  const { root, doc, runtime } = await setup();
  const fetch = stubFetch(() => { throw new TypeError('fetch failed'); });
  try {
    const state = {};
    await assert.rejects(retryOperation(attempt => recognizeDirect(runtime, doc, workflowBinding(doc), { attempt }), { state }),
      error => error.retryable === false && error.flowCode === 'recognition-uncertain');
    await assert.rejects(recognizeDirect(runtime, doc, workflowBinding(doc), { attempt: 2 }), /结果不明/);
    assert.equal(fetch.calls.length, 1);
  } finally { fetch.restore(); await rm(root, { recursive: true, force: true }); }
});

test('content filtering stops at once, and an unusable reply is asked for once more with what was wrong', async () => {
  const filtered = await setup();
  let fetch = stubFetch(() => new Response(reply('', 'content_filter')));
  try {
    await assert.rejects(recognizeDirect(filtered.runtime, filtered.doc, workflowBinding(filtered.doc)),
      error => error.retryable === false && /内容过滤/.test(error.message));
    assert.equal(fetch.calls.length, 1);
  } finally { fetch.restore(); await rm(filtered.root, { recursive: true, force: true }); }
  const repaired = await setup();
  // The first reply writes one shot across the measured cut at 8 s.
  fetch = stubFetch(call => new Response(reply(JSON.stringify(call === 1 ? { ...piece, shots: [{ start: 0, end: 16, picture: '两人对话。' }] } : piece))));
  try {
    await recognizeDirect(repaired.runtime, repaired.doc, workflowBinding(repaired.doc));
    assert.equal(fetch.calls.length, 2);
    assert.match(fetch.calls[1].body.messages[0].content[0].text, /上一次返回有这些问题.*第 8 秒/);
  } finally { fetch.restore(); await rm(repaired.root, { recursive: true, force: true }); }
  const malformed = await setup();
  fetch = stubFetch(call => new Response(call <= 2 ? reply('not json') : reply(JSON.stringify(piece))));
  try {
    await assert.rejects(recognizeDirect(malformed.runtime, malformed.doc, workflowBinding(malformed.doc)), /完整 JSON/);
    await assert.rejects(recognizeDirect(malformed.runtime, malformed.doc, workflowBinding(malformed.doc)), /完整 JSON/);
    assert.equal(fetch.calls.length, 2);
    await recognizeDirect(malformed.runtime, malformed.doc, workflowBinding(malformed.doc), { attempt: 2 });
    assert.equal(fetch.calls.length, 3);
  } finally { fetch.restore(); await rm(malformed.root, { recursive: true, force: true }); }
});

test('an old sampled rule or a source switched during recognition never publishes', async () => {
  const old = await setup();
  const fetch = stubFetch(() => new Response(reply(JSON.stringify(piece))));
  try {
    const legacy = structuredClone(old.doc);
    legacy.nodes[1].metadata.composerContent = '完整执行已安装「拉片」技能的原声音画识别规则';
    await assert.rejects(recognizeDirect(old.runtime, legacy, workflowBinding(legacy)), /整片直读/);
    assert.equal(fetch.calls.length, 0);
    const switched = structuredClone(old.doc);
    switched.nodes[0].metadata.storageKey = 'resource:another';
    old.setFresh(switched);
    await assert.rejects(recognizeDirect(old.runtime, old.doc, workflowBinding(old.doc)), /原片已变化/);
    assert.equal(old.patches.length, 0);
  } finally { fetch.restore(); await rm(old.root, { recursive: true, force: true }); }
});

test('pieces end on measured cuts near every half minute, and a film without cuts is still divided', () => {
  assert.deepEqual(planPieces([8, 28, 33, 61.5, 88], 100).map(p => [p.start, p.end]), [[0, 28], [28, 61.5], [61.5, 100]]);
  assert.deepEqual(planPieces([], 70).map(p => [p.start, p.end]), [[0, 30], [30, 70]]);
  assert.deepEqual(planPieces([10], 40).map(p => [p.start, p.end]), [[0, 40]]);
});

test('a long film comes back on one clock with one name per person, and only lines both models heard', async () => {
  const { root, doc, runtime, patches } = await setup({ duration: 62, cuts: [8, 16, 24, 31, 40, 45, 53], speech: true });
  const first = { access: { video: true, audio: true },
    speakers: [{ id: 's1', label: '母亲', look: '七十多岁，花白发髻' }, { id: 's2', label: '儿子', look: '络腮胡，灰短袖' }],
    utterances: [{ id: 'u1', speakerId: 's1', kind: '现场对白', text: '护我痴儿一世周全', start: 4, end: 6.5 },
      { id: 'u2', speakerId: 's2', kind: '现场对白', text: '妈你要去哪啊', start: 9, end: 11 }],
    shots: [{ start: 0, end: 8, framing: '特写', picture: '母亲合十仰望。' }, { start: 8.1, end: 16, framing: '中景', picture: '儿子冲进来。' },
      { start: 16, end: 24, framing: '中景', picture: '母亲拿起披风。' }, { start: 24, end: 31, framing: '近景', picture: '儿子戴上金冠大笑。' }],
    captions: [{ start: 4, end: 6, text: '护我痴儿一世周全' }, { start: 20, end: 24, text: '每天靠甩上几棍' }],
    events: [{ description: '母亲求大圣保佑儿子。', utteranceIds: ['u1'] }] };
  const second = { access: { video: true, audio: true },
    speakers: [{ id: 'c2', label: '儿子' }, { id: 'n1', label: '唱歌的女声' }, { id: 'n2', label: '消防员', look: '红头盔' }],
    utterances: [{ id: 'u1', speakerId: 'c2', kind: '现场对白', text: '我妈还在里面', start: 2, end: 4 },
      { id: 'u2', speakerId: 'n2', kind: '画外对白', text: '把东西藏在那个山洞里面千万别被发现', start: 16, end: 20 },
      { id: 'u3', speakerId: 'n1', kind: '画外对白', text: '我命由我不由天', start: 22, end: 28 }],
    shots: [{ start: 0, end: 31, framing: '全景', picture: '他冲向着火的楼。' }], captions: [],
    events: [{ description: '儿子冲进火场。', utteranceIds: ['u1', 'u2'] }] };
  const fetch = stubFetch((_, call) => new Response(reply(call.body.asr_options ? '护我赤儿一世周全。妈，你要去哪啊？我妈还在里面！我命由我不由天。'
    : JSON.stringify(call.body.messages[0].content[0].text.includes('第 1 段') ? first : second))));
  try {
    await recognizeDirect(runtime, doc, workflowBinding(doc));
    const speech = fetch.calls.filter(call => call.body.asr_options), film = fetch.calls.filter(call => !call.body.asr_options);
    assert.equal(speech.length, 1);
    assert.equal(speech[0].url, 'https://speech.test/v1/chat/completions');
    // The second piece is sent with its own clock, its own cuts, and the people the first piece named. Its one
    // shot ran across three measured cuts, so it is asked about once more.
    assert.equal(film.length, 3);
    assert.match(film[1].body.messages[0].content[0].text, /这段视频长 31 秒，是整部片子的第 2 段.*切镜点在第 9、14、22 秒.*c1 母亲（七十多岁，花白发髻）；c2 儿子（络腮胡，灰短袖）/);
    const content = patches.at(-1).find(n => n.id === 'recognition').metadata.content;
    assert.match(content, /^## 人物\n- 母亲：七十多岁，花白发髻\n- 儿子：络腮胡，灰短袖\n- 消防员：红头盔\n\n/);
    assert.match(content, /3\. 儿子（现场对白）：我妈还在里面\n   \[原片 33—35 秒\]/);
    assert.doesNotMatch(content.split('## 待核实')[0], /山洞/);
    assert.match(content, /## 待核实\n- 已删除语音模型没有听到的台词：47 秒「把东西藏在那个山洞里面千万别被发现」/);
    assert.match(content, /## 背景歌曲\n1\. 53—59 秒：我命由我不由天/);
    // The subtitle of a spoken line is not narration; a measured cut the model wrote across still divides the shot.
    assert.match(content, /## 画面旁白字\n1\. 20—24 秒：每天靠甩上几棍\n\n/);
    assert.match(content, /2\. 8—16 秒：【中景】儿子冲进来。\n[\s\S]*5\. 31—40 秒：【全景】他冲向着火的楼。\n6\. 40—45 秒：【全景】（切镜，画面接上一条）他冲向着火的楼。\n[\s\S]*8\. 53—62 秒：/);
    assert.match(content, /## 故事事实\n1\. 母亲求大圣保佑儿子。\n2\. 儿子冲进火场。/);
  } finally { fetch.restore(); await rm(root, { recursive: true, force: true }); }
});

test('a misheard word still counts as heard, an invented sentence does not, and a very short line is not judged', () => {
  assert.ok(heardShare('护我痴儿一世周全', '护我赤儿一世周全') > 0.6);
  assert.ok(heardShare('把东西藏在那个山洞里面', '护我赤儿一世周全，恐我走后无人照看') < 0.2);
  assert.equal(heardShare('圆圆', ''), 1);
  const table = mergePieces([{ piece: { index: 1, start: 0, end: 10 }, value: { speakers: [{ id: 's1', label: '母亲' }],
    utterances: [{ id: 'u1', speakerId: 's1', kind: '现场对白', text: '妈哪都不去', start: 1, end: 3 }], shots: [], events: [] } }], { cuts: [] });
  assert.equal(table.utterances.length, 1);
  assert.match(table.uncertainties.join(''), /未经第二个模型核对/);
});

test('people go by name in the shot text, one person keeps one entry, and two lines never overlap', () => {
  const table = mergePieces([
    { piece: { index: 1, start: 0, end: 10 }, value: { speakers: [{ id: 's1', label: '母亲', look: '花白发髻' }],
      utterances: [{ id: 'u1', speakerId: 's1', kind: '现场对白', text: '来，穿上大圣的衣服', start: 1, end: 6 },
        { id: 'u2', speakerId: 's1', kind: '现场对白', text: '穿上就没人敢欺负你了', start: 4, end: 8 }],
      shots: [{ start: 0, end: 10, framing: '中景', picture: '中景，母亲拿起披风。' }], events: [] } },
    { piece: { index: 2, start: 10, end: 20 }, value: { speakers: [{ id: 'c1', label: '母亲' }, { id: 'n1', label: '消防员' }, { id: 'n2', label: '母亲（女声）' }],
      utterances: [{ id: 'u1', speakerId: 'n2', kind: '画外对白', text: '妈妈永远爱你', start: 2, end: 4 }],
      shots: [{ start: 0, end: 10, framing: '全景', picture: '消防员（n1）拉住母亲（c1），n1 回头喊话。' }],
      events: [{ description: '消防员（n1）拦住母亲。', utteranceIds: [] }] } }], { cuts: [] });
  assert.deepEqual(table.speakers.map(person => person.label), ['母亲', '消防员']);
  assert.deepEqual(table.utterances.map(line => [line.speakerId, line.start, line.end]), [['c1', 1, 4], ['c1', 4, 8], ['c1', 12, 14]]);
  assert.deepEqual(table.shots.map(shot => shot.picture), ['母亲拿起披风。', '消防员拉住母亲，消防员 回头喊话。']);
  assert.equal(table.events[0].description, '消防员拦住母亲。');
});
