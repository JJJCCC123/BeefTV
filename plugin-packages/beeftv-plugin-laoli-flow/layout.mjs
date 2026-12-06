import { benchmarkPosition } from './benchmark-layout.mjs';

const production = ['assets', 'assetImages', 'decision', 'storyboard', 'feed', 'qc', 'matching', 'video', 'delivery'];

export function laoliPosition(mode, stage, keys) {
  if (mode === 'benchmark') return benchmarkPosition(stage);
  if (stage === 'setup') return { x: 0, y: -360 };
  if (stage === 'source') return { x: 460, y: -360 };
  const writing = keys.filter(key => !['setup', 'source', ...production].includes(key));
  const index = writing.indexOf(stage);
  if (index >= 0) return { x: index * 460, y: 0 };
  const start = writing.length * 460;
  const offsets = { assets: [0, -200], assetImages: [460, -200], decision: [0, 420], storyboard: [460, 420],
    feed: [920, 420], qc: [1380, 420], matching: [1840, 120], video: [2300, 120], delivery: [2760, 120] };
  const [x, y] = offsets[stage];
  return { x: start + x, y };
}

// Upgrade only untouched generated positions. Authored positions remain authoritative.
export function upgradeLaoliPosition(node, mode, stage, keys, previousKeys, previousVersion) {
  const index = previousKeys.indexOf(stage);
  if (index < 0) return;
  const previous = mode === 'benchmark' && previousVersion >= 2 || mode !== 'benchmark' && previousVersion >= 3
    ? laoliPosition(mode, stage, previousKeys) : { x: (index % 6) * 430, y: Math.floor(index / 6) * 360 };
  if (node.position?.x === previous.x && node.position?.y === previous.y) node.position = laoliPosition(mode, stage, keys);
}
