import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { storyInputStage } from '../plugin-packages/beeftv-plugin-redraw-flow/story-routing.mjs';
import { applyScriptInstruction, storyboardInstruction } from '../plugin-packages/beeftv-plugin-redraw-flow/text-task.mjs';

// Keep the approved extraction rules and their required inputs in the default blueprint.
export async function syncRedrawExtractionPrompts(directory, runtimeDirectory) {
  const target = resolve(directory);
  if (basename(target) !== 'manju-initial-canvas') throw new Error('同步目标必须是 manju-initial-canvas 技能目录');
  const file = join(target, 'assets/blueprint.json');
  const blueprint = JSON.parse(await readFile(file, 'utf8'));
  const prompts = JSON.parse(await readFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/assets/extraction-prompts.json', import.meta.url), 'utf8'));
  const control = blueprint.nodes.find(node => node.metadata?.redrawWorkflow);
  const steps = control?.metadata.redrawWorkflow.steps || [];
  const restoration = steps.find(step => step.stage === 'restoration')?.nodeId;
  const script = steps.find(step => step.stage === 'script')?.nodeId;
  if (!restoration || !script) throw new Error('模板缺少内容还原或剧本引用');
  const story = storyInputStage(control, Object.fromEntries(steps.map(step => [step.stage, step.nodeId])));
  const inputs = { script: story, characters: story, scenes: story, props: story,
    characterPlan: 'characters', scenePlan: 'scenes', propPlan: 'props', storyboard: 'script', action: 'script' };
  const changed = [];
  for (const [stage, inputStage] of Object.entries(inputs)) {
    const nodeId = steps.find(step => step.stage === stage)?.nodeId;
    const node = stage === 'action' ? (blueprint.optionalNodes || []).find(item => item.id.endsWith('-action'))
      : blueprint.nodes.find(item => item.id === nodeId);
    if (!node?.metadata || typeof prompts[stage] !== 'string') throw new Error('模板缺少原始提示词阶段：' + stage);
    const prompt = prompts[stage];
    node.metadata.prompt = prompt;
    node.metadata.composerContent = prompt;
    if (stage === 'script') applyScriptInstruction(node, prompt);
    if (stage === 'storyboard') node.metadata.generationInstruction = storyboardInstruction;
    for (const key of ['skillIds', 'skillFiles', 'skillVersions']) delete node.metadata[key];
    const input = inputStage === 'restoration' ? restoration : steps.find(step => step.stage === inputStage)?.nodeId;
    if (!input) throw new Error('模板缺少输入阶段：' + inputStage);
    node.metadata.referenceNodeIds = [input];
    if (stage !== 'action') {
      blueprint.connections = blueprint.connections.filter(edge => edge.toNodeId !== node.id || edge.fromNodeId === input);
      if (!blueprint.connections.some(edge => edge.fromNodeId === input && edge.toNodeId === node.id)) {
        blueprint.connections.push({ id: `initial-redraw-${inputStage}-${stage}`, fromNodeId: input, toNodeId: node.id });
      }
    }
    if (stage.endsWith('Plan')) node.metadata.content = prompt;
    changed.push(node.id);
  }
  await writeFile(file, JSON.stringify(blueprint, null, 2) + '\n');
  if (runtimeDirectory) {
    const runtime = resolve(runtimeDirectory);
    if (basename(runtime) !== 'manju-hit-redraw') throw new Error('拼接适配同步目标必须是 manju-hit-redraw');
    await copyFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/asset-prompts.mjs', import.meta.url), join(runtime, 'scripts/canvas-asset-prompts.mjs'));
    await copyFile(new URL('../plugin-packages/beeftv-plugin-redraw-flow/v8-output.mjs', import.meta.url), join(runtime, 'scripts/v8-output.mjs'));
  }
  return { synced: true, nodeIds: changed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('用法：node scripts/sync-redraw-extraction-prompts.mjs <初始画布技能目录>');
  console.log(JSON.stringify(await syncRedrawExtractionPrompts(process.argv[2], process.argv[3])));
}
