import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileName, mediaBlob, ordered } from './common.mjs';
import { referencePrompt } from './reference-prompt.mjs';

export async function readJSON(file) { return JSON.parse(await readFile(file, 'utf8')); }
export async function writeJSON(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value));
  await rename(temporary, file);
}
export function alive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function identity(request) {
  const key = request.extra?.idempotencyKey;
  return key ? createHash('sha256').update(String(key)).digest('hex') : randomUUID();
}

export async function prepareJob(request, directory, config) {
  const images = ordered(request.images), audios = ordered(request.audios);
  const duration = request.duration || 5, ratio = request.aspectRatio || '16:9';
  const seed = request.providerOptions?.['local-h3-tela']?.seed ?? 42;
  if (request.model !== 'h3Tela' || !request.prompt?.trim()) throw new Error('请选择 Tela H3 模型并填写提示词');
  if (images.length < 1 || images.length > 9 || audios.length > 1 || request.videos?.length || images.some(item => ['mask', 'first_frame', 'last_frame', 'edit_source'].includes(item.role))) {
    throw new Error('Tela 支持 1–9 张参考图和最多 1 份声音参考，请使用参考图模式');
  }
  if (!Number.isInteger(duration) || duration < 3 || duration > 15 || !['16:9', '9:16'].includes(ratio) || !['720p', '', undefined].includes(request.resolution)) {
    throw new Error('Tela 支持 3–15 整数秒、720p、16:9 或 9:16');
  }
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('Tela 种子必须为非负安全整数');
  const prompt = referencePrompt(request.prompt, images, audios);
  // Validate all media before creating an accepted job.
  const blobs = [...images.map((item, i) => decode(item, 'image', i)), ...audios.map((item, i) => decode(item, 'audio', i))];
  await mkdir(directory, { recursive: true });
  const refs = [];
  for (const [index, blob] of blobs.entries()) {
    const file = join(directory, fileName(blob, 'reference' + (index + 1)));
    await writeFile(file, Buffer.from(await blob.arrayBuffer()));
    refs.push(file);
  }
  await writeFile(join(directory, 'prompt.txt'), prompt, 'utf8');
  const frames = Math.ceil((duration * 24 - 5) / 17) * 17 + 5;
  const args = ['render', ...config.args, '--prompt', '@' + join(directory, 'prompt.txt'),
    '--size', ratio === '9:16' ? '736x1280' : '1280x736', '--frames', String(frames), '--seed', String(seed),
    '--audio', request.extra?.generateAudio === false ? 'none' : 'generate', '-o', join(directory, 'render.mp4'), '--preview', 'off'];
  for (const ref of refs) args.push('--ref', ref);
  await writeJSON(join(directory, 'input.json'), { executable: config.executable, args,
    ffmpegBin: config.ffmpegBin, ffmpeg: config.ffmpeg || join(config.ffmpegBin, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    ffprobe: config.ffprobe, cacheDir: config.cacheDir,
    generateAudio: request.extra?.generateAudio !== false, width: ratio === '9:16' ? 720 : 1280,
    height: ratio === '9:16' ? 1280 : 720, frames });
}

function decode(item, kind, index) {
  try { return mediaBlob(item, kind, 30 * 1024 * 1024); }
  catch (error) { throw new Error(`第 ${index + 1} 份${kind === 'image' ? '参考图' : '声音参考'}：${error.message}`); }
}
