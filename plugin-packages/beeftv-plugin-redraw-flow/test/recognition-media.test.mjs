import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { frameSheets, planFrames } from '../recognition-media.mjs';

const exec = promisify(execFile), ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
test('real FFmpeg extracts and labels more than 48 source frames and reuses completed sheets', async t => {
  try { await exec(ffmpeg, ['-version'], { windowsHide: true }); }
  catch { t.skip('FFmpeg is not installed'); return; }
  const dir = await mkdtemp(join(tmpdir(), 'redraw-frame-sheets-'));
  try {
    const video = join(dir, 'source.mp4');
    await exec(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i',
      'testsrc2=size=80x144:rate=30:duration=12', '-c:v', 'libx264', '-threads', '1', video], { windowsHide: true });
    const shots = planFrames(Array.from({ length: 51 }, (_, i) => (i + 1) * 12 / 52), 12);
    const sheets = await frameSheets({ ffmpeg }, video, dir, shots);
    assert.equal(sheets.length, 13);
    assert.equal(sheets.flatMap(s => s.frames).length, 52);
    assert.equal(sheets.at(-1).frames.at(-1).id, 'S52F1');
    for (const sheet of sheets) {
      const jpeg = await readFile(sheet.file);
      assert.deepEqual([...jpeg.subarray(0, 2)], [0xff, 0xd8]);
      assert.ok(jpeg.length > 1000);
    }
    assert.deepEqual(await frameSheets({ ffmpeg: 'must-not-be-called' }, video, dir, shots), sheets);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
