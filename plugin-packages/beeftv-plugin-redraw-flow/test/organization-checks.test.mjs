import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOrganization, checkNovel, checklistLines, compareChecklists, normalizeSpeechText } from '../organization-checks.mjs';
import { planFrames } from '../recognition-media.mjs';

export const raw = { duration: 2, audio: [{ index: 1, start: 0, end: 2, text: '喂，是110吗？' }],
  shots: [{ index: 1, start: 0, end: 2, narrativeText: [{ text: '有一天他回到了庙里' }] }] };
export const checklist = '## 人物\n- 母亲：白发\n\n## 原声文案\n1. 母亲（现场对白）：喂，是110吗？\n   [原片 0.0—2.0 秒]\n\n'
  + '## 原片镜头\n1. 0.0—2.0 秒｜庙内｜入画 母亲：【近景】母亲站着。\n\n## 画面旁白字\n1. 0.0—2.0 秒：有一天他回到了庙里\n\n## 故事事实\n1. 母亲站着。\n';

test('a complete checklist preserves all heard text, measured shots and narrative captions', () => {
  assert.equal(checkOrganization(checklist, raw).passed, true);
  assert.equal(checklistLines(checklist)[0].text, '喂，是110吗？');
});
test('normalizing punctuation does not turn 110 into 幺幺零 or silently delete either text', () => {
  const result = checkOrganization(checklist.replace('喂，是110吗？', '喂，是幺幺零吗？'), raw);
  assert.equal(result.passed, false);
  assert.match(result.problems.join('\n'), /缺字：110/);
  assert.equal(raw.audio[0].text, '喂，是110吗？');
});
test('missing words, repeated speech, missing captions, altered shot times and malformed headings all fail', () => {
  for (const text of [checklist.replace('喂，是110吗？','喂？'), checklist.replace('0.0—2.0 秒｜','0.0—1.9 秒｜'),
    checklist.replace('## 原声文案','## 原声'), checklist.replace('1. 0.0—2.0 秒：有一天他回到了庙里','')]) {
    assert.equal(checkOrganization(text, raw).passed, false);
  }
  const repeated = structuredClone(raw); repeated.audio[0].text += '喂，是110吗？';
  assert.equal(checkOrganization(checklist, repeated).passed, false);
});
test('song text counts as heard words but a narrative caption never substitutes for speech', () => {
  const source = structuredClone(raw); source.audio[0].text = '喂，是110吗？山河。';
  assert.equal(checkOrganization(checklist.replace('## 故事事实','## 背景歌曲\n1. 1.0—2.0 秒：山河。\n\n## 故事事实'), source).passed, true);
  assert.equal(checkOrganization(checklist, source).passed, false);
});
test('only explicitly documented adjacent ASR boundary duplicates may be omitted from the checklist', () => {
  const source=structuredClone(raw);
  source.audio=[{index:1,start:0,end:1,text:'喂，是110吗？'},{index:2,start:1,end:2,text:'喂，是110吗？'}];
  assert.equal(checkOrganization(checklist,source).passed,false);
  const explained=checklist+'\n## 待核实\n- 相邻音频分段交界处重复识别“喂，是110吗？”，去掉后一段的一份。';
  assert.equal(checkOrganization(explained,source).passed,true);
  assert.equal(source.audio[1].text,'喂，是110吗？');
  source.audio[1].text='妈哪都不去。';
  assert.equal(checkOrganization(explained,source).passed,false);
  source.audio[1].text='喂，是110吗？';source.audio[1].start=1.3;
  assert.equal(checkOrganization(explained,source).passed,false);
});
test('novel check counts only quoted words and reports the source sentence and missing characters', () => {
  assert.equal(checkNovel('母亲说道：“喂，是110吗？”', checklist).passed, true);
  assert.equal(checkNovel('喂，是110吗？母亲拨了电话。', checklist).passed, false);
  const changed = checkNovel('母亲问：“喂，是幺幺零吗？”', checklist);
  assert.equal(changed.passed, false);
  assert.deepEqual(changed.omissions, [{ line: 1, text: '喂，是110吗？', missingText: '110', characterPositions: [3, 4, 5] }]);
  assert.match(changed.problems[0], /第 1 句.*110.*原句：喂，是110吗/);
  const two = checklist.replace('## 原片镜头','2. 母亲（现场对白）：谢谢。\n   [原片 1.0—2.0 秒]\n\n## 原片镜头');
  assert.equal(checkNovel('“谢谢。”“喂，是110吗？”', two).passed, false);
  assert.deepEqual(checkNovel('“喂，是110吗？”', two).omissions.map(o => [o.line, o.missingText]), [[2, '谢谢']]);
});
test('novel ignores punctuation, quote boundaries, added quoted songs and intervening quoted words', () => {
  const source = checklist.replace('喂，是110吗？', '谢谢你，不碍事。');
  const novel = '歌声响起：“山河”。母亲说：“谢谢你。”旁人答：“不碍事！”';
  assert.equal(checkNovel(novel, source).passed, true);
  assert.equal(checkNovel('“谢谢”“歌声”“你。”「不碍事！」', source).passed, true);
  assert.equal(novel, '歌声响起：“山河”。母亲说：“谢谢你。”旁人答：“不碍事！”');
  for (const quoted of ['“喂！是110吗。”', '「喂是110吗」', '『喂，是110吗。』', '‘喂是110吗’', '"喂是110吗"', "'喂是110吗'", '“喂，\n是110吗。”']) {
    assert.equal(checkNovel(quoted, checklist).passed, true, quoted);
  }
  assert.equal(normalizeSpeechText(' 喂，是110吗？\n'), '喂是110吗');
  assert.equal(checkOrganization(checklist.replace('喂，是110吗？', '喂！是110吗。'), raw).passed, true);
});
test('novel retains repeated words and cannot substitute nonquoted narration for missing quoted speech', () => {
  const source = checklist.replace('喂，是110吗？', '有有大圣保佑我。');
  assert.equal(checkNovel('“有大圣保佑我。”', source).passed, false);
  assert.equal(checkNovel('“有有大圣”，保佑我。', source).passed, false);
  assert.equal(checkNovel('“有有大圣”“保佑我。”', source).passed, true);
});
test('run comparison accepts identical words across split lines, speakers and different background songs', () => {
  const first = checklist.replace('喂，是110吗？', '谢谢你，不碍事。') + '\n## 背景歌曲\n1. 1.0—2.0 秒：前生不如烟。';
  const second = checklist.replace('1. 母亲（现场对白）：喂，是110吗？\n   [原片 0.0—2.0 秒]',
    '1. 母亲（现场对白）：谢谢你！\n   [原片 0.0—1.0 秒]\n2. 儿子（现场对白）：不碍事。\n   [原片 1.0—2.0 秒]')
    + '\n## 背景歌曲\n1. 1.0—2.0 秒：仙神不入眼。';
  const result = compareChecklists(first, second);
  assert.equal(result.passed, true);
  assert.deepEqual([result.firstCharacters, result.secondCharacters, result.firstUtterances, result.secondUtterances], [6, 6, 1, 2]);
  assert.deepEqual(result.segmentation, [{ afterCharacter: 3, firstAfterLine: null, secondAfterLine: 1 }]);
  assert.deepEqual(result.speakers, [{ firstLine: 1, secondLine: 2, text: '不碍事', firstSpeaker: '母亲', secondSpeaker: '儿子' }]);
  assert.equal(result.songs.same, false);
  for (const changed of ['谢谢您，不碍事。', '谢谢你，碍事。', '不碍事，谢谢你。']) {
    assert.equal(compareChecklists(first, first.replace('谢谢你，不碍事。', changed)).passed, false);
  }
});
test('sampling keeps one program shot per cut and long-shot gaps under three seconds', () => {
  const shots = planFrames([1, 4, 10], 40);
  assert.deepEqual(shots.map(s => s.frames.length), [1, 2, 3, 11]);
  for (const shot of shots) {
    assert.ok(shot.frames.every(f => f.time > shot.start && f.time < shot.end));
    for (let i = 1; i < shot.frames.length; i++) assert.ok(shot.frames[i].time - shot.frames[i - 1].time <= 3);
  }
});
