import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const plugin = '../plugin-packages/beeftv-plugin-redraw-flow/';
const read = name => readFile(new URL(plugin + name, import.meta.url), 'utf8');
const removedStages = ['restoration', 'storyboard', 'matching', 'action'];

export const rewriteDescription = '故事改写\n\n读取原片识别的原声文案和故事事实，先拆解爆款，再按面板选择的轻度或激进方式改写。台词句数和字数由程序按原片时长控制，超出时自动返修。关闭时分段剧本直接读取识别结果。';
export const scriptDescription = '分段剧本\n\n一段对应一次视频生成。每段写时间地点、出场、关键帧和逐行的秒数、画面、台词、表情语气内心。每段时长按面板的计费档位；程序按台词语速重新计时，检查总时长、单段时长和台词一致，不合格自动返修。';

export const keyframeStyle = '写实真人短剧电影剧照，电影级柔和光效，低饱和度，真实皮肤纹理，人物妆造与参考图一致。';
export const keyframePromptsDescription = '关键帧提示词\n\n分段剧本定稿后，和人物、场景、道具提示词一起写：为本轮要拍的每一段写第一帧的入画、场景、镜头、画面瞬间和光线。程序据此拼关键帧生图提示词；格式、入画名单或台词回声不合格自动返修。';
export const directorDescription = '导演\n\n关键帧出好后写：读取分段剧本、关键帧提示词和人物、场景、道具设定，为本轮每一段写概要、说话人声线、每个人的动作线，逐镜头写机位、站位与朝向、说话人边说边做的动作和听的人的反应，以及环境声。程序按 H3 提示词润色后的格式拼成分镜视频提示词，台词照剧本放入；格式、出场称呼或台词回声不合格自动返修。';

// A text step of the template: created once, then its prompt, inputs and description follow the plugin's assets.
async function textStep(blueprint, workflow, { id, title, stage, position, model, promptFile, inputs, description, before }) {
  let node = blueprint.nodes.find(item => item.id === id);
  if (!node) {
    node = { id, type: 'text', title, position, width: 760, height: 640, metadata: { model } };
    blueprint.nodes.push(node);
  }
  node.position = position;
  const prompt = (await read(promptFile)).trim() + '\n\n【本次完整输入】\n' + inputs.map(input => `@[node:${input.id}]`).join('\n');
  Object.assign(node.metadata, { prompt, composerContent: prompt, referenceNodeIds: inputs.map(input => input.id), content: description });
  delete node.metadata.generationInstruction;
  workflow.steps = workflow.steps.filter(step => step.stage !== stage);
  workflow.steps.splice(workflow.steps.findIndex(step => step.stage === before), 0, { stage, nodeId: id });
  blueprint.connections = blueprint.connections.filter(edge => edge.toNodeId !== id && edge.fromNodeId !== id);
  for (const input of inputs) blueprint.connections.push({ id: `initial-redraw-${input.id}-${id}`, fromNodeId: input.id, toNodeId: id });
  return node;
}

// V7 order: the keyframe prompts are written with the asset prompts, before any image; the director writes the video
// prompts after the keyframes are out. Neither reads the keyframe node, so the director's order is fixed by the plugin.
async function addPlans(blueprint, control, stepNode, script) {
  const keyframes = stepNode('keyframes'), video = stepNode('video'), extractions = ['characters', 'scenes', 'props'].map(stepNode);
  if (!keyframes || !video || extractions.some(node => !node)) throw new Error('模板缺少关键帧、视频或提取阶段');
  const workflow = control.metadata.redrawWorkflow, model = script.metadata.model;
  const prompts = await textStep(blueprint, workflow, { id: keyframes.id.replace(/keyframes$/, 'keyframe-prompts'), title: '关键帧提示词',
    stage: 'keyframePrompts', position: { x: keyframes.position.x, y: script.position.y }, model, promptFile: 'assets/keyframe-prompt.txt',
    inputs: [script, ...extractions], description: keyframePromptsDescription, before: 'keyframes' });
  blueprint.connections.push({ id: `initial-redraw-${prompts.id}-${keyframes.id}`, fromNodeId: prompts.id, toNodeId: keyframes.id });
  const director = await textStep(blueprint, workflow, { id: keyframes.id.replace(/keyframes$/, 'director'), title: '导演',
    stage: 'director', position: { x: video.position.x, y: script.position.y }, model, promptFile: 'assets/director-prompt.txt',
    inputs: [script, prompts, ...extractions], description: directorDescription, before: 'video' });
  blueprint.connections.push({ id: `initial-redraw-${director.id}-${video.id}`, fromNodeId: director.id, toNodeId: video.id });
}

// Segment keyframes read the script and the three asset image lines, and feed the multi-reference video.
function addKeyframes(blueprint, control, stepNode, script) {
  const video = stepNode('video'), images = ['characterImages', 'sceneImages', 'propImages'].map(stepNode);
  if (!video || images.some(node => !node)) throw new Error('模板缺少视频或资产出图模板');
  const id = video.id.replace(/video$/, 'keyframes'), workflow = control.metadata.redrawWorkflow;
  let node = blueprint.nodes.find(item => item.id === id);
  if (!node) {
    node = { id, type: 'image', title: '关键帧 · 流程模板', position: { x: video.position.x - 1340, y: video.position.y }, width: 720, height: 405,
      metadata: { model: images[0].metadata.model, prompt: keyframeStyle, composerContent: keyframeStyle, referenceNodeIds: [],
        redrawTemplate: { baseTitle: '关键帧 · 流程模板', controllerNodeId: control.id, sourceNodeId: script.id, stage: 'keyframes' } } };
    blueprint.nodes.push(node);
  }
  if (!workflow.steps.some(step => step.stage === 'keyframes')) workflow.steps.splice(workflow.steps.findIndex(step => step.stage === 'video'), 0, { stage: 'keyframes', nodeId: id });
  if (video.metadata.redrawTemplate) video.metadata.redrawTemplate.sourceNodeId = id;
  blueprint.connections = blueprint.connections.filter(edge => edge.toNodeId !== id && edge.toNodeId !== video.id);
  for (const input of [script, ...images]) blueprint.connections.push({ id: `initial-redraw-${input.id}-${id}`, fromNodeId: input.id, toNodeId: id });
  blueprint.connections.push({ id: `initial-redraw-${id}-${video.id}`, fromNodeId: id, toNodeId: video.id });
}

// The default canvas (V7 order): recognition → (rewrite) → segmented script → asset and keyframe prompts → asset images
// → keyframes → director → video.
export async function syncRedrawFlowTemplate(templateDirectory, runtimeDirectory) {
  const template = resolve(templateDirectory);
  if (basename(template) !== 'manju-initial-canvas') throw new Error('同步目标必须是初始画布技能目录');
  const file = join(template, 'assets/blueprint.json');
  const blueprint = JSON.parse(await readFile(file, 'utf8'));
  const control = blueprint.nodes.find(node => node.metadata?.redrawWorkflow);
  const workflow = control?.metadata.redrawWorkflow;
  if (!workflow) throw new Error('初始画布技能缺少流程模板');
  const stepNode = stage => blueprint.nodes.find(node => node.id === workflow.steps.find(step => step.stage === stage)?.nodeId);
  // The whole-video recognition never fills the old per-shot results folder, so the template stops carrying it.
  const removed = new Set([...removedStages.map(stage => stepNode(stage)?.id),
    ...(blueprint.optionalNodes || []).filter(node => node.id.endsWith('-action')).map(node => node.id),
    ...blueprint.nodes.filter(node => node.type === 'frame' && !node.metadata?.pluginData?.redrawTemplateSettings).map(node => node.id)].filter(Boolean));
  workflow.preservedNodeIds = (workflow.preservedNodeIds || []).filter(id => !removed.has(id));
  blueprint.nodes = blueprint.nodes.filter(node => !removed.has(node.id));
  blueprint.optionalNodes = (blueprint.optionalNodes || []).filter(node => !removed.has(node.id));
  blueprint.connections = blueprint.connections.filter(edge => !removed.has(edge.fromNodeId) && !removed.has(edge.toNodeId));
  workflow.steps = workflow.steps.filter(step => !removedStages.includes(step.stage));
  const recognition = stepNode('recognition') || control, rewrite = stepNode('rewrite'), script = stepNode('script');
  if (!rewrite || !script) throw new Error('模板缺少故事改写或剧本节点');
  const prompts = JSON.parse(await read('assets/extraction-prompts.json'));
  const wire = (node, input, prompt) => {
    Object.assign(node.metadata, { prompt, composerContent: prompt, referenceNodeIds: [input.id] });
    delete node.metadata.generationInstruction;
    blueprint.connections = blueprint.connections.filter(edge => edge.toNodeId !== node.id);
    blueprint.connections.push({ id: `initial-redraw-${input.id}-${node.id}`, fromNodeId: input.id, toNodeId: node.id });
  };
  wire(rewrite, recognition, (await read('assets/rewrite-prompt.txt')).trim() + `\n\n【本次完整输入】\n@[node:${recognition.id}]`);
  rewrite.metadata.content = rewriteDescription;
  wire(script, rewrite, (await read('assets/segment-script-prompt.txt')).trim() + `\n\n【本次完整输入】\n@[node:${rewrite.id}]`);
  Object.assign(script, { title: '分段剧本' });
  script.metadata.content = scriptDescription;
  for (const stage of ['characters', 'scenes', 'props']) {
    const node = stepNode(stage);
    if (!node || typeof prompts[stage] !== 'string') throw new Error('模板缺少提取阶段：' + stage);
    wire(node, script, prompts[stage]);
  }
  // The fixed rules (generation prefixes) of the three asset plans come from the same file.
  for (const stage of ['characterPlan', 'scenePlan', 'propPlan']) {
    const node = stepNode(stage);
    if (!node || typeof prompts[stage] !== 'string') throw new Error('模板缺少出图方案：' + stage);
    Object.assign(node.metadata, { content: prompts[stage], prompt: prompts[stage], composerContent: prompts[stage] });
  }
  addKeyframes(blueprint, control, stepNode, script);
  await addPlans(blueprint, control, stepNode, script);
  workflow.flowRevision = 9;
  await writeFile(file, JSON.stringify(blueprint, null, 2) + '\n');
  for (const directory of [template, runtimeDirectory].filter(Boolean)) {
    if (!['manju-initial-canvas', 'manju-hit-redraw'].includes(basename(resolve(directory)))) throw new Error('无效的同步目标');
    await mkdir(join(directory, 'scripts'), { recursive: true });
    await copyFile(new URL(plugin + 'story-routing.mjs', import.meta.url), join(directory, 'scripts/story-routing.mjs'));
  }
  if (runtimeDirectory) await copyFile(new URL(plugin + 'asset-prompts.mjs', import.meta.url), join(runtimeDirectory, 'scripts/canvas-asset-prompts.mjs'));
  return { synced: true, removed: [...removed], steps: workflow.steps.map(step => step.stage) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('用法：node scripts/sync-redraw-flow-template.mjs <初始画布技能目录> [爆款转绘技能目录]');
  console.log(JSON.stringify(await syncRedrawFlowTemplate(process.argv[2], process.argv[3])));
}
