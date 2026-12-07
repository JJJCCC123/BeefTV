import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inputsOf, workflowBinding } from './model.mjs';
import { resourceFile } from './resource-media.mjs';
import { flowFault } from './faults.mjs';

const exec = promisify(execFile);
const ratioNumber = value => {
  const match = String(value).match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)/);
  return match && Number(match[1]) / Number(match[2]);
};

// The orientation always follows the original; the resolution is the canvas's chosen one when the model offers it.
export function automaticVideoParameters(source, capability, chosen) {
  const { width, height } = source;
  if (!(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)) throw flowFault('video-source-dimensions', '无法读取当前原视频的画幅，请重新读取原视频');
  const ratio = width / height;
  const ratios = (capability.ratios?.length ? capability.ratios : [capability.defaultRatio]).filter(value => ratioNumber(value) > 0);
  const candidates = ratios.filter(value => Math.sign(ratioNumber(value) - 1) === Math.sign(ratio - 1));
  if (!candidates.length) throw flowFault('video-source-format', '当前视频模型不支持原片画幅，请更换支持此画幅的模型');
  const size = candidates.reduce((best, value) => Math.abs(Math.log(ratioNumber(value) / ratio)) < Math.abs(Math.log(ratioNumber(best) / ratio)) ? value : best);
  const resolutions = capability.resolutions || [];
  const numeric = resolutions.map(value => ({ value, pixels: Number(String(value).match(/^(\d+)p$/i)?.[1]) })).filter(item => item.pixels > 0).sort((a,b) => a.pixels - b.pixels);
  // Otherwise match the original's short edge to the service's supported output sizes.
  const vquality = chosen && resolutions.includes(chosen) ? chosen : numeric.length ? (numeric.filter(item => item.pixels <= Math.min(width, height)).at(-1) || numeric[0]).value
    : capability.defaultResolution || resolutions[0];
  return { size: String(size).split(' ')[0], vquality };
}

export async function readSourceDimensions(runtime, source) {
  const id = source.metadata?.storageKey?.match(/^resource:(.+)$/)?.[1];
  if (!id) throw flowFault('video-source-resource', '当前原视频尚未保存到工作区');
  const { resource } = await runtime.client.call('business_call', { tool: 'business_get_resources_id', path: { id } });
  let dimensions = resource;
  if (!(resource?.width > 0 && resource?.height > 0)) {
    const file = await resourceFile(runtime, source, resource);
    const probe = JSON.parse((await exec(runtime.config.ffprobe, ['-v','error','-show_streams','-of','json',file], { windowsHide: true })).stdout);
    const video = probe.streams?.find(stream => stream.codec_type === 'video');
    const rotation = Number(video?.side_data_list?.find(item => item.rotation !== undefined)?.rotation ?? video?.tags?.rotate ?? 0);
    const sar = ratioNumber(video?.sample_aspect_ratio) || 1;
    dimensions = Math.abs(rotation % 180) === 90 ? { width: video?.height, height: video?.width * sar } : { width: video?.width * sar, height: video?.height };
  }
  return dimensions;
}

export async function readVideoCapability(runtime, template, providedCatalog) {
  const catalog = providedCatalog || await runtime.client.call('model.catalog', { capability: 'video' });
  const models = [...catalog.models || [], ...(catalog.channels || []).flatMap(channel => (channel.models || []).map(model => ({ ...model, fullKey: `${channel.id}::${model.modelKey || model.id}` })))];
  const model = models.find(model => (model.fullKey || model.id) === template.metadata.model);
  if (!model?.available || !model.capabilityConfig?.video) throw flowFault('video-model-unavailable', '当前视频模型不可用，请重新选择通道和模型');
  return model.capabilityConfig.video;
}

export async function readVideoParameters(runtime, doc, template, providedCatalog) {
  const { controller, settings } = workflowBinding(doc);
  const sources = inputsOf(doc, controller).filter(n => n.type === 'video');
  if (sources.length !== 1) throw flowFault('video-source-binding', '自动视频参数需要当前画布连接唯一原视频');
  const dimensions = await readSourceDimensions(runtime, sources[0]);
  return automaticVideoParameters(dimensions, await readVideoCapability(runtime, template, providedCatalog), settings.videoResolution);
}
