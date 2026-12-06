import { readFile, stat, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join, isAbsolute, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { audioRoute, resolveModel } from './audio-recognition.mjs';

const exec = promisify(execFile);

export async function resolveInput(task, config, mcp, defaultPrompt) {
  if (task.sourcePath && task.sourceNodeId) throw new Error('sourcePath 与 sourceNodeId 只能指定一个');
  if ((task.sourceNodeId || task.ruleNodeId || task.outputFolderId) && !task.canvasId) throw new Error('画布输入必须指定 canvasId');
  let canvas, source, ruleNode;
  if (task.canvasId) {
    ({ canvas } = await mcp.call('canvas_get', { canvasId: task.canvasId }));
    if (!canvas) throw new Error('未能读取本次画布');
    if (task.ruleNodeId) {
      ruleNode = canvas.nodes.find(n => n.id === task.ruleNodeId);
      if (!ruleNode || ruleNode.type !== 'text') throw new Error('本次规则文本节点不存在');
    }
    if (task.outputFolderId && !canvas.nodes.some(n => n.id === task.outputFolderId && n.type === 'frame')) throw new Error('本次结果文件夹不存在');
  }
  const prompt = task.prompt ?? ruleNode?.metadata?.composerContent ?? ruleNode?.metadata?.prompt ?? defaultPrompt;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 100000) throw new Error('拉片规则必须为非空文本，最多十万字');
  let sourcePath = task.sourcePath, resourceId;
  if (!sourcePath) {
    let sourceNodeId = task.sourceNodeId;
    if (!sourceNodeId && ruleNode) {
      const refs = new Set([...(ruleNode.metadata?.referenceNodeIds ?? []),
        ...canvas.connections.filter(e => e.toNodeId === ruleNode.id).map(e => e.fromNodeId),
        ...[...prompt.matchAll(/@\[node:([^\]]+)\]/g)].map(m => m[1])]);
      const videos = canvas.nodes.filter(n => refs.has(n.id) && n.type === 'video');
      if (videos.length !== 1) throw new Error('请为本次拉片指定唯一原片视频');
      sourceNodeId = videos[0].id;
    }
    source = canvas?.nodes.find(n => n.id === sourceNodeId && n.type === 'video');
    const key = source?.metadata?.storageKey;
    if (!key?.startsWith('resource:')) throw new Error('请指定已上传到当前工作区的原片视频，或提供本地 sourcePath');
    resourceId = key.slice('resource:'.length);
    const value = await mcp.call('business_call', { tool: 'business_get_resources_id', path: { id: resourceId } });
    const resource = value.resource;
    if (resource?.provider !== 'local' || resource.kind !== 'video' || !resource.objectKey) throw new Error('当前原片尚非可读取的本地视频资源');
    const resourceRoot = resolve(config.dataDir, 'resources');
    sourcePath = resolve(resourceRoot, resource.objectKey);
    if (!sourcePath.startsWith(resourceRoot + sep)) throw new Error('原片资源路径不在工作区资源目录内');
  }
  if (!isAbsolute(sourcePath)) throw new Error('sourcePath 必须是本地视频绝对路径');
  if (!(await stat(sourcePath)).isFile()) throw new Error('原片路径不是文件');
  await Promise.all([access(config.ffmpeg), access(config.ffprobe)]);
  const probe = JSON.parse((await exec(config.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', sourcePath], { windowsHide: true, maxBuffer: 2000000 })).stdout);
  if (!probe.streams.some(s => s.codec_type === 'video')) throw new Error('输入文件没有视频画面');
  if (!probe.streams.some(s => s.codec_type === 'audio')) throw new Error('原片没有音轨，不能执行音画联合识别');
  const modelKey = task.model ?? ruleNode?.metadata?.model ?? config.defaultModelKey;
  let settings = {};
  try { settings = JSON.parse(await readFile(config.providerSettings, 'utf8')); }
  catch (e) { if (task.action !== 'local' || e.code !== 'ENOENT') throw e; }
  const provider = settings.settings?.customProviders?.find(p => modelKey?.startsWith('toonflow-text-' + p.id + '::'));
  const model = provider ? modelKey.slice(('toonflow-text-' + provider.id + '::').length) : '';
  if (task.action !== 'local' && (!provider?.apiUrl || !provider.apiKey || !model)) throw new Error('所选音画识别模型连接不完整，请检查现有渠道配置');
  const sourceHash = createHash('sha256').update(await readFile(sourcePath)).digest('hex');
  // Published task identity wins over upgraded defaults. Resume its original
  // journals, including successful or unknown paid requests, after a restart.
  const recordedDirectory = task.taskDirectory ?? ruleNode?.metadata?.shotAnalysisState?.taskDirectory;
  let recorded;
  if (recordedDirectory) {
    try { recorded = JSON.parse(await readFile(join(recordedDirectory, 'execution.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const matches = recorded?.sourceHash === sourceHash && recorded?.modelKey === modelKey && recorded?.prompt === prompt.trim();
    if (task.taskDirectory && !matches) throw new Error('原拉片任务与当前原片、规则或模型不一致，请使用原输入继续取回');
    if (!matches) recorded = undefined;
  }
  const recognitionMethod = recorded?.recognitionMethod ?? (recorded ? undefined : config.recognitionMethod);
  const audioRecognition = recorded?.audioRecognition ?? config.audioRecognition;
  let audioConnection = recorded?.audioConnection;
  if (recognitionMethod === 'sampled_asr' && !['local', 'publish', 'status'].includes(task.action)) {
    const selected = resolveModel(settings, audioRoute({ audioRecognition }).modelKey);
    audioConnection = { providerId: selected.provider.id, model: selected.model };
  }
  const executionId = createHash('sha256').update(JSON.stringify({ version: 1, sourceHash, prompt: prompt.trim(), modelKey,
    threshold: config.threshold, minSceneSeconds: config.minSceneSeconds, targetSeconds: config.targetSeconds, contextSeconds: config.contextSeconds,
    ...(config.recognitionMethod === 'sampled_asr' ? { method: config.recognitionMethod, audioRecognition: config.audioRecognition,
      framesPerRequest: config.framesPerRequest, audioSeconds: config.audioSeconds } : {}) })).digest('hex');
  const dir = join(resolve(task.outputDirectory ?? config.runRoot), 'task-' + executionId.slice(0, 24));
  return { executionId: recorded?.executionId ?? executionId, dir: recorded ? resolve(recordedDirectory) : dir,
    prompt: prompt.trim(), modelKey, providerId: provider?.id, model, recognitionMethod, audioRecognition, audioConnection, sourcePath, sourceHash,
    canvasId: task.canvasId, sourceNodeId: source?.id, sourceResourceId: resourceId, ruleNodeId: ruleNode?.id,
    outputFolderId: task.outputFolderId, duration: Number(probe.format.duration) };
}
