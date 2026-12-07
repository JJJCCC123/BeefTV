import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { serialExecutor, hash } from '../../shared.mjs';
import { h3Connection, createAppH3 } from '../../runtime-h3.mjs';

export async function h3Port(t) {
  const root = await mkdtemp(join(tmpdir(), 'redraw-h3-port-'));
  const skill = join(root, 'skill'), jobs = join(root, 'flows');
  const items = [], events = [], transports = [], runtimes = [];
  let dispatching = false, loseReceipt = false, failNew = false, limit = 3, outside = 0;
  let clientRunning = true, portAlive = true, apiAvailable = true, clock = Date.now();
  const dispatch = () => {
    if (!dispatching) return;
    let occupied = outside + items.filter(item => item.status === 'running').length;
    for (const item of items.filter(item => item.status === 'pending')) {
      if (occupied >= limit) break;
      item.status = 'running'; item.taskId = 'task-' + item.queueId; occupied++;
    }
  };
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/api/status') {
      events.push('status-api');
      if (!apiAvailable) { response.writeHead(503); response.end(); return; }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ dispatching, concurrencyLimit: limit,
        occupied: outside + items.filter(item => item.status === 'running').length, items }));
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const { command, args } = JSON.parse(body);
    events.push(command);
    let reply;
    if (command === 'status') reply = { clientRunning, portAlive };
    else if (command === 'launch') { clientRunning = true; portAlive = true; reply = {}; }
    else if (command === 'workflows') reply = { workflows: [{ name: 'test-workflow', configurableItems: {
      prompt: { kind: 'text', required: true }, duration: { kind: 'number', min: 3, max: 15 },
      image_1: { kind: 'file', type: 'image' },
      audio_1: { kind: 'file', type: 'audio' },
    } }] };
    else if (command === 'queue') reply = { dispatching, concurrencyLimit: limit,
      occupied: outside + items.filter(item => item.status === 'running').length, items };
    else if (command === 'queue-start') { dispatching = true; dispatch(); reply = {}; }
    else if (command === 'enqueue') {
      const fields = JSON.parse(await readFile(args[args.indexOf('--fields-file') + 1], 'utf8'));
      const files = JSON.parse(await readFile(args[args.indexOf('--files-file') + 1], 'utf8'));
      const item = { queueId: 'q' + (items.length + 1), status: 'pending', fields, files, name: args[args.indexOf('--name') + 1] };
      if (failNew) { item.status = 'failed'; item.taskId = 'failed-' + item.queueId; item.failure = { reason: 'remote_task_failed', stage: 'poll' }; }
      items.push(item); dispatch(); reply = { queueId: item.queueId };
      if (loseReceipt) { loseReceipt = false; response.destroy(); return; }
    } else throw new Error('Unexpected mock CLI command: ' + command);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ok: true, ...reply }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(skill, 'scripts'), { recursive: true });
  await mkdir(join(root, 'resources'));
  await writeFile(join(root, 'resources/face.png'), 'mock reference image');
  await writeFile(join(root, 'resources/voice.wav'), 'mock reference voice');
  await writeFile(join(skill, 'scripts/canvas-state.mjs'), `
    import {readFile,writeFile} from 'node:fs/promises';
    export const readJSON=async file=>{try{return JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return null;}};
    export const atomicJSON=async(file,value)=>writeFile(file,JSON.stringify(value));
  `);
  const url = 'http://127.0.0.1:' + server.address().port;
  const cli = join(root, 'mock-cli.mjs');
  await writeFile(cli, `
    const response=await fetch(${JSON.stringify(url)},{method:'POST',body:JSON.stringify({command:process.argv[2],args:process.argv.slice(3)})});
    if(!response.ok) throw new Error('mock service unavailable');
    process.stdout.write(await response.text());
  `);
  await writeFile(join(skill, 'local-config.json'), JSON.stringify({ nodePath: process.execPath, cliPath: cli,
    exePath: join(root, 'client.exe'), localApiBaseURL: url }));
  const canvas = async name => {
    const executionId = 'run-' + name, directory = join(jobs, hash(name));
    await mkdir(directory, { recursive: true });
    const source = '【镜头1】\n角色A演唱：“保持这句话。”\n【声音与台词】配音指令：中低音男声，语速自然，尾音利落；环境音：轻风；无背景音乐。';
    const prompt = '参考 @[node:face]\n' + source;
    const template = { id: 'template', type: 'video', metadata: { model: 'app-h3::test-workflow', appH3: { audioMode: 'none' } } };
    let doc = { id: name, title: name, revision: 1, connections: [], nodes: [
      { id: 'control', metadata: { redrawWorkflow: { executionId, steps: [{ stage: 'video', nodeId: template.id }, { stage: 'script', nodeId: 'script' }] } } },
      template, { id: 'script', metadata: { content: source } },
      { id: 'face', type: 'image', metadata: { storageKey: 'resource:face', redrawOutput: { executionId } } },
      ...['1','2','3'].map(id => ({ id, title: '分镜' + id, type: 'video', metadata: {
        model: template.metadata.model, prompt, composerContent: prompt, redrawTemplateApplied: { prompt },
        referenceNodeIds: ['face'], videoReferenceOrder: ['face'], redrawOutput: { executionId, stage: 'video' },
        redrawSegment: { index: Number(id), scriptHash: hash(source) },
        videoSegmentPlan: { durationSeconds: 3, outputSeconds: 3, videoLabel: id, referenceNodeIds: ['face'], videoMotionPrompt: source },
      } })),
    ] };
    const imported = [], observed = [];
    const runtime = { boot: { dataDir: root, skills: { 'manju-hit-redraw': skill, 'daju-video': skill } },
      task: { directory }, config: { ffprobe: process.env.REDRAW_TEST_FFPROBE || 'ffprobe' },
      exclusive: serialExecutor(), read: async () => structuredClone(doc), now: () => clock,
      delay: ms => { clock += ms; return delay(Math.min(ms, 20)); },
      checkStopped: () => {},
      commitUnlocked: async (before, next) => { assertRevision(before, doc); doc = { ...structuredClone(next), revision: doc.revision + 1 }; },
      client: { call: async (tool, input) => {
        if (tool !== 'business_call') throw new Error('unexpected business call');
        if (input.tool === 'business_get_resources_id') return { resource: { provider: 'local', objectKey: input.path.id === 'voice' ? 'voice.wav' : 'face.png' } };
        if (input.tool !== 'business_post_resources') throw new Error('unexpected resource operation');
        imported.push(input);
        return { resource: { id: name + '-' + input.filePath.split(/[\\/]/).at(-1), mimeType: 'video/mp4' } };
      } },
    };
    const transport = await h3Connection(runtime); transports.push(transport);
    const adapter = await createAppH3(runtime, template, transport, async queue => observed.push(queue));
    const result = { runtime, adapter, imported, observed, current: () => doc };
    runtimes.push(result);
    return result;
  };
  return { root, items, events, runtimes, canvas,
    loseNextReceipt: () => { loseReceipt = true; },
    failNewItems: () => { failNew = true; },
    occupy: count => { outside = count; },
    capacity: count => { limit = count; },
    connection: status => { clientRunning = status.clientRunning; portAlive = status.portAlive; },
    statusAPI: available => { apiAvailable = available; },
    update: mutate => { mutate(items); dispatch(); for (const transport of transports) transport.queue.invalidate(); },
  };
}

function assertRevision(before, current) {
  if (before.revision !== current.revision) throw new Error('canvas revision conflict');
}
