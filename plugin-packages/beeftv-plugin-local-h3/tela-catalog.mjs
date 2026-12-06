export const telaModel = {
  id: 'h3Tela', displayName: 'H3 · Tela 本地引擎', modelType: 'video',
  supportsImages: true, minImages: 1, maxImages: 9,
  defaultParameters: { aspectRatio: '16:9', resolution: '720p', durationSeconds: '5' },
  options: { aspectRatio: ['16:9', '9:16'].map(value => ({ value })), resolution: [{ value: '720p' }] },
  videoCapabilitiesVersion: 'tela-ref2va-v1',
  videoCapabilities: {
    references: { minImages: 1, maxImages: 9, maxVideos: 0, maxAudios: 1 },
    operationReferences: { reference_to_video: { minImages: 1, maxImages: 9, maxVideos: 0, maxAudios: 1 } },
    duration: { selection: 'range', min: 3, max: 15, step: 1, default: 5 },
    ratios: ['16:9', '9:16'], defaultRatio: '16:9', resolutions: ['720p'], defaultResolution: '720p',
    generateAudio: { supported: true, default: true },
    watermark: { supported: false, default: false }, draft: { supported: false, default: false },
    returnLastFrame: { supported: false, default: false },
    operations: ['reference_to_video'], defaultOperation: 'reference_to_video', referenceOrder: true, preferReferenceMode: true,
  },
};
