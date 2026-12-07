import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScript, parseShotTable } from '../shot-script.mjs';
import { mergePieces, transcriptText } from '../shot-table.mjs';
import { parseSegments, segmentDialogue, transcriptDialogue, transcriptLines } from '../segment-script.mjs';
import { matchSegments } from '../segment-assets.mjs';

const recognition = [
  '## 人物', '- 母亲：七十多岁，花白发髻', '- 儿子：络腮胡，灰短袖', '- 大圣：金甲猴面神将', '',
  '## 原声文案',
  '1. 母亲（现场对白）：大圣。', '   [原片 0—1.5 秒]',
  '2. 儿子（现场对白）：妈，你要去哪儿啊？', '   [原片 5—7 秒]',
  '3. 母亲（现场对白）：妈哪儿都不去。来，穿上齐天大圣的衣服，就没人敢欺负你了。', '   [原片 7.2—9 秒]',
  '4. 大圣（画外对白）：俺老孙生于天地，无父无母。今日便借你这痴儿微命。', '   [原片 20.5—27 秒]', '',
  '## 原片镜头',
  '1. 0—1.5 秒｜白天，大圣庙殿内：【仰拍全景】金色神像立在供桌后。',
  '2. 1.5—5 秒｜白天，大圣庙殿内｜入画 母亲：【近景】母亲合十仰望。',
  '3. 5—7 秒｜白天，大圣庙殿内｜入画 母亲、儿子：【中景】儿子从右侧走进来。',
  '4. 7—9 秒｜白天，大圣庙殿内｜入画 母亲、儿子：【中近景】母亲拿起披风。',
  '5. 9—14 秒｜白天，街头｜入画 儿子：【全景】儿子在人群中间挥棒。',
  '6. 14—20 秒｜白天，街头｜入画 儿子：【中景】路人递来包子。',
  '7. 20—22 秒｜夜晚，火场内｜入画 大圣：【中景】神将站在火里。',
  '8. 22—24 秒｜夜晚，火场内｜入画 母亲：【俯拍近景】母亲蜷在木料间。',
  '9. 24—27 秒｜夜晚，火场内｜入画 母亲、大圣：【过肩】神将站在母亲面前。', '',
  '## 故事事实', '1. 母亲求大圣保佑儿子。', ''].join('\n');

const built = (max = 15, text = recognition) => parseSegments(buildScript({ table: parseShotTable(text), lines: transcriptLines(text), maxSeconds: max }));

test('one place is one video, every source shot keeps its place in line and every line is said once', () => {
  const segments = built();
  assert.deepEqual(segments.map(segment => [segment.index, segment.title, segment.place, segment.cast]), [
    [1, '大圣庙殿内', '白天，大圣庙殿内', '母亲、儿子'], [2, '街头', '白天，街头', '儿子'], [3, '火场内', '夜晚，火场内', '母亲、大圣']]);
  assert.equal(segmentDialogue(segments), transcriptDialogue(transcriptLines(recognition)));
  // A silent shot keeps its source length; the opening frame and the ending are the first and last shots.
  assert.deepEqual(segments[1].rows.map(row => [row.start, row.end, row.picture, row.line]), [
    [0, 5, '【全景】儿子在人群中间挥棒。', undefined], [5, 11, '【中景】路人递来包子。', undefined]]);
  assert.equal(segments[0].firstFrame, '【仰拍全景】金色神像立在供桌后。');
  assert.equal(segments[2].ending, '神将站在母亲面前。');
});

test('a shot grows only when its lines need longer, and a line over several shots is cut at its sentence ends', () => {
  const [temple, , fire] = built();
  // Shot 4 lasts 2 s in the source; its line needs 6 s at the video model's speaking rate.
  assert.deepEqual(temple.rows.map(row => [row.start, row.end, row.line]), [
    [0, 1.5, '大圣。'], [1.5, 5, undefined], [5, 7, '妈，你要去哪儿啊？'],
    [7, 13, '妈哪儿都不去。来，穿上齐天大圣的衣服，就没人敢欺负你了。']]);
  // The off-screen line ran over three shots: each shot gets a sentence, so the cut-aways are not left silent.
  assert.deepEqual(fire.rows.map(row => [row.speaker, row.kind, row.line]), [
    ['大圣', '画外对白', '俺老孙生于天地，无父无母。'], ['大圣', '画外对白', '今日便借你这痴儿微命。'], [undefined, undefined, undefined]]);
});

test('a long stay in one place is divided evenly at shot changes, never inside a shot', () => {
  const segments = built(8);
  assert.deepEqual(segments.map(segment => [segment.place, segment.rows.length, segment.seconds]), [
    ['白天，大圣庙殿内', 3, 7], ['白天，大圣庙殿内', 1, 6], ['白天，街头', 1, 5], ['白天，街头', 1, 6], ['夜晚，火场内', 2, 5.5], ['夜晚，火场内', 1, 3]]);
});

test('polished lines replace the wording only; a different number of lines is refused', () => {
  const table = parseShotTable(recognition), lines = transcriptLines(recognition);
  const polished = lines.map((line, i) => i === 1 ? { ...line, line: '妈，您这是要上哪儿？' } : line);
  assert.match(buildScript({ table, lines: polished, maxSeconds: 12 }), /\*\*儿子（现场对白）：\*\* 妈，您这是要上哪儿？/);
  assert.throws(() => buildScript({ table, lines: lines.slice(1), maxSeconds: 12 }), /上游台词有 3 句，原片识别有 4 句/);
  assert.throws(() => buildScript({ table: parseShotTable('## 原声文案\n1. 母亲（现场对白）：大圣。\n'), lines, maxSeconds: 12 }), /没有「## 原片镜头」/);
});

test('the recognition text carries each shot place and visible people, and the built script finds their images by name', () => {
  const text = transcriptText(mergePieces([{ piece: { index: 1, start: 0, end: 6 }, value: {
    speakers: [{ id: 's1', label: '母亲', look: '花白发髻' }, { id: 's2', label: '儿子', look: '络腮胡' }],
    utterances: [{ id: 'u1', speakerId: 's1', kind: '现场对白', text: '妈哪儿都不去。', start: 1, end: 3 }],
    shots: [{ start: 0, end: 4, framing: '近景', picture: '母亲抬手抹泪。', place: '白天，大圣庙殿内', people: ['s1'] },
      { start: 4, end: 6, framing: '全景', picture: '空荡的街口。', place: '白天：街头', people: [] }],
    events: [] } }], { cuts: [] }));
  assert.match(text, /1\. 0—4 秒｜白天，大圣庙殿内｜入画 母亲：【近景】母亲抬手抹泪。\n2\. 4—6 秒｜白天 街头：【全景】空荡的街口。/);
  const script = buildScript({ table: parseShotTable(text), lines: transcriptLines(text), maxSeconds: 12 });
  assert.match(script, /^## 人物\n\| 称呼 \| 身份 \| 外观 \|\n\|---\|---\|---\|\n\| 母亲 \|  \| 花白发髻 \|\n\| 儿子 \|  \| 络腮胡 \|\n\n## 场景\n白天，大圣庙殿内\n白天 街头$/m);
  const [temple, street] = matchSegments(script, { characters: [{ nodeId: 'card-mother', name: '母亲' }], scenes: [{ nodeId: 'temple', name: '大圣庙殿内' }, { nodeId: 'street', name: '街头' }] });
  assert.deepEqual([temple.characters.map(item => item.nodeId), temple.scenes.map(item => item.nodeId), temple.problems], [['card-mother'], ['temple'], []]);
  // A shot with nobody in it asks for no person's image.
  assert.deepEqual([street.characters, street.scenes.map(item => item.nodeId), street.problems], [[], ['street'], []]);
});
