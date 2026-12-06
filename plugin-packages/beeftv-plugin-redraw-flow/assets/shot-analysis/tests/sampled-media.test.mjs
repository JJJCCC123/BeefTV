import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { detect } from '../scripts/pipeline.mjs';
import { prepareFrames, makeBoards, exportAudio, planAudio } from '../scripts/sampled-media.mjs';
import { detectAudioPauses, planAsrAudio } from '../scripts/audio-recognition.mjs';
const exec = promisify(execFile);
const tools = process.env.SHOT_ANALYSIS_RUNTIME
  ? JSON.parse(await readFile(process.env.SHOT_ANALYSIS_RUNTIME, 'utf8')) : { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

for (const [width, height, expectedWidth, expectedHeight] of [[360, 640, 720, 1340], [640, 360, 1280, 780], [640, 640, 1280, 1340]]) {
  test(`board keeps the ${width}x${height} frame orientation and uses its full tile`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sampled-board-'));
    try {
      const file = join(dir, 'frame.jpg'), signal = new AbortController().signal;
      await exec(tools.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=red:s=${width}x${height}`,
        '-frames:v', '1', '-threads', '1', file], { windowsHide: true });
      const [board] = await makeBoards(tools, dir, {id: 'board', frames: [{id: 'F000001', shotIndex: 1, time: 0.5, file}]}, signal);
      const probe = JSON.parse((await exec(tools.ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', board], {windowsHide: true})).stdout);
      assert.equal(probe.streams[0].width, expectedWidth);
      assert.equal(probe.streams[0].height, expectedHeight);
      const {stdout} = await exec(tools.ffmpeg, ['-v', 'error', '-i', board, '-vf', 'format=rgb24,crop=1:1:10:100',
        '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], {windowsHide: true, encoding: 'buffer'});
      assert(stdout[0] > 220 && stdout[1] < 30 && stdout[2] < 30, 'frame content reaches the tile edge instead of being shrunk inside black sidebars');
    } finally { await rm(dir, {recursive: true, force: true}); }
  });
}

test('five-minute real media decoding, sampled frame export, board and final audio interval work end to end', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sampled-media-'));
  try {
    const sourcePath = join(dir, 'five-minute.mp4'), signal = new AbortController().signal;
    await exec(tools.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=300',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-shortest', '-c:v', 'libx264', '-threads', '2', '-c:a', 'aac', sourcePath], { windowsHide: true });
    const config = { ...tools, sourcePath, threshold: 3, minSceneSeconds: 0.2 };
    const manifest = await detect(config, dir, signal);
    const frames = await prepareFrames(config, dir, manifest, signal);
    assert.equal(manifest.duration, 300); assert.equal(manifest.shots.length, 1);
    assert.equal(frames.length, 300); assert(frames.at(-1).time >= 299);
    assert.equal((await readdir(join(dir, 'sampled-frames'))).filter(name => name.endsWith('.jpg')).length, 300);
    const boards = await makeBoards(config, dir, { id: 'test', frames: [frames[0], frames.at(-1)] }, signal);
    assert.equal(boards.length, 1); assert((await stat(boards[0])).size > 0);
    const intervals = planAudio(0, 300, 300); assert.equal(intervals.length, 10);
    const audio = await exportAudio(config, dir, { id: 'last', ...intervals.at(-1) }, signal);
    const probe = JSON.parse((await exec(tools.ffprobe, ['-v', 'error', '-show_format', '-of', 'json', audio], { windowsHide: true })).stdout);
    assert(Math.abs(Number(probe.format.duration) - 34) < 0.1);
    const pauses = await detectAudioPauses(config, signal);
    const asr = planAsrAudio(0, 300, 30, pauses);
    assert.equal(asr[0].start, 0); assert.equal(asr.at(-1).end, 300);
    assert(asr.every((unit, index) => !index || unit.start === asr[index - 1].end));
    const wav = await exportAudio(config, dir, { id: 'last-asr', protocol: 'openai-asr', ...asr.at(-1) }, signal);
    const wavProbe = JSON.parse((await exec(tools.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', wav], { windowsHide: true })).stdout);
    assert.equal(wavProbe.streams[0].codec_name, 'pcm_s16le');
    assert.equal(wavProbe.streams[0].sample_rate, '16000');
    assert.equal(wavProbe.streams[0].channels, 1);
    // AAC decoding may end a codec frame before the video's container duration.
    assert(Math.abs(Number(wavProbe.format.duration) - (asr.at(-1).end - asr.at(-1).start)) < 0.05,
      JSON.stringify({ actual: wavProbe.format.duration, interval: asr.at(-1), pauses }));
    // Resume reuses the frame plan and exported real frames.
    const resumed = await prepareFrames(config, dir, manifest, signal);
    assert.deepEqual(resumed, frames);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
