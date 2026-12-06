import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { configureStoryRewrite } from '../plugin-packages/beeftv-plugin-redraw-flow/story-routing.mjs';
import { workflowBinding } from '../plugin-packages/beeftv-plugin-redraw-flow/model.mjs';

export const rewriteDescription = '故事改写\n\n独立读取完整还原稿，保留主要人物群组、核心处境、主线与结尾，允许重组场内情节，增写行动、选择和对白，增强人物冲突与回应。自然交代背景、年龄层和已知关系，环境融入事件，分清开口对白、内心OS与心理叙述，交付完整改编小说。\n\n开启时剧本与三类资产统一读取改写稿；关闭时跳过本节点、直接使用还原稿。已有正文和任务保留。';

export async function syncRedrawRewriteRules(templateDirectory, runtimeDirectory) {
  const template = resolve(templateDirectory);
  if (basename(template) !== 'manju-initial-canvas') throw new Error('同步目标必须是初始画布技能目录');
  const file = join(template, 'assets/blueprint.json');
  let blueprint = JSON.parse(await readFile(file, 'utf8'));
  const rules = await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/rewrite-prompt.txt', import.meta.url), 'utf8');
  const binding = workflowBinding(blueprint), restoration = binding?.stages.restoration;
  if (!restoration || !binding.stages.script) throw new Error('模板缺少内容还原或剧本节点');
  let rewrite = binding.stages.rewrite;
  if (!rewrite) {
    const x = binding.stages.script.position.x;
    for (const node of [...blueprint.nodes, ...(blueprint.optionalNodes || [])]) if (node.position.x >= x) node.position.x += 860;
    rewrite = { id: 'initial-redraw-rewrite', type: 'text', title: '故事改写',
      position: { x, y: restoration.position.y }, width: restoration.width, height: restoration.height,
      metadata: { fontSize: restoration.metadata.fontSize, manualSize: true, model: restoration.metadata.model, status: 'idle' } };
    blueprint.nodes.splice(blueprint.nodes.indexOf(restoration) + 1, 0, rewrite);
    binding.controller.metadata.redrawWorkflow.steps.splice(1, 0, { stage: 'rewrite', nodeId: rewrite.id });
  }
  const prompt = rules.trim() + `\n\n【本次完整还原稿】\n@[node:${restoration.id}]`;
  Object.assign(rewrite.metadata, { prompt, composerContent: prompt, content: rewriteDescription, referenceNodeIds: [restoration.id] });
  if (!blueprint.connections.some(edge => edge.fromNodeId === restoration.id && edge.toNodeId === rewrite.id)) {
    blueprint.connections.push({ id: 'initial-redraw-restoration-rewrite', fromNodeId: restoration.id, toNodeId: rewrite.id });
  }
  binding.controller.metadata.redrawWorkflow.flowRevision = 4;
  blueprint = configureStoryRewrite(blueprint, workflowBinding(blueprint), true);
  await writeFile(file, JSON.stringify(blueprint, null, 2) + '\n');
  for (const directory of [template, runtimeDirectory].filter(Boolean)) {
    if (!['manju-initial-canvas','manju-hit-redraw'].includes(basename(resolve(directory)))) throw new Error('无效的同步目标');
    await mkdir(join(directory, 'scripts'), { recursive: true });
    await copyFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/story-routing.mjs', import.meta.url), join(directory, 'scripts/story-routing.mjs'));
  }
  if (runtimeDirectory) await writeFile(join(runtimeDirectory, 'references/rewrite-prompt.txt'), rules);
  return { synced: true, nodeId: rewrite.id, defaultEnabled: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('用法：node scripts/sync-redraw-rewrite-rules.mjs <初始画布技能目录> <爆款转绘技能目录>');
  console.log(JSON.stringify(await syncRedrawRewriteRules(process.argv[2], process.argv[3])));
}
