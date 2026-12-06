import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { saveJson } from './pipeline.mjs';
const exec = promisify(execFile);
const limits = ['-threads', '2', '-filter_threads', '1', '-filter_complex_threads', '1'];

// Select an actual decoded frame nearest the middle of every shot-relative second.
// Even a shot shorter than one second owns one frame; no frame crosses its shot.
export function sampleFrames(shots, times) {
  const frames = [];
  let cursor = 0;
  for (const shot of shots) {
    while (cursor < times.length && times[cursor] < shot.start - 0.000001) cursor++;
    const begin = cursor;
    while (cursor < times.length && times[cursor] < shot.end - 0.000001) cursor++;
    const end = cursor;
    if (begin === end) throw new Error(`原镜${shot.index}没有可用真实帧，需复核切点`);
    const selected = new Set();
    let candidate = begin;
    for (let start = shot.start; start < shot.end - 0.000001; start += 1) {
      const target = (start + Math.min(start + 1, shot.end)) / 2;
      while (candidate + 1 < end && Math.abs(times[candidate + 1] - target) < Math.abs(times[candidate] - target)) candidate++;
      selected.add(candidate);
    }
    for (const frameIndex of selected) frames.push({ id: `F${String(frames.length + 1).padStart(6, '0')}`, shotIndex: shot.index, time: times[frameIndex], frameIndex });
  }
  return frames;
}

export async function prepareFrames(config, dir, manifest, signal) {
  const planFile = join(dir, 'sampled-frames.json');
  let plan;
  try { plan = JSON.parse(await readFile(planFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!plan) {
    const probe = await exec(config.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', config.sourcePath], { windowsHide: true, signal, maxBuffer: 64 * 1024 * 1024 });
    const times = JSON.parse(probe.stdout).frames.map(frame => Number(frame.best_effort_timestamp_time));
    if (!times.length || times.some((time, i) => !Number.isFinite(time) || time < 0 || i > 0 && time < times[i - 1])) throw new Error('原片帧时间戳不可用');
    plan = { sourceHash: manifest.sourceHash, frames: sampleFrames(manifest.shots, times) };
    await saveJson(planFile, plan);
  }
  if (plan.sourceHash !== manifest.sourceHash) throw new Error('采样记录与当前原片不一致');
  const folder = join(dir, 'sampled-frames');
  await mkdir(folder, { recursive: true });
  const pathFor = index => join(folder, `${String(index + 1).padStart(6, '0')}.jpg`);
  const existing = await Promise.all(plan.frames.map((_, index) => access(pathFor(index)).then(() => true, () => false)));
  if (!existing.every(Boolean)) {
    // A flat sum over hundreds of frames exceeds FFmpeg's expression recursion.
    // Balance the expression and put it in a file to avoid OS command-line limits.
    const terms = plan.frames.map(frame => `eq(n,${frame.frameIndex})`);
    const sum = values => values.length === 1 ? values[0]
      : `(${sum(values.slice(0, Math.floor(values.length / 2)))}+${sum(values.slice(Math.floor(values.length / 2)))})`;
    const filterFile = join(dir, 'sampled-select.filter');
    await writeFile(filterFile, `[0:v]select='${sum(terms)}',scale=640:-2[out]`);
    await exec(config.ffmpeg, ['-y', '-v', 'error', ...limits, '-i', config.sourcePath, '-an', '-/filter_complex', filterFile, '-map', '[out]', '-fps_mode', 'vfr', '-threads', '1', '-q:v', '3', join(folder, '%06d.jpg')], { windowsHide: true, signal, maxBuffer: 2e6 });
  }
  for (let i = 0; i < plan.frames.length; i++) { await access(pathFor(i)); plan.frames[i].file = pathFor(i); }
  return plan.frames;
}

export async function makeBoards(config, dir, unit, signal) {
  const probe = JSON.parse((await exec(config.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
    '-of', 'json', unit.frames[0].file], { windowsHide: true, signal, maxBuffer: 2e6 })).stdout);
  const frame = probe.streams[0];
  const longest = Math.max(frame.width, frame.height);
  const width = Math.max(2, Math.round(frame.width / longest * 320) * 2);
  const height = Math.max(2, Math.round(frame.height / longest * 320) * 2);
  const tileHeight = height + 30;
  const files = [];
  for (let start = 0; start < unit.frames.length; start += 4) {
    const frames = unit.frames.slice(start, start + 4), inputs = [], filters = [];
    for (let i = 0; i < 4; i++) {
      const frame = frames[i];
      inputs.push(...(frame ? ['-i', frame.file] : ['-f', 'lavfi', '-i', `color=c=black:s=${width}x${tileHeight}`]));
      const label = frame ? `${frame.id} S${frame.shotIndex} ${frame.time.toFixed(3)}s` : 'EMPTY';
      filters.push(`[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${tileHeight}:(ow-iw)/2:30+(${height}-ih)/2:color=black,drawtext=text='${label}':x=8:y=7:fontsize=18:fontcolor=white[v${i}]`);
    }
    filters.push(`[v0][v1][v2][v3]xstack=inputs=4:layout=0_0|${width}_0|0_${tileHeight}|${width}_${tileHeight}[out]`);
    const path = join(dir, `${unit.id}-board-${start / 4 + 1}.jpg`);
    await exec(config.ffmpeg, ['-y', '-v', 'error', ...limits, ...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', '-frames:v', '1', '-threads', '1', '-q:v', '3', path], { windowsHide: true, signal, maxBuffer: 2e6 });
    files.push(path);
  }
  return files;
}

export function planAudio(start, end, duration, seconds = 30, context = 4) {
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(context) || context < 0) throw new Error('原声分组参数无效');
  const units = [];
  for (let point = start; point < end - 0.000001; point += seconds) units.push({ start: point, end: Math.min(end, point + seconds), clipStart: Math.max(0, point - context), clipEnd: Math.min(duration, Math.min(end, point + seconds) + context) });
  return units;
}

export async function exportAudio(config, dir, unit, signal) {
  const asr = unit.protocol === 'openai-asr';
  const file = join(dir, `${unit.id}.${asr ? 'wav' : 'mp3'}`);
  await exec(config.ffmpeg, ['-y', '-v', 'error', ...limits, '-ss', String(unit.clipStart), '-i', config.sourcePath, '-t', String(unit.clipEnd - unit.clipStart), '-vn', '-map', '0:a:0', '-ac', '1',
    ...(asr ? ['-ar', '16000', '-c:a', 'pcm_s16le'] : ['-ar', '24000', '-b:a', '64k']), file], { windowsHide: true, signal, maxBuffer: 2e6 });
  return file;
}
