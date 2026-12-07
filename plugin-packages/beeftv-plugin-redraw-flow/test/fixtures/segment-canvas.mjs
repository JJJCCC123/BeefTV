import { serialExecutor } from '../../shared.mjs';
import { readVideoParameters } from '../../video-parameters.mjs';

const segment = (index, title, place, cast, rows) => `## 第${String(index).padStart(2, '0')}段｜${title}｜6秒
**时间地点：** ${place}
**出场：** ${cast}
**关键帧：** 小满站在水槽前。

| 秒 | 画面 | 台词 | 表情 · 语气 · 内心 |
|---|---|---|---|
${rows.join('\n')}

**段尾：** 门锁着。
`;

export const script = `# 片名

## 人物

| 称呼 | 身份 | 外观 |
|---|---|---|
| 小满 | 十岁的小学生 | 两条短辫 |
| 爸爸 | 小满的父亲 | 方框眼镜 |

` + segment(1, '回家', '白天，小满家厨房', '小满', [
  '| 0—3 | 小满把杯子放进水槽。 | **小满（内心OS）：** 先别出声。 | 嘴唇闭紧，下巴绷住。怕被他听见 |',
  '| 3—6 | 小满回头看门。 | — | 呼吸放轻 |',
]) + segment(2, '求救', '白天，小满家洗衣房', '小满', [
  '| 0—3 | 小满拿出手机。 | **小满（电话）：** 喂，110吗。 | 声音压低 |',
  '| 3—6 | 小满贴着手机听。 | **爸爸（电话）：** 你别开门。 | 爸爸声音急促 |',
]);

// The keyframe prompts for both segments, written before any image, in the format the keyframe step is checked against.
export const keyframePlans = `## 第01段｜回家
### 关键帧
入画：小满
场景：白天的厨房，水槽边，窗外有树影。
镜头：中景，平拍，摄影机在小满左后方，35mm，距约2米。
画面瞬间：小满双手扶着水槽边，肩膀缩紧，眼睛盯着门缝。
光线：窗光从画面左侧照来，约5600K，光比约2:1。

## 第02段｜求救
### 关键帧
入画：小满
场景：白天的洗衣房，洗衣机靠墙。
镜头：近景，摄影机在小满正前方略低，50mm，距约1米。
画面瞬间：小满蹲在洗衣机旁，双手攥着衣角，眉头皱紧。
光线：顶灯冷白光，约6000K。
`;

// The director's plan for both segments, written after the keyframes in the layout of H3's prompt polish.
export const direction = `## 第01段｜回家
### 概要
小满在厨房水槽边放下杯子，回头盯着门。摄影机在小满左后方。
### 声线
小满：十岁女孩声，中高音区，咬字清楚
### 动作线
小满：放下杯子 → 回头盯着门
### 镜头
镜头1：机位：中景，摄影机在小满左后方约两米，固定机位。站位与朝向：小满站在水槽前，侧身对着门，门在画面右侧。开口前：无。说话时：她把杯子轻轻放进水槽，嘴唇抿紧。听的人：无。
镜头2：机位：同一机位，缓慢推近。站位与朝向：小满仍在水槽前，转身面朝画右的门。动作：小满回头看门，呼吸放轻。
### 声音
安静的厨房，水龙头滴水，杯子碰到不锈钢水槽。
### 改动
无

## 第02段｜求救
### 概要
小满躲在洗衣房里打电话求救，电话那头传来爸爸的叮嘱。摄影机在小满正面偏右。
### 声线
小满：十岁女孩声，中高音区，咬字清楚
爸爸：中年男声，低沉急促
### 动作线
小满：蹲下拨号 → 贴着手机听
### 镜头
镜头1：机位：近景，摄影机在小满正前方略低约一米，固定机位。站位与朝向：小满蹲在洗衣机旁，背靠墙，双手捧着手机。开口前：无。说话时：她压低嗓子，眼睛盯着门缝。听的人：无。
镜头2：机位：同一机位。站位与朝向：小满仍蹲在洗衣机旁，手机贴在耳边。开口前：无。说话时：无。听的人：小满咬住下唇，一下下点头。
### 声音
洗衣机低低地嗡嗡响，手机听筒里传出微弱的人声。
### 改动
无
`;

const item = (id, stage, index, name) => ({ id, type: 'image', title: name,
  metadata: { storageKey: 'resource:' + id, redrawAssetItem: { stage, index, name, executionId: 'run', controllerNodeId: 'control' } } });

// A canvas whose script and asset images are done: the segment stages build from here.
export function segmentCanvas({ model = 'local-h3-ref2va::h3Ref2va' } = {}) {
  return { id: 'segment-canvas', revision: 1, nodes: [
    { id: 'original', type: 'video', metadata: { storageKey: 'resource:original' } },
    { id: 'control', metadata: { redrawWorkflow: { executionId: 'run', steps: ['script', 'characterImages', 'sceneImages', 'propImages', 'keyframePrompts', 'keyframes', 'director', 'video']
      .map(stage => ({ stage, nodeId: stage })) } } },
    { id: 'script', type: 'text', metadata: { content: script } },
    { id: 'keyframePrompts', type: 'text', metadata: { content: keyframePlans } },
    { id: 'director', type: 'text', metadata: { content: direction } },
    ...['characterImages', 'sceneImages', 'propImages'].map(id => ({ id, type: 'image', metadata: {} })),
    { id: 'keyframes', type: 'image', position: { x: 0, y: 0 }, height: 405, metadata: { model: 'image-api::still', prompt: '写实剧照。', composerContent: '写实剧照。' } },
    { id: 'video', type: 'video', position: { x: 1400, y: 0 }, height: 405, metadata: { model, prompt: '当前画布完整规则', composerContent: '当前画布完整规则',
      providerOptions: { 'local-h3-ref2va': { seed: 123 } } } },
    item('girl', 'characterImages', 1, '小满'), item('dad', 'characterImages', 2, '爸爸'),
    item('kitchen', 'sceneImages', 1, '小满家厨房'), item('laundry', 'sceneImages', 2, '小满家洗衣房'),
    item('phone', 'propImages', 1, '小满的手机'),
    { id: 'voice-girl', type: 'audio', title: '小满.wav', metadata: { storageKey: 'resource:voice-girl' } },
  ], connections: [
    { id: 'source', fromNodeId: 'original', toNodeId: 'control' },
    { id: 'voice', fromNodeId: 'voice-girl', toNodeId: 'video' },
  ] };
}

export const imageCapability = { size: { default: '1:1', values: ['auto', '1:1', '3:4', '4:3', '9:16', '16:9', '1024x1024'] } };
export const videoCapability = { ratios: ['16:9', '9:16'], resolutions: ['720p'], defaultRatio: '9:16', defaultResolution: '720p',
  duration: { min: 4, max: 15, step: 1 }, references: { maxImages: 9, maxAudios: 3 } };

// A runtime over an in-memory canvas; `calls` receives every client call that is not answered here.
export function segmentRuntime(doc, { calls = async () => assert.fail('unexpected client call'), source = { width: 1920, height: 1080 } } = {}) {
  const state = { doc, commits: 0 };
  const model = (id, capability) => ({ id, available: true, capabilityConfig: capability });
  const runtime = { exclusive: serialExecutor(), delay: async () => {}, task: { directory: 'task' },
    // Every sheet cuts into a face and a costume piece; the real cut is tested on its own with ffmpeg.
    cropSheet: async (_, sheet) => ({ face: { path: `${sheet.id}/face.png`, width: 600, height: 900 },
      costume: { path: `${sheet.id}/costume.png`, width: 1000, height: 900 } }),
    read: async () => structuredClone(state.doc),
    commitUnlocked: async (before, next) => {
      if (before.revision !== state.doc.revision) throw new Error('revision conflict');
      state.doc = { ...structuredClone(next), revision: state.doc.revision + 1 }; state.commits++;
    },
    client: { call: async (tool, input) => {
      if (tool === 'business_call' && input.tool === 'business_get_resources_id') return { resource: source };
      if (tool === 'business_call' && input.tool === 'business_post_resources') {
        state.uploads = [...state.uploads || [], input.filePath];
        return { resource: { id: input.filePath.replace(/\W+/g, '-').replace(/-png$/, ''), mimeType: 'image/png' } };
      }
      const template = id => state.doc.nodes.find(n => n.id === id).metadata.model;
      if (tool === 'model.catalog' && input.capability === 'image') return { models: [model(template('keyframes'), { image: imageCapability })] };
      if (tool === 'model.catalog') return { models: [model(template('video'), { video: videoCapability })] };
      return calls(tool, input, state);
    } },
  };
  runtime.videoParameters = (current, template, catalog) => readVideoParameters(runtime, current, template, catalog);
  return { runtime, state };
}

// Marks every keyframe of this round finished, as the image collector would.
export function finishKeyframes(state) {
  for (const node of state.doc.nodes) if (node.metadata?.redrawOutput?.stage === 'keyframes') {
    Object.assign(node.metadata, { taskId: 'task-' + node.id, storageKey: 'resource:' + node.id, taskOutcome: { phase: 'ready' } });
  }
  state.doc.revision++;
}

const assert = { fail: message => { throw new Error(message); } };
