import { spawn } from 'node:child_process';
import { open, writeFile, unlink } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJSON, writeJSON } from './tela-jobs.mjs';

export async function runJob(directory) {
  // A second bridge/worker can never render an already accepted job twice.
  let lock;
  try { lock = await open(join(directory, 'worker.lock'), 'wx'); }
  catch (error) { if (error.code === 'EEXIST') return; throw error; }
  await lock.close();
  const stateFile = join(directory, 'state.json');
  const state = await readJSON(stateFile);
  const input = await readJSON(join(directory, 'input.json'));
  const log = await open(join(directory, 'render.log'), 'a');
  try {
    state.status = 'processing'; state.workerPid = process.pid;
    await writeJSON(stateFile, state);
    const env = { ...process.env, TELA_OVERWRITE: '1',
      ...(input.cacheDir ? { TELA_CACHE: input.cacheDir } : {}),
      ...(input.ffmpegBin ? { PATH: input.ffmpegBin + delimiter + process.env.PATH } : {}) };
    const child = spawn(input.executable, input.args, { windowsHide: true, env, stdio: ['ignore', log.fd, log.fd] });
    const completion = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
    state.nativePid = child.pid;
    const [, code] = await Promise.all([writeJSON(stateFile, state), completion]);
    if (code !== 0) throw new Error(`Tela 执行失败（退出码 ${code ?? '中断'}），请检查本地推理日志`);
    // H3 renders on a 32-pixel grid; crop the 8-pixel border on each side to
    // match the existing 1280x720 / 720x1280 contract and keep native audio.
    const crop = spawn(input.ffmpeg, ['-v', 'error', '-y', '-i', join(directory, 'render.mp4'),
      '-map', '0:v:0', '-map', '0:a?', '-vf', `crop=${input.width}:${input.height}`,
      '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', join(directory, 'output.mp4')],
    { windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
    const cropped = await new Promise((resolve, reject) => { crop.once('error', reject); crop.once('exit', resolve); });
    if (cropped !== 0) throw new Error('Tela 输出无法整理为 720p 视频，请检查本地推理日志');
    const probe = await probeVideo(input.ffprobe, join(directory, 'output.mp4'));
    const video = probe.streams?.find(stream => stream.codec_type === 'video');
    if (!video || video.width !== input.width || video.height !== input.height || Number(video.nb_frames) !== input.frames) {
      throw new Error('Tela 输出的视频尺寸或帧数不符合原任务，请检查本地推理日志');
    }
    if (input.generateAudio && !probe.streams?.some(stream => stream.codec_type === 'audio')) throw new Error('Tela 输出缺少原生音轨');
    await writeFile(join(directory, 'media-info.json'), JSON.stringify(probe));
    await unlink(join(directory, 'render.mp4'));
    state.status = 'succeeded'; state.completedAt = Date.now();
  } catch (error) {
    state.status = 'failed';
    state.message = error.message.startsWith('Tela ') ? error.message : 'Tela 无法运行或验证结果，请检查本地推理日志';
  } finally {
    await writeJSON(stateFile, state);
    await log.close();
  }
}

function probeVideo(executable, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { windowsHide: true });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.resume(); child.once('error', reject);
    child.once('exit', code => { try { if (code !== 0) throw new Error('Probe failed'); resolve(JSON.parse(output)); } catch (error) { reject(error); } });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runJob(process.argv[2]);
