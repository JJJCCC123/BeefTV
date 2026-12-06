import { open } from 'node:fs/promises';
import { hash } from './shared.mjs';
import { flowFault } from './faults.mjs';

// Use the workspace's resumable upload protocol. Only one server-sized chunk
// crosses the CLI transport at a time, including when importing large originals.
export async function uploadSource(client, canvasId, file) {
  const handle = await open(file.path, 'r');
  try {
    const before = await handle.stat();
    const unchanged = async () => {
      const info = await handle.stat();
      if (info.size !== before.size || info.mtimeMs !== before.mtimeMs
        || hash([file.path, info.size, info.mtimeMs]) !== file.identity) {
        throw flowFault('source-changed', '导入期间原视频发生变化，请重新执行本步。');
      }
    };
    await unchanged();
    const operationId = 'redraw-source-' + hash([canvasId, file.identity]);
    const session = await client.call('business_call', {
      tool: 'business_post_resources_uploads', operationId,
      body: { fileName: file.name, kind: 'video', size: before.size },
    });
    const received = new Set(session.received || []);
    if (!session.uploadId || !Number.isSafeInteger(session.chunkSize) || session.chunkSize <= 0
      || session.chunkCount !== Math.ceil(before.size / session.chunkSize)
      || [...received].some(index => !Number.isInteger(index) || index < 0 || index >= session.chunkCount)) {
      throw flowFault('source-upload-session', '原视频上传分块回执无效，请重试当前步骤。');
    }
    for (let index = 0; index < session.chunkCount; index++) {
      if (received.has(index)) continue;
      const offset = index * session.chunkSize;
      const buffer = Buffer.alloc(Math.min(session.chunkSize, before.size - offset));
      for (let length = 0; length < buffer.length;) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, offset + length);
        if (!bytesRead) throw flowFault('source-changed', '原视频读取不完整，请检查文件后重试当前步骤。');
        length += bytesRead;
      }
      await client.call('business_call', {
        tool: 'business_put_resources_uploads_id_chunks_index',
        path: { id: session.uploadId, index: String(index) },
        operationId: operationId + '-' + index,
        file: { name: file.name, mimeType: 'application/octet-stream', data: buffer.toString('base64') },
      });
    }
    await unchanged();
    const result = await client.call('business_call', {
      tool: 'business_post_resources_uploads_id_complete', path: { id: session.uploadId },
      operationId: operationId + '-complete',
    });
    if (!result.resource?.id) throw flowFault('source-upload-resource', '原视频入库未返回资源身份，请重试当前步骤。');
    return result.resource;
  } finally { await handle.close(); }
}
