import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const restorationDescription = `视频内容还原

步骤1描述清楚，步骤2理解原片并写成完整叙事正文。待上游音画识别完成后执行。

理解完整画面与台词，像小说一样交代各场背景、人物处境与关系，以行动、对白、新变化、判断和回应串成连贯故事。人物首次出场交代已知年龄层、外貌穿着和配饰，保留同场配角、站位、持物与承重关系。允许贴合素材合理补足动作衔接、即时心理、身体反应、环境感受和过渡；环境随人物注意力展开，写出空间、光影与质感，让重要变化带出感受、判断和反应，润色句子承接与节奏。保留核心情节、原话、关键数字、信息顺序和结尾；人物的猜测保持为猜测。叙述正常写，明确心声标人物内心OS，开口对白标人物并加引号，一般心理自然融入叙述。只交付完整故事正文。

输出供「故事改写」使用；关闭改写时直接交给「剧本整理」及三类资产提取。`;

export function restorationPrompt(rules, recognitionNodeId) {
  return `${rules.trim()}\n\n【本次完整输入】\n@[node:${recognitionNodeId}]`;
}

// Keep the file runner and default canvas on the same restoration rules.
export async function syncRedrawRestorationRules(organizationDirectory, templateDirectory) {
  const organization = resolve(organizationDirectory), template = resolve(templateDirectory);
  if (basename(organization) !== 'manju-node-content-organization' || basename(template) !== 'manju-initial-canvas') {
    throw new Error('同步目标必须是内容识别整理和初始画布技能源目录');
  }
  const rules = await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/restoration-prompt.txt', import.meta.url), 'utf8');
  const file = join(template, 'assets/blueprint.json');
  const blueprint = JSON.parse(await readFile(file, 'utf8'));
  const controller = blueprint.nodes.find(node => node.metadata?.redrawWorkflow);
  const steps = controller?.metadata.redrawWorkflow.steps || [];
  const recognitionId = steps.find(step => step.stage === 'recognition')?.nodeId || controller?.id;
  const node = blueprint.nodes.find(item => item.id === steps.find(step => step.stage === 'restoration')?.nodeId);
  if (!recognitionId || !blueprint.nodes.some(item => item.id === recognitionId) || !node?.metadata) {
    throw new Error('模板缺少识别与内容还原节点');
  }
  const prompt = restorationPrompt(rules, recognitionId);
  node.metadata.prompt = prompt;
  node.metadata.composerContent = prompt;
  node.metadata.content = restorationDescription;
  await writeFile(join(organization, 'references/restoration-prompt.txt'), rules);
  await writeFile(file, JSON.stringify(blueprint, null, 2) + '\n');
  return { synced: true, nodeId: node.id };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2] || !process.argv[3]) throw new Error('用法：node scripts/sync-redraw-restoration-rules.mjs <内容识别整理技能目录> <初始画布技能目录>');
  console.log(JSON.stringify(await syncRedrawRestorationRules(process.argv[2], process.argv[3])));
}
