import { readFile, writeFile, cp } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const recognitionDefaults = Object.freeze({ targetSeconds: 60, contextSeconds: 2, concurrency: 5,
  recognitionMethod: 'sampled_asr', framesPerRequest: 8, audioSeconds: 30, audioContextSeconds: 4 });

export const recognitionDescription = `逐秒画面与独立原声识别

按原片真实时间逐秒取帧，每个短镜至少一帧；当前所选模型负责画面，已配置的专用语音模型负责完整台词，五路并发。保留人物、场景、道具、画面文字及相邻帧的动作和反应变化，也记录背景物件的实际变化。听写按真实音频片段记录，没有逐句时间或声音归属时如实说明；理解与错词校正交给下一步内容还原。

单帧无法确认的运镜、转场和中间动作，以及听不清或身份未确认的内容保留待复核。全部图片和原声完成后，逐镜底稿回填本节点，带原声视频和对应文本写入右侧结果文件夹。

当前状态：待识别。`;

export function recognitionPrompt(rules, sourceNodeId) {
  return `完整执行已安装「拉片」技能的原声音画识别规则，画面使用当前所选模型，台词使用已配置的专用语音识别。原片：@[node:${sourceNodeId}]\n本次要求：得到具体画面、动作及完整台词，默认全片覆盖；未返回的声音分析与逐句对齐如实说明。\n\n${rules.trim()}`;
}

// Runtime paths, provider settings and model choices stay in the local skill config.
export async function syncRedrawRecognitionRules(analysisDirectory, templateDirectory) {
  const analysis = resolve(analysisDirectory), template = resolve(templateDirectory);
  if (basename(analysis) !== 'ability-shot-analysis' || basename(template) !== 'manju-initial-canvas') {
    throw new Error('同步目标必须是拉片和初始画布技能源目录');
  }
  const rules = await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/recognition-rules.md', import.meta.url), 'utf8');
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
  const prompt = recognitionPrompt(rules, sources[0].id);
  node.title = '原片识别 · 画面／动作／台词';
  node.metadata.prompt = prompt;
  node.metadata.composerContent = prompt;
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
