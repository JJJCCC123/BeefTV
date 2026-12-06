import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFeed } from '../contracts.mjs';
import { unitVideoPrompt } from '../video-source.mjs';
import { assets, feed, fixture, shots } from './fixture.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';

function scenePlan() {
  const catalogue = structuredClone(assets), delivery = structuredClone(feed);
  catalogue.assets.push(
    { id: 'E02', kind: 'scene', name: '门口五视图', prompt: '同场景五个方向', dependsOn: ['E01'] },
    { id: 'E03', kind: 'scene', name: '开场站位', prompt: '蓝色人偶对应小明', dependsOn: ['E01'] },
  );
  return { catalogue, delivery };
}
const parse = (delivery, catalogue) => readFeed(JSON.stringify(delivery), JSON.stringify(shots), JSON.stringify(catalogue));

test('feed and native draft preparation report omitted scene derivatives before any generation', async t => {
  const { catalogue, delivery } = scenePlan();
  assert.throws(() => parse(delivery, catalogue), /E02（门口五视图）.*E03（开场站位）/);
  const f = await fixture(t);
  f.edit(doc => {
    const { stages } = workflowBinding(doc);
    stages.assets.metadata.content = JSON.stringify(catalogue);
    stages.storyboard.metadata.content = JSON.stringify(shots);
    stages.feed.metadata.content = JSON.stringify(delivery);
    stages.qc.metadata.content = '{"passed":true,"issues":[]}';
  });
  await assert.rejects(f.runtime.prepareVideoDrafts(), /遗漏已规划的场景派生参考/);
  assert.equal(f.submissions.length, 0);
  assert.equal(f.calls.filter(c => c.tool === 'canvas.generation.propose').length, 0);
});

test('bound layout and views carry their exact purposes into the video upload numbering', () => {
  const { catalogue, delivery } = scenePlan();
  const unit = delivery.units[0];
  unit.assetIds.push('E02', 'E03');
  unit.referenceUsage = { E02: '同一房间不同方向，不生成拼接画面', E03: '蓝色人偶对应小明，仅锁开场位置，不继承人偶外观' };
  assert.equal(parse(delivery, catalogue).length, 1);
  const prompt = unitVideoPrompt(unit, ['E03', 'C01', 'E01', 'E02'], catalogue.assets);
  assert(prompt.includes('参考1：开场站位（E03）；用途：蓝色人偶对应小明，仅锁开场位置，不继承人偶外观'));
  assert(prompt.includes('参考4：门口五视图（E02）；用途：同一房间不同方向，不生成拼接画面'));
  assert(prompt.includes('我回来了。'));
});

test('a layout can be bound only to its applicable opening without resetting a later unit', () => {
  const { catalogue, delivery } = scenePlan();
  const unit = delivery.units[0];
  delivery.units = [
    { ...unit, shotIds: ['S01'], seconds: 3, assetIds: [...unit.assetIds, 'E02', 'E03'] },
    { ...unit, id: 'U02', shotIds: ['S02'], seconds: 2, assetIds: [...unit.assetIds, 'E02'] },
  ];
  assert.equal(parse(delivery, catalogue).length, 2);
  assert(!delivery.units[1].assetIds.includes('E03'));
});

test('explicit upstream-only scene references require recorded reasons; other scenes are not auto-added', () => {
  const { catalogue, delivery } = scenePlan();
  catalogue.assets.push({ id: 'OTHER', kind: 'scene', name: '另一个场景', prompt: '未使用的另一个场景', dependsOn: [] });
  delivery.units[0].assetIds.push('E03');
  delivery.handoff = { sceneReferenceExemptions: [{ assetId: 'E02', reason: '五视图仅用于制作已挂载的站位图，本段不换机位' }] };
  assert.equal(parse(delivery, catalogue).length, 1);
  delivery.handoff.sceneReferenceExemptions[0].reason = ' ';
  assert.throws(() => parse(delivery, catalogue), /具体原因/);
});

test('reference purposes cannot name absent slots or overwrite required shot references', () => {
  const catalogue = structuredClone(assets), delivery = structuredClone(feed);
  delivery.units[0].referenceUsage = { missing: '不能引用不存在的图片' };
  assert.throws(() => parse(delivery, catalogue), /参考用途/);
  delete delivery.units[0].referenceUsage;
  delivery.units[0].assetIds = ['C01'];
  delivery.handoff = { sceneReferenceExemptions: [{ assetId: 'E01', reason: '不允许豁免镜头中的必需引用' }] };
  assert.throws(() => parse(delivery, catalogue), /遗漏镜头/);
});
