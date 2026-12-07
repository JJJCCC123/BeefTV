import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { findDivider, cutSheet } from '../sheet-crops.mjs';

const exec = promisify(execFile);

// A grey sheet; `lines` are [x, value, rows] vertical strokes, rows defaulting to the full height.
function sheet(width, height, lines) {
  const gray = new Uint8Array(width * height).fill(100);
  for (const [x, value, rows = height] of lines) for (let y = 0; y < rows; y++) gray[y * width + x] = value;
  return gray;
}

test('the divider is the full-height stroke between half and three quarters of the width', () => {
  // A body outline (only part of the height) sits in the search range; the white divider runs top to bottom.
  assert.deepEqual(findDivider(sheet(400, 100, [[220, 20, 40], [250, 255], [251, 255]]), 400, 100), { left: 250, right: 251 });
  // A grey divider counts too.
  assert.deepEqual(findDivider(sheet(400, 100, [[260, 170]]), 400, 100), { left: 260, right: 260 });
});

test('a sheet without a divider, or with one outside the search range, is not cut', () => {
  assert.equal(findDivider(sheet(400, 100, [[220, 20, 40]]), 400, 100), null);
  assert.equal(findDivider(sheet(400, 100, [[150, 255], [350, 255]]), 400, 100), null);
});

test('a sheet file is cut at the divider into the costume on the left and the face on the right',
  { timeout: 15000, skip: !process.env.REDRAW_TEST_FFPROBE || !process.env.REDRAW_TEST_FFMPEG }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'redraw-crop-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { ffmpeg: process.env.REDRAW_TEST_FFMPEG, ffprobe: process.env.REDRAW_TEST_FFPROBE };
  const draw = (name, filter) => exec(config.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180', '-frames:v', '1', ...filter, join(root, name)], { windowsHide: true });
  await draw('sheet.png', ['-vf', 'drawbox=x=200:y=0:w=2:h=ih:color=white:t=fill']);
  await draw('plain.png', []);
  const pieces = await cutSheet(config, join(root, 'sheet.png'), join(root, 'out'));
  assert.deepEqual(pieces, { costume: { path: join(root, 'out', 'costume.png'), width: 196, height: 180 },
    face: { path: join(root, 'out', 'face.png'), width: 113, height: 180 } });
  for (const piece of Object.values(pieces)) {
    const { stdout } = await exec(config.ffprobe, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', piece.path], { windowsHide: true });
    const { width, height } = JSON.parse(stdout).streams[0];
    assert.deepEqual({ width, height }, { width: piece.width, height: piece.height });
  }
  assert.equal(await cutSheet(config, join(root, 'plain.png'), join(root, 'plain')), null);
});
