import { assertSceneReferenceCoverage } from './reference-coverage.mjs';

export function readObject(text, label) {
  const source = String(text || '').trim().replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/, '');
  let value;
  try { value = JSON.parse(source); } catch { throw new Error(`${label}未交付完整JSON，请在原节点修正后继续`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}需要JSON对象`);
  return value;
}
const text = value => typeof value === 'string' && value.trim();
function unique(items, label) {
  if (!Array.isArray(items) || !items.length || items.some(item => !text(item.id)) || new Set(items.map(item => item.id)).size !== items.length) throw new Error(`${label}为空或编号重复`);
}
export function readTopics(content) {
  const { topics } = readObject(content, '选题候选'); unique(topics, '选题');
  for (const topic of topics) {
    if (!text(topic.title) || !text(topic.summary) || !['original', 'benchmark'].includes(topic.route)
      || ['facts', 'inferences', 'unknowns'].some(key => !Array.isArray(topic[key]) || topic[key].some(item => !text(item)))
      || !Array.isArray(topic.sources) || topic.sources.some(source => !source || !text(source.title)
        || !['T1', 'T1.5', 'T2'].includes(source.tier) || !text(source.evidence))) throw new Error(`选题${topic.id}的方向、来源或事实/推断/待核验项不完整`);
  }
  return topics;
}
export function readAssets(content) {
  const { assets } = readObject(content, '资产提示词');
  unique(assets, '资产');
  const ids = new Set(assets.map(a => a.id));
  for (const item of assets) {
    if (!['character', 'scene', 'prop'].includes(item.kind) || !text(item.name) || !text(item.prompt)
      || !Array.isArray(item.dependsOn) || item.dependsOn.some(id => !ids.has(id) || id === item.id)) throw new Error(`资产${item.id}的类型、名称、提示词或主图依赖不完整`);
  }
  const visited = new Set(), visiting = new Set();
  const visit = item => {
    if (visiting.has(item.id)) throw new Error('资产主图依赖形成循环');
    if (visited.has(item.id)) return;
    visiting.add(item.id); item.dependsOn.forEach(id => visit(assets.find(a => a.id === id)));
    visiting.delete(item.id); visited.add(item.id);
  };
  assets.forEach(visit);
  return assets;
}
export function readShots(content) {
  const { shots } = readObject(content, '导演分镜'); unique(shots, '镜头');
  for (const shot of shots) if (!text(shot.text) || !Array.isArray(shot.dialogue) || shot.dialogue.some(line => !text(line) || !shot.text.includes(line))
    || shot.sound !== undefined && (!Array.isArray(shot.sound) || shot.sound.some(line => !text(line) || !shot.text.includes(line)))
    || !Array.isArray(shot.assetIds) || !(Number.isFinite(shot.seconds) && shot.seconds > 0)) throw new Error(`镜头${shot.id}的正文、逐字台词、声音、资产或时长不完整`);
  return shots;
}
export function readFeed(content, storyboard, assetsContent) {
  const { units, handoff } = readObject(content, '投喂稿'); unique(units, '投喂单元');
  const shots = readShots(storyboard), assets = readAssets(assetsContent), assetIds = new Set(assets.map(a => a.id)), covered = [];
  for (const unit of units) {
    if (!Array.isArray(unit.shotIds) || !unit.shotIds.length || !text(unit.prompt) || !Array.isArray(unit.assetIds) || !Array.isArray(unit.voiceRoles)
      || unit.voiceRoles.some(role => !text(role)) || !(Number.isFinite(unit.seconds) && unit.seconds > 0)) throw new Error(`投喂单元${unit.id}字段不完整`);
    for (const id of unit.shotIds) {
      if (covered.includes(id)) throw new Error(`投喂稿重复了镜头${id}`);
      const shot = shots.find(s => s.id === id);
      if (!shot || shot.dialogue.some(line => !unit.prompt.includes(line))) throw new Error(`投喂单元${unit.id}没有逐字包含镜头${id}的台词`);
      const sound = shot.sound ?? [...shot.text.matchAll(/(?:^|\n)\s*声音[：:]\s*([^\n]+)/g)].map(match => match[1].trim());
      if (sound.some(line => !unit.prompt.includes(line))) throw new Error(`投喂单元${unit.id}没有逐字包含镜头${id}的声音正文`);
      if (shot.assetIds.some(asset => !unit.assetIds.includes(asset))) throw new Error(`投喂单元${unit.id}遗漏镜头${id}的资产`);
      covered.push(id);
    }
    const seconds = unit.shotIds.reduce((sum, id) => sum + shots.find(shot => shot.id === id).seconds, 0);
    if (Math.abs(seconds - unit.seconds) > 0.001) throw new Error(`投喂单元${unit.id}时长与所属镜头不一致`);
    if (unit.assetIds.some(id => !assetIds.has(id)) || new Set(unit.assetIds).size !== unit.assetIds.length) throw new Error(`投喂单元${unit.id}引用了不存在或重复的资产`);
    if (unit.referenceUsage !== undefined && (!unit.referenceUsage || typeof unit.referenceUsage !== 'object' || Array.isArray(unit.referenceUsage)
      || Object.entries(unit.referenceUsage).some(([id, purpose]) => !unit.assetIds.includes(id) || !text(purpose)))) throw new Error(`投喂单元${unit.id}的参考用途须对应本单元实际资产编号`);
  }
  if (covered.join('|') !== shots.map(s => s.id).join('|')) throw new Error('投喂稿未按原顺序完整覆盖分镜，或重复了镜头');
  assertSceneReferenceCoverage(units, assets, handoff);
  return units;
}
