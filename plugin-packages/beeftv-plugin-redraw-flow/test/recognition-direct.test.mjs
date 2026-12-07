import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recognizeDirect, parseTranscript, timelineInstruction, transcriptText } from '../recognition-direct.mjs';
import { workflowBinding } from '../model.mjs';
import { retryOperation } from '../retry.mjs';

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

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'redraw-direct-'));
  await mkdir(join(root, 'resources'), { recursive: true });
  await writeFile(join(root, 'resources', 'source.mp4'), 'video-bytes');
  // Plugins see the workspace channel with its key redacted; the key lives in the local provider settings.
  const providerSettings = join(root, 'providers.json');
  await writeFile(providerSettings, JSON.stringify({ settings: { customProviders: [{ id: 'mimo', apiUrl: 'https://upstream.test/v1', apiKey: 'secret-key' }] } }));
  const doc = { id: 'canvas', revision: 1, nodes: [
    { id: 'source', type: 'video', metadata: { storageKey: 'resource:source' } },
    { id: 'recognition', type: 'text', metadata: { prompt, composerContent: prompt, model: 'toonflow-text-mimo::pro', redrawWorkflow: { steps: [] } } },
  ], connections: [{ fromNodeId: 'source', toNodeId: 'recognition' }] };
  const patches = [], channel = { id: 'toonflow-text-mimo', enabled: true, baseUrl: 'https://upstream.test/v1', apiKey: '', models: ['pro'] };
  let fresh = doc;
  const runtime = {
    boot: { dataDir: root }, task: { directory: join(root, 'runs') }, config: { ffmpeg: 'unused', providerSettings },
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
  const fetch = stubFetch(() => new Response(reply(JSON.stringify(transcript))));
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
  globalThis.fetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return handler(calls.length); };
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
  let fetch = stubFetch(() => new Response(reply(JSON.stringify({ ...transcript, speakers: 'broken' }))));
  try { await assert.rejects(recognizeDirect(runtime, doc, workflowBinding(doc)), /人物、原声或事件/); }
  finally { fetch.restore(); }
  const dir = join(runtime.task.directory, 'recognition');
  const [task] = await (await import('node:fs/promises')).readdir(dir);
  await writeFile(join(dir, task, 'response.json'), reply(JSON.stringify(transcript)));
  fetch = stubFetch(() => { throw new Error('must not resubmit'); });
  try {
    const result = await recognizeDirect(runtime, doc, workflowBinding(doc));
    assert.equal(result.utterances, 3);
    assert.equal(fetch.calls.length, 0);
    assert.match(patches.at(-1).find(n => n.id === 'recognition').metadata.content, /## 原声文案/);
  } finally { fetch.restore(); await rm(root, { recursive: true, force: true }); }
});

test('one request publishes the transcript, and a rerun reuses it without paying again', async () => {
  const { root, doc, runtime, patches } = await setup();
  const fetch = stubFetch(() => new Response(reply(JSON.stringify(transcript))));
  try {
    const result = await recognizeDirect(runtime, doc, workflowBinding(doc));
    assert.equal(result.utterances, 3);
    assert.equal(fetch.calls.length, 1);
    assert.equal(fetch.calls[0].url, 'https://upstream.test/v1/chat/completions');
    assert.equal(fetch.calls[0].body.model, 'pro');
    // The authored rule goes out as written; the program's request for source times and shots follows it.
    assert.equal(fetch.calls[0].body.messages[0].content[0].text, prompt + '\n\n' + timelineInstruction);
    assert.match(fetch.calls[0].body.messages[0].content[1].video_url.url, /^data:video\/mp4;base64,/);
    const controller = patches[0].find(n => n.id === 'recognition');
    assert.match(controller.metadata.content, /## 原声文案/);
    assert.equal(controller.metadata.shotAnalysisInput.complete, true);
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

test('content filtering stops at once, while a malformed reply may be retried', async () => {
  const filtered = await setup();
  let fetch = stubFetch(() => new Response(reply('', 'content_filter')));
  try {
    await assert.rejects(recognizeDirect(filtered.runtime, filtered.doc, workflowBinding(filtered.doc)),
      error => error.retryable === false && /内容过滤/.test(error.message));
  } finally { fetch.restore(); await rm(filtered.root, { recursive: true, force: true }); }
  const malformed = await setup();
  fetch = stubFetch(call => new Response(call === 1 ? reply('not json') : reply(JSON.stringify(transcript))));
  try {
    await assert.rejects(recognizeDirect(malformed.runtime, malformed.doc, workflowBinding(malformed.doc)), /完整 JSON/);
    await assert.rejects(recognizeDirect(malformed.runtime, malformed.doc, workflowBinding(malformed.doc)), /完整 JSON/);
    assert.equal(fetch.calls.length, 1);
    await recognizeDirect(malformed.runtime, malformed.doc, workflowBinding(malformed.doc), { attempt: 2 });
    assert.equal(fetch.calls.length, 2);
  } finally { fetch.restore(); await rm(malformed.root, { recursive: true, force: true }); }
});

test('an old sampled rule or a source switched during recognition never publishes', async () => {
  const old = await setup();
  const fetch = stubFetch(() => new Response(reply(JSON.stringify(transcript))));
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
