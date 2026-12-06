const positions = {
  setup: [0, -360], source: [460, -360], sourceVideo: [0, 0], recognition: [460, 0], recon: [920, 0],
  registration: [1380, 0], ip: [1840, 0], bible: [2300, 0], episodes: [2760, 0], script: [3220, 0], roundtable: [3680, 0],
  assets: [4140, -200], assetImages: [4600, -200], decision: [4140, 420], storyboard: [4600, 420],
  feed: [5060, 420], qc: [5520, 420], matching: [5980, 120], video: [6440, 120], delivery: [6900, 120],
};

export function benchmarkPosition(stage) {
  const [x, y] = positions[stage];
  return { x, y };
}

