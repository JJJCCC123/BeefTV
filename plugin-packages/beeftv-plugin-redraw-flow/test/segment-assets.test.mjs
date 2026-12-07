import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchSegments, nameKeys, scriptCast, openingRefs } from '../segment-assets.mjs';

const segment = (index, place, cast, rows, frame = '小满站在水槽前。') => `## 第${String(index).padStart(2, '0')}段｜段${index}｜6秒
**时间地点：** ${place}
**出场：** ${cast}
**关键帧：** ${frame}

| 秒 | 画面 | 台词 | 表情 · 语气 · 内心 |
|---|---|---|---|
${rows.join('\n')}

**段尾：** 门锁着。
`;
const script = `# 片名

## 人物

| 称呼 | 身份 | 外观 |
|---|---|---|
| 小满 | 十岁的小学生 | 两条短辫，明黄色袜子 |
| 爸爸 | 小满的父亲 | 方框眼镜 |

` + segment(1, '白天，小满家厨房与洗衣房门口', '小满、陌生人', [
  '| 0—3 | 小满把杯子放进水槽。 | **小满（内心OS）：** 先别出声。 | 嘴唇闭紧 |',
  '| 3—6 | 陌生人背对厨房。 | — | 呼吸放轻 |',
]) + segment(2, '白天，小满家洗衣房', '小满', [
  '| 0—3 | 小满拿出手机，拧紧旋钮。 | **小满（电话）：** 喂，110吗。 | 声音压低 |',
  '| 3—6 | 小满贴着手机听。 | **爸爸（电话）：** 你别开门。 | 爸爸声音急促 |',
]);

const assets = {
  characters: [
    { nodeId: 'girl', name: '小满', aliases: ['我', '爸爸的女儿'] },
    { nodeId: 'father', name: '爸爸', aliases: [] },
    { nodeId: 'stranger', name: '陌生人', aliases: [] },
  ],
  scenes: [{ nodeId: 'kitchen', name: '小满家厨房与玄关' }, { nodeId: 'laundry', name: '小满家洗衣房' }],
  props: [{ nodeId: 'phone', name: '小满的求救手机' }, { nodeId: 'knob', name: '洗衣房门反锁旋钮' }, { nodeId: 'cup', name: '玻璃杯' }],
  voices: [{ nodeId: 'voice-girl', roles: ['小满'] }, { nodeId: 'voice-dad', roles: ['爸爸', '父亲'] }],
};

test('name keys reach the short word a script actually uses', () => {
  assert.ok(nameKeys('小满的求救手机').includes('手机'));
  assert.ok(nameKeys('小满家厨房与玄关').includes('小满家厨房'));
  assert.ok(nameKeys('洗衣房门反锁旋钮').includes('旋钮'));
  assert.ok(nameKeys('杯').every(key => key.length >= 2));
});

test('each segment gets its own on-screen cast, scenes, props and the voices of who speaks', () => {
  const [first, second] = matchSegments(script, assets);
  assert.deepEqual(first.characters.map(c => c.nodeId), ['girl', 'stranger']);
  assert.deepEqual(first.scenes.map(s => s.nodeId).sort(), ['kitchen', 'laundry']);
  // "杯子" in the script is not "玻璃杯": no shared two-character ending, so no guessed prop.
  assert.deepEqual(first.props, []);
  assert.deepEqual(first.voices.map(v => v.nodeId), ['voice-girl']);
  assert.deepEqual(first.problems, []);
  // The father only speaks on the phone: his voice is used, his picture is not.
  assert.deepEqual(second.characters.map(c => c.nodeId), ['girl']);
  assert.deepEqual(second.scenes.map(s => s.nodeId), ['laundry']);
  assert.deepEqual(second.props.map(p => p.nodeId), ['phone', 'knob']);
  assert.deepEqual(second.voices.map(v => [v.speaker, v.nodeId]), [['小满', 'voice-girl'], ['爸爸', 'voice-dad']]);
});

test('scenes extracted per cut as "地点——段名" follow the segment title, including a cut split in two', () => {
  const scenes = [{ nodeId: 's1', name: '厨房水槽与玄关——段1' }, { nodeId: 's2a', name: '洗衣房内部——段2，开门前' },
    { nodeId: 's2b', name: '洗衣房门口——段2，门已打开' }];
  const [first, second] = matchSegments(script, { ...assets, scenes });
  assert.deepEqual(first.scenes.map(s => s.nodeId), ['s1']);
  assert.deepEqual(second.scenes.map(s => s.nodeId), ['s2a', 's2b']);
});

test('a scene cut that lists the segments it covers serves exactly those segments', () => {
  const scenes = [{ nodeId: 'home', name: '小满家', segments: [1, 2] }, { nodeId: 'laundry', name: '小满家洗衣房', segments: [2] }];
  const [first, second] = matchSegments(script, { ...assets, scenes });
  assert.deepEqual(first.scenes.map(s => s.nodeId), ['home']);
  assert.deepEqual(second.scenes.map(s => s.nodeId), ['home', 'laundry']);
});

const frame = (visible, moment) => ({ visible, scene: '洗衣房', camera: '中景', moment, light: '顶灯' });

test('the keyframe carries a prop the previous segment ended holding, even if its frame does not name it', () => {
  const text = segment(1, '白天，小满家洗衣房', '小满', ['| 0—3 | 小满拿出手机。 | — | 屏住呼吸 |']).replace('门锁着。', '小满右手握着手机。')
    + segment(2, '白天，小满家洗衣房', '小满', ['| 0—3 | 小满贴着手机听。 | — | 屏住呼吸 |']);
  const [first, second] = matchSegments(text, assets);
  assert.deepEqual(openingRefs(first, frame(['小满'], '小满站着。')).props, []);
  assert.deepEqual(openingRefs(second, frame(['小满'], '小满蹲在洗衣机旁。')).props.map(p => p.nodeId), ['phone']);
});

test('an alias never claims another character, and a missing picture is reported by name', () => {
  const text = segment(1, '白天，客厅', '爸爸、民警', ['| 0—3 | 爸爸进门。 | — | 松了口气 |']);
  const [only] = matchSegments(text, assets);
  assert.deepEqual(only.characters.map(c => c.nodeId), ['father']);
  assert.deepEqual(only.problems, ['第01段出场的「民警」没有对应的人物图', '第01段的「客厅」没有对应的场景图']);
});

test('props are dropped from the end first when the model has too few image slots', () => {
  const [, second] = matchSegments(script, assets, { images: 4 });
  // Slot 1 is the keyframe; girl and laundry take two more, so one prop fits.
  assert.deepEqual(second.props.map(p => p.nodeId), ['phone']);
  assert.deepEqual(second.droppedProps.map(p => p.nodeId), ['knob']);
  assert.deepEqual(second.problems, []);
  const [crowded] = matchSegments(script, assets, { images: 3 });
  assert.match(crowded.problems[0], /人物和场景参考共 4 张，超过模型可用的 2 张/);
});

test('a cut sheet sends face and costume; with too few slots the costume goes before any face or scene', () => {
  const crops = { girl: { face: 'girl-face', costume: 'girl-costume' }, stranger: { face: 'stranger-face', costume: 'stranger-costume' } };
  const [first] = matchSegments(script, assets, { images: 8, crops });
  assert.deepEqual(first.characters.map(c => [c.nodeId, c.face, c.costume]),
    [['girl', 'girl-face', 'girl-costume'], ['stranger', 'stranger-face', 'stranger-costume']]);
  // Six slots less the keyframe and two scenes leave three: both faces fit, and only the first costume.
  const [tight] = matchSegments(script, assets, { images: 6, crops });
  assert.deepEqual(tight.characters.map(c => [c.face, c.costume]), [['girl-face', 'girl-costume'], ['stranger-face', undefined]]);
  assert.deepEqual(tight.problems, []);
  // A sheet that was not cut is sent whole.
  const [whole] = matchSegments(script, assets, { images: 8, crops: { girl: crops.girl } });
  assert.deepEqual(whole.characters.map(c => [c.nodeId, c.face]), [['girl', 'girl-face'], ['stranger', undefined]]);
});

test('the keyframe uses only the people the director put in frame, the props it names and the first scene', () => {
  const text = segment(1, '白天，小满家洗衣房', '小满、爸爸', ['| 0—3 | 爸爸推门进来。 | — | 松了口气 |'], '小满蹲在洗衣机旁，手机贴着耳朵。');
  const [match] = matchSegments(text, { ...assets, scenes: [{ nodeId: 'a', name: '洗衣房——段1，开门前' }, { nodeId: 'b', name: '洗衣房——段1，门已打开' }] });
  assert.deepEqual(match.characters.map(c => [c.nodeId, c.role]), [['girl', '小满'], ['father', '爸爸']]);
  const opening = openingRefs(match, frame(['小满'], '小满蹲在洗衣机旁，手机贴着耳朵。'));
  assert.deepEqual(opening.characters.map(c => c.nodeId), ['girl']);
  assert.deepEqual(opening.scenes.map(s => s.nodeId), ['a']);
  assert.deepEqual(opening.props.map(p => p.nodeId), ['phone']);
  // Nobody in frame means an empty room, not the whole cast.
  assert.deepEqual(openingRefs(match, frame([], '洗衣房门缓缓打开。')).characters, []);
  // The role is the segment's own name for the person, even when the picture is named differently.
  const withDad = { ...assets, characters: [...assets.characters, { nodeId: 'dad', name: '小满的父亲', aliases: ['女孩的父亲'] }] };
  const [short] = matchSegments(segment(1, '白天，小满家洗衣房', '小满、女孩的父亲', ['| 0—3 | 父亲开口。 | — | — |']), withDad);
  assert.deepEqual(openingRefs(short, frame(['小满', '女孩的父亲'], '两人隔着门。')).characters.map(c => c.nodeId), ['girl', 'dad']);
});

test('the script cast table gives each subject its look', () => {
  assert.deepEqual(scriptCast(script), [
    { name: '小满', identity: '十岁的小学生', look: '两条短辫，明黄色袜子' },
    { name: '爸爸', identity: '小满的父亲', look: '方框眼镜' },
  ]);
});
