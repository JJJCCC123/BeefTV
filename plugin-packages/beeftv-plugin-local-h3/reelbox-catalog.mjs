import { createHash } from 'node:crypto';

const templates = new Set(['dialogue_scene', 'martial_arts', 'mood_film']);
const options = values => values.map(value => ({ value: String(value) }));

// Keep the selected seven abilities, using the service's current identifiers.
// Recipe names have changed independently of the documentation.
export function reelboxModel(item) {
  const values = [...new Set(item.durations || [])].filter(value => Number.isInteger(value) && value > 0).sort((a, b) => a - b);
  const recipe = item.family === 'recipe';
  if (!item.name || !values.length || item.available !== true
    || !(recipe ? [15, 30].includes(values.at(-1)) : item.family === 'template' && templates.has(item.name))) return null;
  const width = item.width || item.canvas_width, height = item.height || item.canvas_height;
  if (!(width > 0 && height > 0)) return null;
  const defaultRatio = width >= height ? '16:9' : '9:16';
  const ratios = recipe ? [defaultRatio] : [defaultRatio, defaultRatio === '16:9' ? '9:16' : '16:9'];
  const references = { minImages: 0, maxImages: item.max_images, maxVideos: item.max_ref_videos, maxAudios: item.max_ref_audios };
  const duration = { selection: 'range', min: values[0], max: values.at(-1), step: 1, default: item.default_seconds };
  const capability = { references, operationReferences: {
    text_to_video: { minImages: 0, maxImages: 0, maxVideos: 0, maxAudios: 0 }, reference_to_video: references }, duration,
    ratios, defaultRatio, resolutions: [], defaultResolution: '',
    generateAudio: { supported: false, default: true }, watermark: { supported: false, default: false },
    draft: { supported: false, default: false }, returnLastFrame: { supported: false, default: false },
    operations: ['text_to_video', 'reference_to_video'], defaultOperation: 'reference_to_video', referenceOrder: true, preferReferenceMode: true };
  const displayName = recipe ? `${values.at(-1)} 秒${values.at(-1) === 30 ? '拼接' : '档直出'} · ${width >= height ? '横屏' : '竖屏'}` : item.label;
  return { id: item.name, displayName: displayName || item.name, modelType: 'video',
    defaultParameters: { aspectRatio: defaultRatio, durationSeconds: String(duration.default) },
    options: { aspectRatio: options(ratios), durationSeconds: options(values) },
    supportsImages: references.maxImages > 0, minImages: 0, maxImages: references.maxImages,
    videoCapabilities: capability, videoCapabilitiesVersion: 'reelbox-' + createHash('sha256').update(JSON.stringify({ item, capability })).digest('hex').slice(0, 16) };
}

export function selectedPresets(catalog) {
  if (!Array.isArray(catalog.presets)) throw new Error('H3 服务未返回出片目录');
  return catalog.presets.flatMap(item => { const model = reelboxModel(item); return model ? [{ item, model }] : []; });
}
