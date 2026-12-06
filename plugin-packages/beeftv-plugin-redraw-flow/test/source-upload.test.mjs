import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { sourceFiles } from '../source-directory.mjs';
import { uploadSource } from '../source-upload.mjs';

test('large original is streamed in server-sized chunks and resumes the same upload', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-upload-'));
  try {
    const file = await open(join(directory, 'large.mp4'), 'w');
    await file.truncate(65 * 1024 * 1024 + 19); await file.close();
    const source = (await sourceFiles(directory)).files[0];
    const chunkSize = 8 * 1024 * 1024, chunks = new Map(), identities = new Set();
    let completed = false, putCount = 0;
    const client = { call: async (name, args) => {
      assert.equal(name, 'business_call');
      if (args.tool === 'business_post_resources_uploads') {
        assert.equal(args.body.size, 65 * 1024 * 1024 + 19);
        identities.add(args.operationId);
        return { uploadId: 'upload-one', chunkSize, chunkCount: 9, received: [...chunks.keys()] };
      }
      if (args.tool === 'business_put_resources_uploads_id_chunks_index') {
        assert.equal(args.path.id, 'upload-one');
        const bytes = Buffer.from(args.file.data, 'base64');
        assert(bytes.length <= chunkSize); putCount++;
        chunks.set(Number(args.path.index), { size: bytes.length, hash: createHash('sha256').update(bytes).digest('hex') });
        return { index: Number(args.path.index) };
      }
      assert.equal(args.tool, 'business_post_resources_uploads_id_complete');
      assert.equal(chunks.size, 9); completed = true;
      return { resource: { id: 'resource-one', size: 65 * 1024 * 1024 + 19, mimeType: 'video/mp4' } };
    } };
    const first = await uploadSource(client, 'canvas-one', source);
    assert.equal(first.id, 'resource-one'); assert(completed); assert.equal(putCount, 9);
    for (const [index, chunk] of chunks) {
      const expected = Buffer.alloc(index === 8 ? 1024 * 1024 + 19 : chunkSize);
      assert.equal(chunk.hash, createHash('sha256').update(expected).digest('hex'));
    }
    const second = await uploadSource(client, 'canvas-one', source);
    assert.equal(second.id, first.id); assert.equal(putCount, 9); assert.equal(identities.size, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('changed originals and invalid chunk receipts never bind a resource', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'redraw-upload-'));
  try {
    const handle = await open(join(directory, 'one.mp4'), 'w'); await handle.write('original'); await handle.close();
    const source = (await sourceFiles(directory)).files[0];
    const calls = [];
    await assert.rejects(uploadSource({ call: async (tool, args) => { calls.push(args.tool); return { uploadId: 'bad', chunkSize: 8, chunkCount: 1, received: [2] }; } }, 'canvas', source), /分块回执无效/);
    assert.deepEqual(calls, ['business_post_resources_uploads']);
    const changed = await open(source.path, 'a'); await changed.write('changed'); await changed.close();
    await assert.rejects(uploadSource({ call: () => assert.fail('changed file must not upload') }, 'canvas', source), /原视频发生变化/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
