import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '../../beeftv-plugin-redraw-flow/runtime.mjs';
import { runtimeForCanvas } from '../runtime.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';

export const settings = { style: '水墨动画', ratio: '9:16', transition: '换机位硬切', characterBoard: '四格', sceneLayout: 'C+', interaction: 'full' };
export const topics = { topics: [{ id: 'T01', title: '归家重逢', summary: '失散的人物回到故乡，发现旧日误会', route: 'original', sources: [],
  facts: [], inferences: ['重逢可形成情绪转折'], unknowns: ['材料未提供实时热度证据'] }] };
export const assets = { assets: [
  { id: 'C01', kind: 'character', name: '小明', role: '小明', prompt: '小明，固定人脸，水墨动画人物图', dependsOn: [] },
  { id: 'E01', kind: 'scene', name: '门口', prompt: '门口五视图', dependsOn: [] },
] };
export const shots = { shots: [
  { id: 'S01', text: '小明抬头说：\n“我回来了。”\n声音：门响。', dialogue: ['我回来了。'], seconds: 3, assetIds: ['C01','E01'] },
  { id: 'S02', text: '小明向门口走去。', dialogue: [], seconds: 2, assetIds: ['C01','E01'] },
] };
export const feed = { units: [{ id: 'U01', shotIds: ['S01','S02'], seconds: 5,
  prompt: '【画幅风格】9:16\n' + shots.shots.map(s => s.text).join('\n'), assetIds: ['C01','E01'], voiceRoles: ['小明'] }] };
export const adaptation = { report: '原片为水墨动画，小明回家说：“我回来了。”可迁移重逢钩子和情绪转折；新故事重新开发人物和文案，不沿用原片台词。',
  adaptation: { style: '水墨动画，淡墨留白', transition: '按原片逐段衔接，001镜后硬切', characterBoard: '四格', sceneLayout: 'C+' },
  evidence: [{ shotIndex: 1, observation: '00:00—00:05，小明回家，水墨淡彩画面' }] };

export async function fixture(t, mode = 'original', options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'laoli-workflow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const skill = join(root, 'skill'), analysis = join(root, 'analysis');
  await mkdir(join(skill, 'scripts'), { recursive: true }); await mkdir(join(analysis, 'references'), { recursive: true });
  await mkdir(join(analysis, 'scripts'), { recursive: true });
  await writeFile(join(analysis, 'references/recognition-rules.md'), '完整原声、台词及时间码，忠于当前视频');
  await writeFile(join(analysis, 'scripts/capability.mjs'), "export const executeCapability = (task, config, client) => client.call('test.recognition', task);");
  await writeFile(join(skill,'scripts/canvas-state.mjs'), `import {readFile,writeFile} from 'node:fs/promises';
    export const atomicJSON=(path,data)=>writeFile(path,JSON.stringify(data));
    export const readJSON=async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return null;}};`);
  await writeFile(join(skill,'scripts/canvas-step.mjs'), 'export const execute=()=>{throw new Error("redraw text runner must not execute")};');
  await writeFile(join(skill,'scripts/canvas-videos.mjs'), `export const fitPropReferences=(ids)=>${options.referenceAssetIds ? JSON.stringify(options.referenceAssetIds) : 'ids'};`);
  await writeFile(join(analysis,'references/runtime.json'), JSON.stringify({ dataDir: root, defaultModelKey: 'existing::recognition' }));
  let doc = { id: 'jcw-' + mode + '-' + 'a'.repeat(32), revision: 1, nodes: [], connections: [] }, sequence = 0;
  const submissions = [], calls = [], tasks = new Map(), recognitions = [], uploads = [];
  const output = stage => ({ topics, assets, storyboard: shots, feed, ...(mode === 'benchmark' ? { recon: adaptation } : {}), qc: { passed: true, issues: [] } }[stage] || `${stage}的完整原文。小明：“我回来了。”`);
  const client = { call: async (tool, input) => {
    calls.push({ tool, input });
    if (tool === 'canvas.get') return { canvas: structuredClone(doc) };
    if (tool === 'model.catalog') return { channels: [{ id: 'test', models: [{ modelKey: 'video', available: true,
      capabilityConfig: { video: { references: { maxImages: 9 }, duration: { min: 1, max: 30, step: 1 }, ...options.videoCapability } } }] }] };
    if (tool === 'test.recognition') {
      const source = doc.nodes.find(n => n.id === input.sourceNodeId), index = recognitions.length + 1;
      recognitions.push({ ...input, storageKey: source.metadata.storageKey });
      if (options.recognition) await options.recognition(input, recognitions);
      const folderId = input.outputFolderId, resultPath = join(root, 'recognition-' + index + '.md');
      await writeFile(resultPath, '## 完整原声记录\n当前原片：' + source.metadata.storageKey + '\n小明：“我回来了。”');
      for (const type of ['text', 'video']) doc.nodes.push({ id: `recognized-${index}-${type}`, type, parentId: folderId,
        metadata: { shotAnalysisExecutionId: 'analysis-' + index, shot: { index: 1 }, content: type === 'text' ? '小明：“我回来了。”' : '/clip.mp4' } });
      doc.revision++;
      return { stage: 'completed', executionId: 'analysis-' + index, resultPath, shotCount: 1, output: { folderId } };
    }
    if (tool === 'business_call') {
      if (input.tool === 'business_get_resources_id') return { resource: { id: input.path.id, ...(options.dimensions || { width: 1080, height: 1920 }) } };
      if (input.tool === 'business_post_resources_uploads') {
        uploads.push({ name: input.body.fileName, operationId: input.operationId });
        return { uploadId: input.body.fileName, chunkSize: 1024, chunkCount: Math.ceil(input.body.size / 1024), received: [] };
      }
      if (input.tool === 'business_put_resources_uploads_id_chunks_index') return {};
      if (input.tool === 'business_post_resources_uploads_id_complete') return { resource: { id: input.path.id, mimeType: 'video/mp4' } };
    }
    if (tool === 'canvas.document.commit') {
      await options.beforeCommit?.(doc, input);
      if (doc.revision !== input.expectedRevision) throw new Error('revision conflict');
      doc = { ...structuredClone(input.document), revision: doc.revision + 1 };
      const binding = workflowBinding(doc), delivery = binding?.controller.metadata?.pluginData?.redrawDelivery;
      if (delivery?.status === 'waiting') delivery.status = 'succeeded', delivery.savedPath = 'test-export.mp4';
      return { revision: doc.revision };
    }
    if (tool === 'canvas.generation.propose') return { proposalId: 'proposal-' + ++sequence, source: { canvasRevision: doc.revision, modelConfigRevision: 1 } };
    if (tool === 'canvas.generation.submit' || tool === 'canvas.generation.regenerate') {
      const existing = submissions.find(s => s.operationId === input.operationId);
      if (existing) return { taskIds: [existing.taskId] };
      const id = input.nodeIds[0], node = doc.nodes.find(n => n.id === id), taskId = 'task-' + ++sequence;
      const receipt = { ...input, taskId, nodeId: id, stage: node.metadata.laoliStage, kind: input.kind,
        executionId: workflowBinding(doc).controller.metadata.redrawWorkflow.executionId,
        model: node.metadata.model, references: [...(node.metadata.referenceNodeIds || [])],
        prompt: node.metadata.composerContent,
        inputs: doc.connections.filter(e => e.toNodeId === id).map(e => structuredClone(doc.nodes.find(n => n.id === e.fromNodeId))) };
      submissions.push(receipt); tasks.set(taskId, receipt);
      node.metadata = { ...node.metadata, taskId, taskStatus: 'running', status: 'loading', taskOutcome: { phase: 'running' } }; doc.revision++;
      if (options.loseSubmitOnce && submissions.length === 1) throw new Error('lost submission response');
      return { taskIds: [taskId] };
    }
    if (tool === 'task.wait') {
      const record = tasks.get(input.taskId);
      const injected = await options.result?.(record, submissions);
      const node = doc.nodes.find(n => n.id === record.nodeId);
      if (injected?.failed) {
        node.metadata.taskOutcome = { phase: 'failed', regenerate: 'allowed' }; node.metadata.status = 'error'; node.metadata.taskStatus = 'failed';
        return { failed: true, tasks: [{ taskId: input.taskId, outcome: node.metadata.taskOutcome, error: 'temporary failure' }] };
      }
      const value = injected?.content ?? output(record.stage);
      node.metadata = { ...node.metadata, status: 'success', taskStatus: 'succeeded', taskOutcome: { phase: 'ready', regenerate: 'allowed' },
        content: record.kind === 'text' ? typeof value === 'string' ? value : JSON.stringify(value, null, 2) : `/api/resources/${input.taskId}/file`,
        ...(record.kind !== 'text' ? { storageKey: 'resource:' + input.taskId } : {}) }; doc.revision++;
      return { completed: true, bound: true, tasks: [{ taskId: input.taskId, outcome: node.metadata.taskOutcome }] };
    }
    throw new Error('unexpected tool ' + tool);
  } };
  const boot = { dataDir: root, request: { canvasId: doc.id, action: 'load', value: { mode, models: { text: 'test::text', image: 'test::image', video: 'test::video' } } },
    skills: { 'manju-hit-redraw': skill, 'ability-shot-analysis': analysis } };
  const runtime = await runtimeForCanvas(await createRuntime(boot, client));
  runtime.delay = async () => runtime.checkStopped();
  await runtime.load(await runtime.read());
  if (mode === 'benchmark' && !options.emptySource) Object.assign(workflowBinding(doc).stages.sourceVideo.metadata, { storageKey: 'resource:source-a', content: '/api/resources/source-a/file' });
  return { runtime, submissions, calls, recognitions, uploads, root, get: () => structuredClone(doc), edit: operation => { operation(doc); doc.revision++; },
    configure: (kind, value) => runtime.configure(structuredClone(doc), kind, value) };
}
