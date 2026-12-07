import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSegments, checkSegments, segmentDialogue, transcriptLines, transcriptDialogue, dialogueChars, retimeSegments, resolveSegmentLength } from '../segment-script.mjs';
import { transcriptText } from '../recognition-direct.mjs';

const good = `# 钥匙

## 第01段｜撞见小偷｜14秒
**时间地点：** 傍晚，小诺家客厅
**出场：** 小诺、陌生男人
**首帧：** 中景。小诺推开门，看见陌生男人弯腰翻电视柜抽屉。

| 秒 | 画面 | 台词 | 表情 · 语气 · 内心 |
|---|---|---|---|
| 0—3 | 小诺推门进屋，愣在门口 | **小诺（内心OS）：** 他是谁？是小偷！ | 瞳孔一缩，嘴唇紧闭 |
| 3—4.5 | 男人猛地直起身 | — | 只有抽屉滑轨声 |
| 4.5—11 | 小诺攥紧钥匙，挤出笑 | **小诺：** 叔叔，你是帮我爸爸来拿文件的吗？ | 声音发细，嘴角硬撑着往上提 |
| 11—14 | 男人愣了一下，点头 | **陌生男人：** 嗯，对。 | 眉头还皱着 |

**段尾：** 男人点头的中近景。

## 第02段｜回房反锁｜10秒
**时间地点：** 傍晚，小诺卧室门口
**出场：** 小诺
**首帧：** 小诺背对客厅，走向卧室门。

| 秒 | 画面 | 台词 | 表情 · 语气 · 内心 |
|---|---|---|---|
| 0—6 | 小诺进门，轻轻反锁 | **小诺（内心OS）：** 不能跑，先把门锁上。 | 手在抖 |
| 6—10 | 小诺捂住嘴靠着门 | — | 屏住呼吸 |
`;

test('parses segments, rows, speakers and inner-OS lines', () => {
  const segments = parseSegments(good);
  assert.equal(segments.length, 2);
  assert.deepEqual(segments.map(s => s.seconds), [14, 10]);
  assert.equal(segments[0].cast, '小诺、陌生男人');
  assert.match(segments[0].firstFrame, /推开门/);
  assert.deepEqual(segments[0].rows[0], { ...segments[0].rows[0], speaker: '小诺', kind: '内心OS', line: '他是谁？是小偷！', start: 0, end: 3 });
  assert.equal(segments[0].rows[1].line, undefined);
  assert.equal(segments[0].rows[3].kind, '对白');
  assert.equal(segmentDialogue(segments), '他是谁是小偷叔叔你是帮我爸爸来拿文件的吗嗯对不能跑先把门锁上');
  const { problems, totalSeconds } = checkSegments(segments, { sourceSeconds: 22 });
  assert.equal(totalSeconds, 24);
  assert.deepEqual(problems, []);
  assert.match(checkSegments(segments, { sourceSeconds: 12 }).problems[0], /总时长 24 秒，超出原片 12 秒/);
  assert.deepEqual(checkSegments(segments, { sourceSeconds: 12, verbatimSource: true }).problems, [], 'verbatim original lines take what they take');
});

test('reports total length, crowded dialogue, gaps, oversize segments and missing fields', () => {
  const crowded = good.replace('| 11—14 | 男人愣了一下，点头 | **陌生男人：** 嗯，对。', '| 11—14 | 男人愣了一下，点头 | **陌生男人：** 对，你爸爸在外面跟客户签合同，叫我来取。')
    .replace('| 6—10 |', '| 6.5—17 |').replace('**首帧：** 小诺背对客厅，走向卧室门。\n', '');
  const { problems } = checkSegments(parseSegments(crowded), { sourceSeconds: 15 });
  assert(problems.some(p => /第01段：11—14 秒的台词有 \d+ 字/.test(p)));
  assert(problems.some(p => /第02段：6\.5—17 秒与上一行不衔接/.test(p)));
  assert(problems.some(p => /第02段：17 秒，超过单段上限 15 秒/.test(p)));
  assert(problems.some(p => /第02段：缺少「关键帧」/.test(p)));
  assert(problems.some(p => /总时长 31 秒，超出原片 15 秒的 ±20%/.test(p)));
});

test('recognition and rewrite transcripts expose the same dialogue list for verbatim checks', () => {
  const recognized = transcriptText({ speakers: [{ id: 's1', label: '女孩' }, { id: 's2', label: '小偷' }],
    utterances: [{ id: 'u1', speakerId: 's1', kind: '内心OS', text: '他是谁，是小偷', uncertainty: '语气待核', start: 1, end: 2.5 },
      { id: 'u2', speakerId: 's2', kind: '现场对白', text: '嗯，对。' }],
    shots: [{ start: 0, end: 3, picture: '女孩推门。' }],
    events: [{ description: '1. 女孩推门。', utteranceIds: [] }] });
  const lines = transcriptLines(recognized);
  assert.deepEqual(lines, [{ speaker: '女孩', kind: '内心OS', line: '他是谁，是小偷' }, { speaker: '小偷', kind: '现场对白', line: '嗯，对。' }]);
  assert.equal(dialogueChars(lines), 8);
  const rewrite = '## 改写思路\n换成补习班门口。\n\n## 人物\n- 小诺：十岁\n\n## 原声文案\n1. 小诺（内心OS）：他是谁？是小偷！\n2. 小诺：叔叔，你是帮我爸爸来拿文件的吗？\n\n## 故事事实\n1. 小诺推门。\n';
  assert.equal(transcriptDialogue(transcriptLines(rewrite)), '他是谁是小偷叔叔你是帮我爸爸来拿文件的吗');
  assert.equal(transcriptLines(rewrite)[1].kind, '对白');
});

test('retiming replaces padded model seconds with tight speech-rate times and keeps every word', () => {
  const retimed = retimeSegments(good);
  const segments = parseSegments(retimed);
  // A spoken row is its characters at 4 per second, rounded up to half a second, at least 1.5 s: H3 says a
  // line again when its row has spare time. Silent rows keep 1.5–3 s.
  assert.deepEqual(segments[0].rows.map(r => [r.start, r.end]), [[0, 1.5], [1.5, 3], [3, 6.5], [6.5, 8]]);
  assert.deepEqual(segments[1].rows.map(r => [r.start, r.end]), [[0, 2], [2, 5]]);
  assert.match(retimed, /## 第01段｜撞见小偷｜8秒/);
  assert.match(retimed, /## 第02段｜回房反锁｜5秒/);
  assert.equal(segmentDialogue(segments), segmentDialogue(parseSegments(good)));
  assert.equal(retimed.replace(/\d+(?:\.\d+)?/g, '#'), good.replace(/\d+(?:\.\d+)?/g, '#'));
  assert.deepEqual(checkSegments(segments).problems, []);
});

test('a table with its own column names and written-out seconds reads the same, and retiming writes the plain form', () => {
  // A model draft that the program would otherwise send back forty times for cosmetics it rewrites anyway.
  const written = good.replaceAll('| 秒 | 画面 |', '| 时间 | 画面 |').replace('| 0—3 |', '| 0-3秒 |').replace('| 3—4.5 |', '| 3秒–4.5秒 |');
  assert.deepEqual(parseSegments(written), parseSegments(good).map((segment, i) => i ? segment
    : { ...segment, rows: segment.rows.map((row, r) => ({ ...row, seconds: parseSegments(written)[0].rows[r].seconds })) }));
  assert.deepEqual(checkSegments(parseSegments(written)).problems, []);
  assert.match(retimeSegments(written), /\| 0—1\.5 \| 小诺推门进屋/);
  assert.match(retimeSegments(written), /\| 1\.5—3 \| 男人猛地直起身/);
});

test('segment length follows the billing preset, capped by the video model maximum minus the tail', () => {
  assert.deepEqual(resolveSegmentLength({ preset: 'perSecond' }, 30), { min: 10, max: 15, capped: false, note: '' });
  assert.deepEqual(resolveSegmentLength({ preset: 'perCall' }, 30), { min: 15, max: 27, capped: true, note: '所选视频模型最长 30 秒，扣除 3 秒收尾后每段最长 27 秒' });
  const local = resolveSegmentLength({ preset: 'perCall' }, 15);
  assert.deepEqual([local.min, local.max, local.capped], [12, 12, true]);
  assert.deepEqual(resolveSegmentLength({ preset: 'custom', min: 8, max: 12 }, 30), { min: 8, max: 12, capped: false, note: '' });
  assert.throws(() => resolveSegmentLength({ preset: 'custom', min: 12, max: 8 }, 30), /最长不小于最短/);
  assert.deepEqual(resolveSegmentLength({}, undefined), { min: 10, max: 15, capped: false, note: '' });
});

test('per-call length asks to merge a short segment that continues in the same place', () => {
  const sameRoom = good.replace('**时间地点：** 傍晚，小诺卧室门口', '**时间地点：** 傍晚，小诺家客厅');
  const merge = checkSegments(parseSegments(sameRoom), { minSegmentSeconds: 15, maxSegmentSeconds: 28 }).problems;
  assert(merge.some(p => /第01段：只有 14 秒，和下一段在同一地点，合并后 24 秒不超过 28 秒，应合成一段/.test(p)));
  assert.deepEqual(checkSegments(parseSegments(good), { minSegmentSeconds: 15, maxSegmentSeconds: 28 }).problems, []);
  assert.deepEqual(checkSegments(parseSegments(sameRoom), { minSegmentSeconds: 15, maxSegmentSeconds: 20 }).problems, []);
});

test('a description that repeats three characters of a line, or uses quotes, is sent back; names never count', () => {
  const echoed = good.replace('| 0—3 | 小诺推门进屋，愣在门口 |', '| 0—3 | 小诺推门进屋，认出是小偷 |')
    .replace('只有抽屉滑轨声', '抽屉“哗啦”一响')
    .replace('**陌生男人：** 嗯，对。', '**陌生男人：** 嗯，陌生男人就是我。')
    .replace('| 3—4.5 | 男人猛地直起身 |', '| 3—4.5 | 陌生男人猛地直起身 |');
  assert.deepEqual(checkSegments(parseSegments(echoed)).problems, [
    '第01段：「0—3 秒的画面」出现了台词里的「是小偷」，视频模型会把它念出来；描述换个说法，台词不改',
    '第01段：「3—4.5 秒的表情」用了引号，引号里的字会被视频模型念出来；去掉引号',
  ]);
});

test('whoever speaks on camera is named in the keyframe; inner thoughts, phone voices and narrators are not', () => {
  // The source trial: the police speak from behind a door that opens mid-segment, so the video put them in the room.
  const door = good.replace('**首帧：** 中景。小诺推开门，看见陌生男人弯腰翻电视柜抽屉。', '**首帧：** 中景。小诺站在门内，手放在锁扣上。');
  assert.deepEqual(checkSegments(parseSegments(door)).problems, ['第01段：陌生男人在本段当面说话，关键帧里要看得见，并用出场名单里的称呼写明；要隔着门出场的，让门在上一段结尾打开']);
  const heard = door.replace('**陌生男人：** 嗯，对。', '**陌生男人（画外）：** 嗯，对。');
  assert.deepEqual(checkSegments(parseSegments(heard)).problems, [], 'an off-screen voice and the inner thought of 小诺 need no one in frame');
  const phone = door.replace('**陌生男人：** 嗯，对。', '**陌生男人（电话对白）：** 嗯，对。');
  assert.deepEqual(checkSegments(parseSegments(phone)).problems, []);
});

test('free-form dialogue and missing segment headings are rejected', () => {
  const loose = good.replace('**小诺：** 叔叔，你是帮我爸爸来拿文件的吗？', '小诺说：叔叔你是来拿文件的吗');
  assert(checkSegments(parseSegments(loose)).problems.some(p => /没有写成「\*\*人物：\*\* 台词」/.test(p)));
  assert.match(checkSegments(parseSegments('第一场 客厅\n小诺：你好')).problems[0], /没有找到/);
});
