// The friend's V7 video references: a character sheet is cut at the divider before the face panel into the costume
// (the three body views on the left) and the face (the close-up on the right). The video gets the two pieces; the
// keyframes keep the whole sheet.
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { hash } from './shared.mjs';
import { resourceFile } from './resource-media.mjs';

const exec = promisify(execFile);
export const cropParts = [['face', '脸'], ['costume', '服装']];

// The divider is the column between 50% and 75% of the width that stands out from its neighbours all the way
// down, white or grey; body outlines never run the full height. Returns its first and last column, or null.
export function findDivider(gray, width, height) {
  const ys = [];
  for (let y = 0; y < height; y += 4) ys.push(y);
  const at = (x, y) => gray[y * width + x];
  const score = x => {
    const diffs = ys.map(y => Math.abs(at(x, y) - (at(x - 4, y) + at(x + 4, y)) / 2)).sort((a, b) => a - b);
    return diffs[diffs.length >> 1];
  };
  const from = Math.floor(width * .5), to = Math.min(Math.ceil(width * .75), width - 5), scores = new Map();
  let best = from;
  for (let x = from; x <= to; x++) { scores.set(x, score(x)); if (scores.get(x) > scores.get(best)) best = x; }
  if (scores.get(best) < 20) return null;
  let left = best, right = best;
  while (scores.get(left - 1) > scores.get(best) * .6) left--;
  while (scores.get(right + 1) > scores.get(best) * .6) right++;
  return { left, right };
}

// Cuts one sheet file into face.png and costume.png in `directory`; null when the sheet has no divider.
export async function cutSheet(config, file, directory) {
  const probe = JSON.parse((await exec(config.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file], { windowsHide: true })).stdout);
  const { width, height } = probe.streams?.[0] || {};
  if (!(width > 0 && height > 0)) return null;
  const gray = (await exec(config.ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { windowsHide: true, encoding: 'buffer', maxBuffer: width * height + 1e6 })).stdout;
  const divider = findDivider(gray, width, height);
  if (!divider) return null;
  await mkdir(directory, { recursive: true });
  const boxes = { costume: { x: 0, width: divider.left - 4 }, face: { x: divider.right + 6, width: width - divider.right - 6 } };
  const pieces = {};
  for (const [part, box] of Object.entries(boxes)) {
    const path = join(directory, part + '.png');
    await exec(config.ffmpeg, ['-y', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', `crop=${box.width}:${height}:${box.x}:0`, path], { windowsHide: true });
    pieces[part] = { path, width: box.width, height };
  }
  return pieces;
}

// The real cut of a canvas sheet node; tests replace it on the runtime.
export const cropSheet = async (runtime, sheet, directory) => cutSheet(runtime.config, await resourceFile(runtime, sheet), directory);

const cropNodeId = (controllerId, sourceKey, part) => 'redraw-crop-' + hash([controllerId, sourceKey, part]).slice(0, 24);

// Face and costume nodes for each character sheet the video uses. Existing crops of the same sheet are reused;
// new ones are cut, saved as workspace resources and returned as nodes for the caller to commit. A sheet without a
// divider stays whole. Returns { refs: { [sheetNodeId]: { face, costume } }, nodes: [new crop nodes] }.
export async function sheetCrops(runtime, doc, binding, characters, place) {
  const controllerId = binding.controller.id, executionId = binding.controller.metadata.redrawWorkflow.executionId;
  const refs = {}, nodes = [];
  for (const [row, item] of characters.entries()) {
    const sheet = doc.nodes.find(node => node.id === item.nodeId), sourceKey = sheet?.metadata?.storageKey;
    if (!sourceKey) continue;
    const ids = Object.fromEntries(cropParts.map(([part]) => [part, cropNodeId(controllerId, sourceKey, part)]));
    if (cropParts.every(([part]) => doc.nodes.some(node => node.id === ids[part] && node.metadata?.storageKey))) { refs[item.nodeId] = ids; continue; }
    const pieces = await (runtime.cropSheet || cropSheet)(runtime, sheet, join(runtime.task.directory, 'sheet-crops', hash(sourceKey).slice(0, 24)));
    if (!pieces) continue;
    let x = place.x;
    for (const [part, label] of cropParts) {
      runtime.checkStopped?.();
      const result = await runtime.client.call('business_call', { tool: 'business_post_resources', filePath: pieces[part].path,
        body: { kind: 'image' }, operationId: 'redraw-crop-' + hash([doc.id, sourceKey, part]) });
      const resource = result.resource;
      if (!resource?.id) throw new Error(`${item.name}的${label}参考未能入库，请重试本步`);
      const height = 400, width = Math.round(height * pieces[part].width / pieces[part].height);
      nodes.push({ id: ids[part], type: 'image', title: `${item.name} · ${label}`, position: { x, y: place.y + row * (height + 80) }, width, height,
        metadata: { content: `/api/resources/${resource.id}/file`, storageKey: 'resource:' + resource.id, mimeType: resource.mimeType || 'image/png',
          redrawCrop: { controllerNodeId: controllerId, executionId, sourceNodeId: item.nodeId, sourceKey, part } } });
      x += width + 40;
    }
    refs[item.nodeId] = ids;
  }
  return { refs, nodes };
}
