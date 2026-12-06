// Project the live service catalog into the host's existing video controls.
// Conditional parameter/input combinations remain the service API's decision.
const operationNames = { text_to_video: 'text_to_video', image_to_video: 'image_to_video',
  multimodal_reference: 'reference_to_video', frames_to_video: 'image_to_video' };

export function cloudModel(item) {
  if (item.output !== 'video' || !item.id || !item.capability_revision) return null;
  const modes = Object.entries(item.modes || {}).filter(([name]) => operationNames[name]);
  if (!modes.length) return null;
  const parameters = item.parameters || {}, duration = parameters.duration;
  if (!duration || !Number.isFinite(duration.minimum) || !Number.isFinite(duration.maximum)) return null;
  const counts = mode => {
    const inputs = mode.inputs || [], images = inputs.filter(input => input.media_type === 'image');
    return { minImages: images.reduce((n, input) => n + (input.min || 0), 0),
      maxImages: images.reduce((n, input) => n + (input.max || 0), 0),
      maxVideos: inputs.filter(input => input.media_type === 'video').reduce((n, input) => n + (input.max || 0), 0),
      maxAudios: inputs.filter(input => input.media_type === 'audio').reduce((n, input) => n + (input.max || 0), 0) };
  };
  const operationReferences = Object.fromEntries(modes.map(([name, mode]) => [operationNames[name], counts(mode)]));
  const references = Object.fromEntries(Object.keys(counts(modes[0][1])).map(key => [key,
    (key === 'minImages' ? Math.min : Math.max)(...Object.values(operationReferences).map(value => value[key]))]));
  const ratios = parameters.aspect_ratio?.allowedValues || [], resolutions = parameters.resolution?.allowedValues || [];
  const option = values => values.map(value => ({ value: String(value) }));
  const defaultOperation = operationNames.multimodal_reference in operationReferences
    ? operationNames.multimodal_reference : operationNames[modes[0][0]];
  const capability = { references, operationReferences,
    duration: { selection: 'range', min: duration.minimum, max: duration.maximum, step: duration.multipleOf || 1, default: duration.default },
    ratios, defaultRatio: parameters.aspect_ratio?.default || ratios[0] || '',
    resolutions, defaultResolution: parameters.resolution?.default || resolutions[0] || '',
    generateAudio: { supported: !!parameters.generate_audio, default: parameters.generate_audio?.default === true },
    watermark: { supported: false, default: false }, draft: { supported: false, default: false },
    returnLastFrame: { supported: false, default: false }, operations: Object.keys(operationReferences), defaultOperation,
    referenceOrder: true, preferReferenceMode: defaultOperation === 'reference_to_video' };
  return { id: item.id, displayName: item.display_name || item.id, modelType: 'video',
    defaultParameters: { aspectRatio: capability.defaultRatio, resolution: capability.defaultResolution, durationSeconds: String(duration.default) },
    options: { aspectRatio: option(ratios), resolution: option(resolutions) },
    supportsImages: references.maxImages > 0, minImages: references.minImages, maxImages: references.maxImages,
    videoCapabilities: capability, videoCapabilitiesVersion: item.capability_revision };
}
