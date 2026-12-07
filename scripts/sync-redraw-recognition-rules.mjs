import { readFile, writeFile, cp } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const recognitionDefaults = Object.freeze({ targetSeconds: 60, contextSeconds: 2, concurrency: 5,
  recognitionMethod: 'sampled_asr', framesPerRequest: 8, audioSeconds: 30, audioContextSeconds: 4 });

export const recognitionDescription = `整片直读：原声文案与故事事实

把完整带声原片一次交给所选音画模型，按发声顺序记录谁说了什么，区分现场对白、电话、画外、内心OS和旁白，再按先后记录推动故事的事件。画面、机位和服装不逐帧描述，后续步骤重新设计。

当前状态：待识别。`;

// The redraw recognition node sends exactly this prompt with the whole video.
export const recognitionModelKey = 'toonflow-text-originalMimo::mimo-v2.6-pro';

// Runtime paths, provider settings and model choices stay in the local skill config.
export async function syncRedrawRecognitionRules(analysisDirectory, templateDirectory) {
  const analysis = resolve(analysisDirectory), template = resolve(templateDirectory);
  if (basename(analysis) !== 'ability-shot-analysis' || basename(template) !== 'manju-initial-canvas') {
    throw new Error('同步目标必须是拉片和初始画布技能源目录');
  }
  const rules = await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/recognition-rules.md', import.meta.url), 'utf8');
  const prompt = (await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/recognition-prompt.txt', import.meta.url), 'utf8')).trim();
  const configFile = join(analysis, 'references/runtime.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  const blueprintFile = join(template, 'assets/blueprint.json');
  const blueprint = JSON.parse(await readFile(blueprintFile, 'utf8'));
  const controller = blueprint.nodes.find(node => node.metadata?.redrawWorkflow);
  const step = controller?.metadata.redrawWorkflow.steps.find(step => step.stage === 'recognition');
  const node = step ? blueprint.nodes.find(node => node.id === step.nodeId) : controller;
  const sources = blueprint.nodes.filter(item => item.type === 'video'
    && blueprint.connections.some(edge => edge.fromNodeId === item.id && edge.toNodeId === node?.id));
  if (!node?.metadata || sources.length !== 1) throw new Error('模板缺少唯一的原片与识别节点');
  node.title = '原片识别 · 原声文案／故事事实';
  node.metadata.prompt = prompt;
  node.metadata.composerContent = prompt;
  node.metadata.model = recognitionModelKey;
  node.metadata.content = recognitionDescription;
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
  return { synced: true, nodeId: node.id, ...recognitionDefaults };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2] || !process.argv[3]) throw new Error('用法：node scripts/sync-redraw-recognition-rules.mjs <拉片技能目录> <初始画布技能目录>');
  console.log(JSON.stringify(await syncRedrawRecognitionRules(process.argv[2], process.argv[3])));
}
