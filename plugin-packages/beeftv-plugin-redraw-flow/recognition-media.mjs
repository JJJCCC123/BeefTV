// Local media work for source recognition: measured cuts, sampled frames and audio clips. No model is called here.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { detect } from './assets/shot-analysis/scripts/pipeline.mjs';
import { detectAudioPauses, planAsrAudio } from './assets/shot-analysis/scripts/audio-recognition.mjs';

const exec = promisify(execFile);
const quiet = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
const exists = file => stat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });

// Cut times come from decoded frames, so they hold over the whole film however long it is.
export async function measureSource(config, sourcePath, dir, signal) {
  await mkdir(dir, { recursive: true });
  let manifest;
  try { manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  manifest ||= await detect({ ...config, sourcePath }, dir, signal ?? new AbortController().signal);
  return { duration: manifest.duration, cuts: manifest.shots.slice(1).map(shot => shot.start) };
}

// Audio spans end in measured quiet gaps where possible, so a line is not cut between two requests.
export async function audioSpans(config, sourcePath, duration, signal) {
  const pauses = await detectAudioPauses({ ...config, sourcePath }, signal);
  return planAsrAudio(0, duration, config.audioSeconds ?? 30, pauses).map((unit, i) => ({ index: i + 1, start: unit.start, end: unit.end }));
}

export async function audioClip(config, sourcePath, dir, span, signal) {
  const file = join(dir, `audio-${span.index}.wav`);
  if (await exists(file)) return file;
  await exec(config.ffmpeg, [...quiet, '-ss', String(span.start), '-to', String(span.end), '-i', sourcePath, '-vn', '-ac', '1', '-ar', '16000', file],
    { windowsHide: true, signal, maxBuffer: 1e6 });
  return file;
}

export const sourceMedia = { measureSource, audioSpans, audioClip };

// Sample actual frames inside each measured shot; long shots get at most a three-second gap.
export function planFrames(cuts, duration) {
  const points = [0, ...cuts, duration];
  return points.slice(0, -1).map((start, i) => {
    const end = points[i + 1], seconds = end - start;
    const fractions = seconds < 1.2 ? [0.5] : seconds < 4 ? [0.25, 0.75]
      : Array.from({ length: seconds > 8 ? Math.ceil(seconds / 3) + 1 : 3 }, (_, k) => k);
    const times = seconds < 4 ? fractions : fractions.map((_, k) => 0.15 + k * 0.7 / (fractions.length - 1));
    return { index: i + 1, start, end, frames: times.map((p, k) => ({ id: `S${i + 1}F${k + 1}`, time: start + seconds * p })) };
  });
}

export async function frameSheets(config, sourcePath, dir, shots, signal, { overview = false } = {}) {
  const folder = join(dir, overview ? 'overview' : 'frames');
  await mkdir(folder, { recursive: true });
  const frames = shots.flatMap(s => overview ? [{ id: `S${s.index}`, time: (s.start + s.end) / 2 }] : s.frames);
  // A single decode emits the first real frame at/after each requested timestamp.
  const manifestFile = join(folder, 'frames.json');
  if (!await exists(manifestFile)) {
    // FFmpeg's expression evaluator has a nesting limit. Bound each selection expression instead
    // of letting a longer film produce an expression it cannot parse.
    for (let begin = 0; begin < frames.length; begin += 48) {
      const filter = frames.slice(begin, begin + 48).map(f => `gte(t,${f.time.toFixed(6)})`).join('+');
      await exec(config.ffmpeg, [...quiet, '-threads', '2', '-i', sourcePath, '-an', '-vf',
        `select='gt(${filter},selected_n)',scale=540:960:force_original_aspect_ratio=decrease,pad=540:1000:(ow-iw)/2:40:black`,
        '-fps_mode', 'vfr', '-threads', '1', '-q:v', '2', '-start_number', String(begin + 1), join(folder, 'frame-%04d.jpg')],
      { windowsHide: true, signal, maxBuffer: 2e6 });
    }
    for (let i = 0; i < frames.length; i++) {
      const file = join(folder, `frame-${String(i + 1).padStart(4, '0')}.jpg`);
      if (!await exists(file)) throw new Error(`抽帧缺失：${frames[i].id}`);
    }
    await import('./assets/shot-analysis/scripts/pipeline.mjs').then(m => m.saveJson(manifestFile, frames));
  }
  const per = overview ? 12 : 4, columns = overview ? 4 : 2, sheets = [];
  for (let i = 0; i < frames.length; i += per) {
    const group = frames.slice(i, i + per), file = join(folder, `sheet-${i / per + 1}.jpg`);
    if (!await exists(file)) {
      const inputs = group.flatMap((_, k) => ['-i', join(folder, `frame-${String(i + k + 1).padStart(4, '0')}.jpg`)]);
      const labels = group.map((f, k) => `[${k}:v]drawtext=text='${f.id} ${f.time.toFixed(1)}s':x=8:y=5:fontsize=24:fontcolor=white[v${k}]`);
      const stack = group.length === 1 ? '[v0]null[out]' : group.map((_, k) => `[v${k}]`).join('')
        + `xstack=inputs=${group.length}:layout=${group.map((_, k) => `${k % columns * 540}_${Math.floor(k / columns) * 1000}`).join('|')}:fill=black[out]`;
      await exec(config.ffmpeg, [...quiet, ...inputs, '-filter_complex_threads', '1', '-filter_complex', [...labels, stack].join(';'),
        '-map', '[out]', '-frames:v', '1', '-q:v', '2', file], { windowsHide: true, signal, maxBuffer: 2e6 });
    }
    sheets.push({ file, frames: group });
  }
  return sheets;
}

Object.assign(sourceMedia, { frameSheets });
