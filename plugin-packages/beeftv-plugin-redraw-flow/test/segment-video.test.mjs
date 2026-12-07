import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyframePrompt, outputSeconds, videoPrompt } from '../segment-video.mjs';
import { matchSegments, openingRefs, scriptCast } from '../segment-assets.mjs';
import { parseDirection } from '../director.mjs';
import { direction, keyframePlans, script } from './fixtures/segment-canvas.mjs';

const assets = { characters: [{ nodeId: 'girl', name: '小满' }], scenes: [{ nodeId: 'kitchen', name: '小满家厨房' }, { nodeId: 'laundry', name: '小满家洗衣房' }],
  props: [{ nodeId: 'phone', name: '小满的手机' }], voices: [{ nodeId: 'voice-girl', roles: ['小满'] }] };

test('the video length adds a one-second hold on the model grid, shrinking it only at the model maximum', () => {
  const grid = { min: 4, max: 15, step: 1 };
  // Spare time goes into acting before a line; the hold after the last line only keeps its last word from being cut.
  assert.equal(outputSeconds(6, grid), 7);
  assert.equal(outputSeconds(12.5, grid), 14);
  assert.equal(outputSeconds(14.5, grid), 15, 'the hold shrinks to fit the maximum');
  assert.equal(outputSeconds(15, grid), 15);
  assert.equal(outputSeconds(16, grid), null, 'a segment longer than the model maximum cannot be generated');
  assert.equal(outputSeconds(1, grid), 4, 'short segments take the model minimum');
  assert.equal(outputSeconds(6, { min: 5, max: 10, step: 5 }), 10);
  assert.equal(outputSeconds(9.5, { min: 5, max: 15, step: 5 }), 15, 'the grid rounds the hold up, never down');
});

test('the keyframe is the first frame of shot 1 as its prompt framed it, with only the people in frame', () => {
  const [first] = matchSegments(script, assets), plan = parseDirection(keyframePlans).get(1);
  const prompt = keyframePrompt({ ...first, ...openingRefs(first, plan.keyframe) }, plan.keyframe, scriptCast(script));
  assert.match(prompt, /^短剧第1段「回家」镜头1的第一帧。单张完整的写实剧照，不是拼贴、分格或三视图/);
  assert.match(prompt, /场景参考：@\[node:kitchen\]，只用来保持空间布局/);
  assert.match(prompt, /- 小满：@\[node:girl\]，十岁的小学生；两条短辫/);
  assert.match(prompt, /镜头：中景，平拍，摄影机在小满左后方，35mm，距约2米。\n画面瞬间：小满双手扶着水槽边/);
  assert.match(prompt, /画面里的人物只有小满，共 1 人，不多画别人。$/);
});

test('the video prompt is laid out the way H3 prompt polish writes it, the director per shot and the script lines in place', () => {
  const [, second] = matchSegments(script, assets), plans = parseDirection(direction);
  const ending = matchSegments(script.replace('| 3—6 | 小满回头看门。 | — | 呼吸放轻 |', '| 3—6 | 小满回头看门。 | — | 呼吸放轻 |\n\n**段尾：** 小满贴在门边。'), assets)[0];
  const prompt = videoPrompt(ending, plans.get(1), scriptCast(script), { keyframeId: 'key', seconds: 8, style: '写实真人电影短剧。' });
  assert.deepEqual(prompt.match(/^[a-z_]+:/gm), ['subject_definitions:', 'summary:', 'retention_analysis:', 'detailed_description:', 'overall_soundscape:', 'non_diegetic_music:']);
  assert.match(prompt, /^subject_definitions:\n<Subject 1>：小满（说话人 S1），十岁的小学生；两条短辫，外观完全参照人物设定图 @\[node:girl\]，设定图的分格和背景不得出现在画面里，外形与服装全段固定。声音：十岁女孩声，中高音区，咬字清楚。音色与节奏参照 @\[node:voice-girl\]。\n/);
  assert.match(prompt, /<Subject 2>：小满家厨房，空间、陈设、光线与材质完全参照 @\[node:kitchen\]；首帧构图、人物站位与光线以 @\[node:key\] 为准。/);
  assert.match(prompt, /summary:\n8 秒，2 个镜头硬切，白天，小满家厨房。小满在厨房水槽边放下杯子，回头盯着门。/);
  assert.match(prompt, /retention_analysis:\n<Subject 1>：fully_preserved 脸型、五官、发型与服装，全段不变。动作：放下杯子 → 回头盯着门。\n<Subject 2>：fully_preserved 空间、陈设、光线与材质，不增减陈设。首帧的构图、人物位置与光线状态完全参照 @\[node:key\]。/);
  assert.match(prompt, /@\[node:voice-girl\]：reference 只参考小满的音色与节奏，不复制原声。/);
  // The polish's whole-sequence acting direction, then the template's style line.
  assert.match(prompt, /detailed_description:\nActing direction for the whole sequence: nobody stands idle[^\n]*Small business never delays a line[^\n]*\n写实真人电影短剧。\n/);
  assert.match(prompt, /\[Shot 1\] 0–3s，画面从 @\[node:key\] 首帧开始。中景，摄影机在小满左后方约两米，固定机位。站位与朝向：小满站在水槽前，侧身对着门，门在画面右侧。\n/);
  assert.match(prompt, /→ 00:00\.000 起，小满 \(S1\) says in an off-screen voiceover: <d>\[Chinese\] 先别出声。<\/d> while the lips of 小满 remain completely closed\.独白时，她把杯子轻轻放进水槽，嘴唇抿紧。\n/);
  assert.match(prompt, /\[Shot 2\] At 00:03\.000，同一机位，缓慢推近。站位与朝向：小满仍在水槽前，转身面朝画右的门。\n→ 小满回头看门，呼吸放轻。这一镜没有人说话，嘴唇保持闭合/);
  assert.match(prompt, /→ 6–8 秒：镜头停住，无人说话，所有人嘴唇保持闭合；小满贴在门边。\n/);
  assert.match(prompt, /overall_soundscape:\n安静的厨房，水龙头滴水，杯子碰到不锈钢水槽。全片只有这 1 句台词，各说一次/);
  assert.match(prompt, /non_diegetic_music: N\/A\n\nNegative: extra characters, extra dialogue, lip movement during silence, studio backdrop visible/);
  assert.equal(prompt.match(/先别出声/g).length, 1, 'the line appears only inside <d></d>');
  assert.doesNotMatch(prompt, /怕被他听见|Inner emotion|Voice identity/, 'the Chinese inner thought would be read out; the polish drops the English notes');
  // Someone who is not in the clip is only heard; the girl reacts while her father speaks.
  const call = videoPrompt(second, plans.get(2), scriptCast(script), { keyframeId: 'key', seconds: 7 });
  assert.match(call, /\n爸爸（说话人 S2，只闻其声，不出现在画面里）：声音：中年男声，低沉急促。/);
  assert.match(call, /<Subject 3>：小满的手机，外形与材质完全参照 @\[node:phone\]。/);
  assert.match(call, /→ 00:00\.000 起，小满 \(S1\) 对着电话开口，她压低嗓子，眼睛盯着门缝：<d>\[Chinese\] 喂，110吗。<\/d> 说完嘴唇合上。/);
  assert.match(call, /→ 00:03\.000 起，电话里传来 爸爸 \(S2\) 的声音：<d>\[Chinese\] 你别开门。<\/d>\n→ 爸爸说话时，小满咬住下唇，一下下点头。/);
  assert.match(call, /全片只有这 2 句台词/);
  // A short beat before a line only when the director wrote one; the line then starts after it.
  const beat = parseDirection(direction.replace('镜头1：机位：近景，摄影机在小满正前方略低约一米，固定机位。站位与朝向：小满蹲在洗衣机旁，背靠墙，双手捧着手机。开口前：无。',
    '镜头1：机位：近景，摄影机在小满正前方略低约一米，固定机位。站位与朝向：小满蹲在洗衣机旁，背靠墙，双手捧着手机。开口前：她深吸一口气。')).get(2);
  assert.match(videoPrompt(second, beat, scriptCast(script), { keyframeId: 'key', seconds: 7 }), /→ 0–0\.8 秒：她深吸一口气。\n→ 00:00\.800 起，小满 \(S1\) 对着电话开口/);
});
