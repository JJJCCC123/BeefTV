import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDirection, checkKeyframes, parseDirection } from '../director.mjs';
import { parseSegments } from '../segment-script.mjs';
import { validateTextOutput } from '../text-validation.mjs';
import { storyPlan } from '../story-instruction.mjs';
import { workflowBinding } from '../model.mjs';
import { direction, keyframePlans, script } from './fixtures/segment-canvas.mjs';

const segments = parseSegments(script);

test('the keyframe prompts and the director plan parse into keyframe, voices, action lines, shots and sound', () => {
  const frames = parseDirection(keyframePlans);
  assert.deepEqual([...frames.keys()], [1, 2]);
  assert.deepEqual(frames.get(1).keyframe.visible, ['小满']);
  assert.equal(frames.get(1).keyframe.camera, '中景，平拍，摄影机在小满左后方，35mm，距约2米');
  assert.deepEqual(checkKeyframes(frames, segments, [1, 2]), []);
  const plans = parseDirection(direction), first = plans.get(1);
  assert.deepEqual([...plans.keys()], [1, 2]);
  assert.deepEqual(first.voices, [{ name: '小满', zh: '十岁女孩声，中高音区，咬字清楚' }]);
  assert.deepEqual(first.actions, [{ name: '小满', value: '放下杯子 → 回头盯着门' }]);
  assert.deepEqual(first.shots[0], { number: 1, camera: '中景，摄影机在小满左后方约两米，固定机位', positions: '小满站在水槽前，侧身对着门，门在画面右侧',
    before: '', speaking: '她把杯子轻轻放进水槽，嘴唇抿紧', listeners: '', action: '' });
  assert.equal(first.shots[1].action, '小满回头看门，呼吸放轻');
  assert.equal(first.soundscape, '安静的厨房，水龙头滴水，杯子碰到不锈钢水槽');
  assert.deepEqual(checkDirection(plans, segments, [1, 2]), []);
  // A shot heading may carry its time; a field name inside a sentence (做解释的动作。) is not a field.
  const loose = parseDirection(direction.replace('镜头1：机位：中景', '镜头1（0—3秒）：机位：中景')
    .replace('嘴唇抿紧。听的人', '嘴唇抿紧，手上做着收拾的动作。听的人')).get(1);
  assert.equal(loose.shots[0].camera, '中景，摄影机在小满左后方约两米，固定机位');
  assert.equal(loose.shots[0].speaking, '她把杯子轻轻放进水槽，嘴唇抿紧，手上做着收拾的动作');
  assert.deepEqual(parseDirection(keyframePlans.replace('入画：小满\n场景：白天的厨房', '入画：无\n场景：白天的厨房')).get(1).keyframe.visible, []);
});

test('each check sends back what its prompt assembly cannot use', () => {
  const frames = keyframePlans
    .replace('入画：小满\n场景：白天的厨房', '入画：小满、爸爸\n场景：白天的厨房')
    .replace('光线：窗光从画面左侧照来，约5600K，光比约2:1。\n', '')
    .replace('双手攥着衣角', '“别开门”三个字堵在喉咙里');
  assert.deepEqual(checkKeyframes(parseDirection(frames), segments, [1, 2]), [
    '第01段：关键帧缺少「光线」',
    '第01段：入画的「爸爸」不在本段出场名单（小满）里，用名单里的称呼',
    '第02段：「关键帧画面瞬间」出现了台词里的「别开门」，视频模型会把它念出来；描述换个说法，台词不改',
    '第02段：「关键帧画面瞬间」用了引号，引号里的字会被视频模型念出来；去掉引号',
  ]);
  assert.deepEqual(checkKeyframes(new Map(), segments, [1]), ['第01段：没有写关键帧提示词']);
  const broken = direction
    .replace('镜头2：机位：同一机位，缓慢推近。站位与朝向：小满仍在水槽前，转身面朝画右的门。动作：小满回头看门，呼吸放轻。\n', '')
    .replace('说话时：她把杯子轻轻放进水槽，嘴唇抿紧。', '说话时：无。')
    .replace('小满：十岁女孩声，中高音区，咬字清楚\n爸爸：中年男声，低沉急促', '小满：十岁女孩声')
    .replace('小满：蹲下拨号 → 贴着手机听', '小满：蹲下拨号 → 贴着手机听\n妈妈：在门外等')
    .replace('机位：同一机位。站位与朝向：小满仍蹲在洗衣机旁', '站位与朝向：小满仍蹲在洗衣机旁')
    .replace('眼睛盯着门缝', '“别开门”三个字堵在喉咙里')
    .replace('洗衣机低低地嗡嗡响，手机听筒里传出微弱的人声。', '');
  assert.deepEqual(checkDirection(parseDirection(broken), segments, [1, 2]), [
    '第01段：剧本有 2 行，镜头写了 1 个，应一行一个、按顺序',
    '第01段：镜头1缺少「说话时」',
    '第02段：「小满」的声线和第01段写得不一样，同一个角色全片用同一句',
    '第02段：缺少「爸爸」的声线，一行写成「爸爸：中文声线」',
    '第02段：动作线的「妈妈」不在本段出场名单（小满）里，用名单里的称呼',
    '第02段：镜头2缺少「机位」',
    '第02段：缺少「声音」',
    '第02段：「镜头1的说话时」出现了台词里的「别开门」，视频模型会把它念出来；描述换个说法，台词不改',
    '第02段：「镜头1的说话时」用了引号，引号里的字会被视频模型念出来；去掉引号',
  ]);
  assert.deepEqual(checkDirection(parseDirection(direction), segments, [2]), [], 'only the wanted segments are checked');
  // The summary opens H3's summary section; a plan without one has nothing to put there.
  const unsummarized = direction.replace('### 概要\n小满在厨房水槽边放下杯子，回头盯着门。摄影机在小满左后方。\n', '');
  assert.deepEqual(checkDirection(parseDirection(unsummarized), segments, [1, 2]), ['第01段：缺少「概要」']);
  assert.deepEqual(checkDirection(new Map(), segments, [3]), ['第03段：分段剧本里没有这一段']);
});

test('the keyframe prompts and the director write only the trial segments and are checked against the script', () => {
  const doc = { id: 'canvas', connections: [], nodes: [
    { id: 'control', type: 'text', metadata: { redrawWorkflow: { steps: ['script', 'keyframePrompts', 'director'].map(stage => ({ stage, nodeId: stage })) },
      pluginData: { redrawMode: { trialSegments: [2] } } } },
    { id: 'script', type: 'text', metadata: { content: script } },
    { id: 'keyframePrompts', type: 'text', metadata: { content: keyframePlans.split('## 第02段')[0] } },
    { id: 'director', type: 'text', metadata: { content: direction.split('## 第02段')[0] } },
  ] };
  const frames = storyPlan(doc, workflowBinding(doc), 'keyframePrompts');
  assert.deepEqual(frames.check, { segments: [2] });
  assert.match(frames.instruction, /^本次只写 1 段：\n- 第02段：出场 小满\n\n/);
  assert.match(frames.instruction, /\n### 关键帧\n入画：/);
  assert.match(frames.instruction, /关键帧就是镜头1的第一帧/);
  doc.nodes[2].metadata.storyCheck = frames.check;
  assert.throws(() => validateTextOutput(doc, 'keyframePrompts'), error => /关键帧提示词没有通过检查/.test(error.message) && error.problems[0] === '第02段：没有写关键帧提示词');
  doc.nodes[2].metadata.content = keyframePlans;
  validateTextOutput(doc, 'keyframePrompts');
  const plan = storyPlan(doc, workflowBinding(doc), 'director');
  assert.deepEqual(plan.check, { segments: [2] });
  assert.match(plan.instruction, /^本次只写 1 段：\n- 第02段：出场 小满；剧本 2 行，写 2 个镜头；声线写 小满、爸爸/);
  assert.match(plan.instruction, /关键帧提示词已经定稿/);
  assert.match(plan.instruction, /镜头1：机位：…。站位与朝向：…。开口前：无。说话时：…。听的人：…。/);
  assert.doesNotMatch(plan.instruction, /### 关键帧/);
  doc.nodes[3].metadata.storyCheck = plan.check;
  assert.throws(() => validateTextOutput(doc, 'director'), error => /导演没有通过检查/.test(error.message) && error.problems[0] === '第02段：没有写导演方案');
  doc.nodes[3].metadata.content = direction;
  validateTextOutput(doc, 'director');
  doc.nodes[0].metadata.pluginData.redrawMode.trialSegments = [7];
  assert.throws(() => storyPlan(doc, workflowBinding(doc), 'director'), error => error.flowCode === 'trial-segments');
});
