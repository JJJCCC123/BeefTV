import { readFile, writeFile, cp } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { recognitionExecutorBinding } from '../plugin-packages/beeftv-plugin-redraw-flow/recognition-executor.mjs';

export const recognitionDefaults = Object.freeze({ targetSeconds: 60, contextSeconds: 2, concurrency: 5,
  recognitionMethod: 'sampled_asr', framesPerRequest: 8, audioSeconds: 30, audioContextSeconds: 4 });

export const recognitionDescription = '整理还原\n\n通读完整听写和镜头材料，整理七部分清单并核对；通过后用同一模型还原小说，核对引号内台词的文字和顺序，忽略标点和拆句。不通过就停止并显示具体差异。';
export const extractionDescription = '原片提取\n\n程序测切点、抽帧；语音识别保留全片原话，看图模型记录每镜画面及两类字幕。只留原始材料，不判断说话人、不删除内容。';

// Runtime paths, provider settings and model choices stay in the local skill config.
export async function syncRedrawRecognitionRules(analysisDirectory, templateDirectory, runtimeDirectory) {
  const analysis = resolve(analysisDirectory), template = resolve(templateDirectory);
  if (basename(analysis) !== 'ability-shot-analysis' || basename(template) !== 'manju-initial-canvas') {
    throw new Error('同步目标必须是拉片和初始画布技能源目录');
  }
  if (runtimeDirectory && basename(resolve(runtimeDirectory)) !== 'manju-hit-redraw') throw new Error('流程技能同步目标无效');
  const rules = await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/recognition-rules.md', import.meta.url), 'utf8');
  const prompt = await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/organization-prompt.txt', import.meta.url), 'utf8');
  const extractionPrompt = await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/extraction-prompt.txt', import.meta.url), 'utf8');
  const configFile = join(analysis, 'references/runtime.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  const blueprintFile = join(template, 'assets/blueprint.json');
  const blueprint = JSON.parse(await readFile(blueprintFile, 'utf8'));
  const controller = blueprint.nodes.find(node => node.metadata?.redrawWorkflow);
  const step = controller?.metadata.redrawWorkflow.steps.find(step => step.stage === 'recognition');
  const node = step ? blueprint.nodes.find(node => node.id === step.nodeId) : controller;
  let extraction = blueprint.nodes.find(item => item.id === controller?.metadata.redrawWorkflow.steps.find(s => s.stage === 'extraction')?.nodeId);
  const sources = blueprint.nodes.filter(item => item.type === 'video'
    && blueprint.connections.some(edge => edge.fromNodeId === item.id && [node?.id, extraction?.id].includes(edge.toNodeId)));
  if (!node?.metadata || sources.length !== 1) throw new Error('模板缺少唯一的原片与识别节点');
  if (!extraction) {
    extraction = { id: node.id + '-extraction', type: 'text', title: '原片提取 · 听写／镜头原始材料',
      position: { x: (node.position?.x || 0) - 840, y: node.position?.y || 0 }, width: 760, height: 640,
      metadata: { model: config.defaultModelKey || node.metadata.model } };
    blueprint.nodes.push(extraction);
    const steps = controller.metadata.redrawWorkflow.steps;
    steps.splice(Math.max(0, steps.findIndex(s => s.stage === 'recognition')), 0, { stage: 'extraction', nodeId: extraction.id });
  }
  Object.assign(extraction.metadata, { prompt: extractionPrompt, composerContent: extractionPrompt, content: extractionDescription,
    referenceNodeIds: [sources[0].id], generationExecutor: { ...recognitionExecutorBinding, id: 'extraction' } });
  blueprint.connections = blueprint.connections.filter(e => !(e.fromNodeId === sources[0].id && e.toNodeId === node.id));
  for (const [fromNodeId, toNodeId] of [[sources[0].id, extraction.id], [extraction.id, node.id]]) {
    if (!blueprint.connections.some(e => e.fromNodeId === fromNodeId && e.toNodeId === toNodeId)) blueprint.connections.push({
      id: `initial-extraction-${fromNodeId}-${toNodeId}`, fromNodeId, toNodeId });
  }
  node.title = '整理还原 · 提取清单／小说';
  node.metadata.prompt = prompt;
  node.metadata.composerContent = prompt;
  node.metadata.model = config.defaultModelKey || node.metadata.model;
  node.metadata.referenceNodeIds = [extraction.id];
  node.metadata.content = recognitionDescription;
  node.metadata.generationExecutor = { ...recognitionExecutorBinding };
  for (const folder of blueprint.nodes.filter(item => item.type === 'frame'
    && blueprint.connections.some(edge => edge.fromNodeId === node.id && edge.toNodeId === item.id))) {
    folder.title = '原片识别结果 · 待识别';
  }
  await writeFile(join(analysis, 'references/recognition-rules.md'), rules);
  const source = new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/shot-analysis/', import.meta.url);
  for (const entry of ['scripts', 'SKILL.md', 'references/execution.md', 'references/redraw-handoff.md']) {
    await cp(new URL(entry, source), join(analysis, entry), { recursive: true });
  }
  await writeFile(configFile, JSON.stringify({ ...config, ...recognitionDefaults }, null, 2) + '\n');
  await writeFile(blueprintFile, JSON.stringify(blueprint, null, 2) + '\n');
  if (runtimeDirectory) {
    const directory = resolve(runtimeDirectory), skillFile = join(directory, 'SKILL.md');
    const guide = await readFile(skillFile, 'utf8');
    const paragraph = '固定画布的原片提取与整理还原按 [提取整理交接](references/extraction-organization.md) 执行：原片提取保存完整 ASR 与实测镜头静帧，整理还原用同一节点模型分两次生成清单和小说；程序核对不通过就停止，不自动修稿。后续保留七部分清单合同。独立拉片运行器不作为固定模式备用入口。';
    const updated = guide.replace(/^拉片仍走原切片识别运行器[^\r\n]*/m, paragraph);
    if (updated === guide && !guide.includes('[提取整理交接](references/extraction-organization.md)')) throw new Error('流程技能未找到提取交接段，请核对当前版本');
    await cp(new URL('references/redraw-handoff.md', source), join(directory, 'references/extraction-organization.md'));
    if (updated !== guide) await writeFile(skillFile, updated);
  }
  return { synced: true, nodeId: node.id, ...recognitionDefaults };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2] || !process.argv[3]) throw new Error('用法：node scripts/sync-redraw-recognition-rules.mjs <拉片技能目录> <初始画布技能目录> [爆款转绘技能目录]');
  console.log(JSON.stringify(await syncRedrawRecognitionRules(process.argv[2], process.argv[3], process.argv[4])));
}
