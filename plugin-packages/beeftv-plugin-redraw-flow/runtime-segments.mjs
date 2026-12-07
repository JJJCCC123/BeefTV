// One keyframe and one multi-reference video per script segment. The program builds every node from the
// segmented script, the matched asset images and the plan of the step before it (keyframe prompts for the keyframes,
// the director for the videos); no model decides matching, order or slots.
import { hash } from './shared.mjs';
import { workflowBinding, nodeConfiguration, inputsOf, labels } from './model.mjs';
import { matchSegments, scriptCast, openingRefs } from './segment-assets.mjs';
import { keyframePrompt, videoPrompt, outputSeconds } from './segment-video.mjs';
import { checkDirection, checkKeyframes, parseDirection } from './director.mjs';
import { referenceNodes, roleNames, validateReferenceConfiguration } from './references.mjs';
import { readSourceDimensions, readVideoCapability } from './video-parameters.mjs';
import { createAppH3 } from './runtime-h3.mjs';
import { retryOperation } from './retry.mjs';
import { generateImage } from './runtime-generation.mjs';
import { flowFault } from './faults.mjs';
import { sheetCrops } from './sheet-crops.mjs';

const label = index => `第${String(index).padStart(2, '0')}段`;
const ratioValue = text => { const [w, h] = text.split(':').map(Number); return w / h; };

// The keyframe is the video's opening composition: the closest same-orientation ratio the selected image model offers.
async function keyframeRatio(runtime, template, { width, height }) {
  const catalog = await runtime.client.call('model.catalog', { capability: 'image' });
  const models = [...catalog.models || [], ...(catalog.channels || []).flatMap(channel => (channel.models || []).map(model => ({ ...model, fullKey: `${channel.id}::${model.modelKey || model.id}` })))];
  const model = models.find(item => (item.fullKey || item.id) === template.metadata.model);
  if (!model?.available) throw flowFault('image-model-unavailable', '关键帧模板的图片模型不可用，请重新选择通道和模型');
  const ratios = (model.capabilityConfig?.image?.size?.values || []).filter(value => /^\d+:\d+$/.test(value)
    && Math.sign(ratioValue(value) - 1) === Math.sign(width / height - 1));
  if (!ratios.length) throw flowFault('image-source-format', '关键帧模板的图片模型不支持原片画幅，请更换图片模型');
  const distance = value => Math.abs(Math.log(ratioValue(value) * height / width));
  return ratios.reduce((best, value) => distance(value) < distance(best) ? value : best);
}

const submitted = node => Boolean(node?.metadata?.taskId || node?.metadata?.storageKey || node?.metadata?.appH3Receipt || node?.metadata?.status === 'loading');
const ready = node => node?.metadata?.storageKey?.startsWith('resource:') && (!node.metadata.taskId || node.metadata.taskOutcome?.phase === 'ready');
const retryable = node => node?.metadata?.taskOutcome?.phase === 'failed' && node.metadata.taskOutcome.regenerate === 'allowed' && !node.metadata.storageKey;

export function segmentAssets(doc, binding, executionId) {
  const items = stage => doc.nodes.filter(n => n.metadata?.redrawAssetItem?.stage === stage && n.metadata.redrawAssetItem.executionId === executionId
    && n.metadata.redrawAssetItem.controllerNodeId === binding.controller.id)
    .sort((a, b) => a.metadata.redrawAssetItem.index - b.metadata.redrawAssetItem.index);
  const assets = {};
  for (const [kind, stage] of [['characters', 'characterImages'], ['scenes', 'sceneImages'], ['props', 'propImages']]) {
    const nodes = items(stage), waiting = nodes.filter(n => !ready(n));
    if (waiting.length) throw flowFault('step-input', `请先完成资产出图：${waiting.map(n => n.title).join('、')}`);
    assets[kind] = nodes.map(n => ({ nodeId: n.id, name: n.metadata.redrawAssetItem.name, aliases: n.metadata.redrawAssetItem.aliases || [],
      ...(n.metadata.redrawAssetItem.segments ? { segments: n.metadata.redrawAssetItem.segments } : {}) }));
  }
  validateReferenceConfiguration(doc, 'voices');
  assets.voices = referenceNodes(doc, 'voices', binding).map(ref => ({ nodeId: ref.nodeId, roles: roleNames(ref.role) }));
  return assets;
}

// Video limits and output format come from the selected model; APP H3 reports its live workflow slots.
async function videoSetup(runtime, doc, template) {
  const app = template.metadata.model?.startsWith('app-h3::') ? await createAppH3(runtime, template) : null;
  const capability = await readVideoCapability(runtime, template, app?.catalog);
  return { capability, parameters: await runtime.videoParameters(doc, template, app?.catalog) };
}

function templateConfig(template, extraKeys = []) {
  const config = nodeConfiguration(template);
  for (const key of ['prompt', 'composerContent', 'referenceNodeIds', 'redrawTemplate', 'assetBindings', 'references', 'videoReferenceOrder', ...extraKeys]) delete config[key];
  return config;
}

function buildKeyframe(template, match, plan, cast, ratio) {
  const opening = { ...match, ...openingRefs(match, plan.keyframe) };
  const body = keyframePrompt(opening, plan.keyframe, cast), prefix = template.metadata.composerContent || template.metadata.prompt || '';
  const prompt = [prefix, body].filter(Boolean).join('\n\n');
  const refs = [...opening.scenes, ...opening.characters, ...opening.props].map(item => item.nodeId);
  return { prompt, refs, metadata: { ...templateConfig(template, ['size']), size: ratio, content: '', status: 'idle', prompt, composerContent: prompt,
    referenceNodeIds: refs, redrawTemplateApplied: { prompt } } };
}

function buildVideo(template, match, plan, cast, keyframeId, setup) {
  const { capability, parameters } = setup;
  const seconds = outputSeconds(match.seconds, capability.duration);
  if (seconds === null) throw flowFault('video-shot-over-limit', `${label(match.index)}有 ${match.seconds} 秒，超过所选视频模型最长 ${capability.duration?.max} 秒；请调小分段时长后重写分段剧本。尚未提交视频生成。`);
  // The template's own text is the style line: H3's layout opens detailed_description with it.
  const style = template.metadata.composerContent || template.metadata.prompt || '';
  const prompt = videoPrompt(match, plan, cast, { keyframeId, seconds, style });
  const people = match.characters.flatMap(item => item.face ? [item.face, item.costume].filter(Boolean) : [item.nodeId]);
  const images = [keyframeId, ...people, ...match.scenes.map(item => item.nodeId), ...match.props.map(item => item.nodeId)];
  const refs = [...images, ...match.voices.map(voice => voice.nodeId)];
  return { prompt, refs, metadata: { ...templateConfig(template, ['seconds', 'count', 'size', 'vquality']), content: '', status: 'idle',
    generationMode: 'video', videoEditOperation: 'reference_to_video', ...parameters, seconds: String(seconds), count: '1',
    generateAudio: template.metadata.generateAudio ?? 'true', prompt, composerContent: prompt, referenceNodeIds: refs,
    videoReferenceOrder: images, references: [], redrawTemplateApplied: { prompt },
    videoSegmentPlan: { videoLabel: label(match.index), durationSeconds: match.seconds, outputSeconds: seconds, referenceNodeIds: images, videoMotionPrompt: prompt,
      droppedProps: match.droppedProps.map(item => item.name) } } };
}

const segmentNodeId = (stage, doc, executionId, index) => (stage === 'keyframes' ? 'redraw-keyframe-' : 'redraw-segment-video-') + hash([doc.id, executionId, index]).slice(0, 24);

// The people of this round's segments, each sheet cut into face and costume before the canvas lock (V7 video refs).
// Nothing is cut while a keyframe is unfinished: the step stops on that inside the lock.
async function videoCrops(runtime, doc, binding) {
  const executionId = binding.controller.metadata.redrawWorkflow.executionId, text = binding.stages.script?.metadata?.content;
  if (!executionId || !text?.trim()) return { refs: {}, nodes: [] };
  const trial = binding.settings.trialSegments || [], template = binding.stages.video;
  const used = matchSegments(text, segmentAssets(doc, binding, executionId)).filter(match => !trial.length || trial.includes(match.index));
  if (!used.every(match => ready(doc.nodes.find(n => n.id === segmentNodeId('keyframes', doc, executionId, match.index))))) return { refs: {}, nodes: [] };
  const characters = [...new Map(used.flatMap(match => match.characters).map(item => [item.nodeId, item])).values()];
  return sheetCrops(runtime, doc, binding, characters, { x: template.position.x + (template.width || 720) + 160, y: template.position.y });
}

// Creates or refreshes this round's segment nodes for one stage and returns their ids in segment order.
// An earlier round's keyframes and videos stay on the canvas with their tasks, but leave the slots this round's
// segments take, below everything already in the column, so the two rounds never sit on top of each other.
function moveEarlierRound(doc, controllerId, stage, executionId, slots, step) {
  const earlier = doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === controllerId && n.metadata.redrawOutput.stage === stage
    && n.metadata.redrawOutput.executionId !== executionId && slots.some(p => p.x === n.position?.x && p.y === n.position?.y));
  if (!earlier.length) return;
  const moving = new Set(earlier.map(n => n.id)), x = slots[0].x;
  const column = doc.nodes.filter(n => !moving.has(n.id) && n.position?.x === x);
  let y = Math.max(slots.at(-1).y + step, ...column.map(n => n.position.y + step)) + 200;
  for (const node of earlier.sort((a, b) => (a.metadata.redrawSegment?.index ?? 0) - (b.metadata.redrawSegment?.index ?? 0))) {
    node.position = { x, y };
    y += step;
  }
}

export async function prepareSegmentNodes(runtime, stage) {
  let doc = await runtime.read(), binding = workflowBinding(doc);
  const setup = stage === 'video' ? await videoSetup(runtime, doc, binding.stages.video) : null;
  const crops = stage === 'video' ? await videoCrops(runtime, doc, binding) : { refs: {}, nodes: [] };
  const ratio = stage === 'keyframes' ? await keyframeRatio(runtime, binding.stages.keyframes,
    await readSourceDimensions(runtime, inputsOf(doc, binding.controller).find(n => n.type === 'video'))) : null;
  return runtime.exclusive(async () => {
    runtime.checkStopped?.();
    doc = await runtime.read(); binding = workflowBinding(doc);
    const executionId = binding.controller.metadata.redrawWorkflow.executionId, template = binding.stages[stage], script = binding.stages.script;
    if (!executionId || !template) throw flowFault('step-input', '请先完成原片识别并加载模式');
    const text = script?.metadata?.content;
    if (!text?.trim()) throw flowFault('step-input', '请先完成：分段剧本');
    const planned = stage === 'keyframes' ? 'keyframePrompts' : 'director';
    const plans = parseDirection(binding.stages[planned]?.metadata?.content || '');
    const references = setup?.capability.references || {};
    // A crop counts only while its sheet is still the one it was cut from.
    const cropNodes = [...crops.nodes, ...doc.nodes], cutSheets = Object.fromEntries(Object.entries(crops.refs).filter(([sheetId, ids]) =>
      Object.values(ids).every(id => cropNodes.find(n => n.id === id)?.metadata?.redrawCrop?.sourceKey === doc.nodes.find(n => n.id === sheetId)?.metadata?.storageKey)));
    const all = matchSegments(text, segmentAssets(doc, binding, executionId), { images: references.maxImages, audios: references.maxAudios, crops: cutSheets });
    // A trial round (the first batch to review before the rest) builds only the chosen segments.
    const trial = binding.settings.trialSegments || [];
    const matches = trial.length ? all.filter(match => trial.includes(match.index)) : all;
    if (trial.some(index => !all.some(match => match.index === index))) throw flowFault('trial-segments', `试拍分段 ${trial.join('、')} 超出了分段剧本的 ${all.length} 段，请重新选择`);
    const problems = matches.flatMap(match => match.problems);
    if (problems.length) throw flowFault('segment-assets', problems.join('；') + '。请在画布补齐或重命名对应资产后重试，尚未提交生成。');
    // The same check the plan's own step passed; a later hand edit of the plan is held to it too.
    const unplanned = (stage === 'keyframes' ? checkKeyframes : checkDirection)(plans, all.map(match => match.segment), matches.map(match => match.index));
    if (unplanned.length) throw flowFault('segment-direction', `${labels[planned]}没有通过检查：${unplanned.join('；')}。请重新执行${labels[planned]}，尚未提交生成。`);
    const cast = scriptCast(text), scriptHash = hash(text), next = structuredClone(doc);
    const cropIds = new Set(Object.values(cutSheets).flatMap(ids => Object.values(ids)));
    next.nodes.push(...crops.nodes.filter(node => cropIds.has(node.id) && !next.nodes.some(item => item.id === node.id)));
    const owned = doc.nodes.filter(n => n.metadata?.redrawOutput?.controllerNodeId === binding.controller.id
      && n.metadata.redrawOutput.executionId === executionId && n.metadata.redrawOutput.stage === stage);
    const ids = [], nodeId = match => segmentNodeId(stage, doc, executionId, match.index);
    const step = (template.height || 405) + 100, slot = i => ({ x: template.position.x, y: template.position.y + (template.height || 405) + 120 + i * step });
    moveEarlierRound(next, binding.controller.id, stage, executionId, all.map((_, i) => slot(i)), step);
    for (const match of matches) {
      const i = all.indexOf(match), id = nodeId(match);
      const plan = plans.get(match.index);
      let keyframeId;
      if (stage === 'video') {
        keyframeId = segmentNodeId('keyframes', doc, executionId, match.index);
        if (!ready(doc.nodes.find(n => n.id === keyframeId))) throw flowFault('step-input', `请先完成：关键帧（${label(match.index)}）`);
      }
      const built = stage === 'keyframes' ? buildKeyframe(template, match, plan, cast, ratio) : buildVideo(template, match, plan, cast, keyframeId, setup);
      // Only this segment's own script text, plan and assets decide whether a submitted result is still
      // current; template wording, model and output settings apply to drafts that have not been submitted yet.
      const basis = hash([stage, match.segment, plan, built.refs, cast.filter(item => match.characters.some(c => c.role === item.name))]);
      const existing = doc.nodes.find(n => n.id === id), what = stage === 'keyframes' ? '关键帧' : '分镜视频';
      ids.push(id);
      if (existing && submitted(existing) && !retryable(existing)) {
        if (existing.metadata.redrawSegment?.basis === basis) continue;
        throw flowFault('segment-changed', `${label(match.index)}的${what}已提交，之后该段剧本或资产又有变化；原任务和结果保留，请删除该节点后重试本步。`);
      }
      if (existing && existing.metadata.composerContent !== existing.metadata.redrawTemplateApplied?.prompt) {
        throw flowFault('segment-edited', `${label(match.index)}的${what}提示词被单独修改；请在分段剧本或流程模板中修改，或删除该节点后重试本步。`);
      }
      const metadata = { ...built.metadata,
        ...(existing && retryable(existing) ? { taskId: existing.metadata.taskId, taskOutcome: existing.metadata.taskOutcome } : {}),
        redrawOutput: { controllerNodeId: binding.controller.id, executionId, stage },
        redrawSegment: { index: match.index, title: match.title, basis, scriptHash } };
      if (existing && JSON.stringify(existing.metadata) === JSON.stringify(metadata)) continue;
      const node = { ...(existing || {}), id, type: stage === 'keyframes' ? 'image' : 'video',
        title: `${label(match.index)} · ${match.title} · ${stage === 'keyframes' ? '关键帧' : `${metadata.seconds}秒`}`,
        position: existing?.position || slot(i),
        width: existing?.width || template.width || 720, height: existing?.height || template.height || 405, metadata };
      next.nodes = existing ? next.nodes.map(n => n.id === id ? node : n) : [...next.nodes, node];
      next.connections = [...next.connections.filter(e => !(e.toNodeId === id && e.id?.startsWith('redraw-segment-'))),
        ...built.refs.map(ref => ({ id: `redraw-segment-${id}-${ref}`, fromNodeId: ref, toNodeId: id }))];
    }
    // A shorter script leaves untouched drafts behind; submitted ones stay with their tasks. Segments a trial
    // round skips are not stale.
    const current = new Set(all.map(nodeId)), stale = owned.filter(n => !current.has(n.id));
    if (stale.some(submitted)) throw flowFault('segment-changed', `分段剧本变短了，多出的已提交节点保留：${stale.filter(submitted).map(n => n.title).join('、')}；请删除后重试本步。`);
    const removed = new Set(stale.map(n => n.id));
    next.nodes = next.nodes.filter(n => !removed.has(n.id)).map(n => n.id !== template.id ? n
      : { ...n, metadata: { ...n.metadata, redrawSegmentHandoff: { executionId, nodeIds: ids, ...(trial.length ? { trial } : {}) } } });
    next.connections = next.connections.filter(e => !removed.has(e.fromNodeId) && !removed.has(e.toNodeId));
    if (JSON.stringify(next) !== JSON.stringify(doc)) await runtime.commitUnlocked(doc, next);
    return { nodeIds: ids, executionId };
  });
}

export async function executeKeyframes(runtime, intent = {}) {
  const { nodeIds } = await prepareSegmentNodes(runtime, 'keyframes');
  const retryItem = intent.retryItem || ((_, operation) => retryOperation(operation, { delay: ms => runtime.delay(ms) }));
  const results = await Promise.allSettled(nodeIds.map(id => {
    const confirmedTaskId = intent.request?.stage === 'keyframes' ? intent.request.value?.retryTasks?.find(item => item.nodeId === id)?.taskId : undefined;
    return generateImage(runtime, retryItem, id, confirmedTaskId);
  }));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  return { count: nodeIds.length, nodeIds };
}
