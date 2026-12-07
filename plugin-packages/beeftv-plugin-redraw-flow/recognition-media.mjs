// Local media work for source recognition: measured cut points, piece clips and audio clips. No model is called here.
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

export async function pieceClip(config, sourcePath, dir, piece, signal) {
  const file = join(dir, `piece-${piece.index}.mp4`);
  if (await exists(file)) return file;
  await exec(config.ffmpeg, [...quiet, '-ss', String(piece.start), '-to', String(piece.end), '-i', sourcePath, '-map', '0:v:0', '-map', '0:a:0',
    '-vf', 'scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27',
    '-c:a', 'aac', '-movflags', '+faststart', file], { windowsHide: true, signal, maxBuffer: 1e6 });
  return file;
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

export const sourceMedia = { measureSource, pieceClip, audioSpans, audioClip };
