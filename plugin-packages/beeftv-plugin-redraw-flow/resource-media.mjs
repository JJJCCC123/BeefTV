import { realpath, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep, join } from 'node:path';

export async function resourceFile(runtime, node, known) {
  const id = node?.metadata?.storageKey?.match(/^resource:(.+)$/)?.[1];
  if (!id) throw new Error('参考素材尚未保存到工作区：' + (node?.title || '未知节点'));
  const { resource } = known ? { resource: known } : await runtime.client.call('business_call', { tool: 'business_get_resources_id', path: { id } });
  if (resource?.provider !== 'local' || !resource.objectKey) throw new Error('参考素材不是本地资源');
  const root = await realpath(join(runtime.boot.dataDir, 'resources'));
  const file = await realpath(resolve(root, resource.objectKey)), offset = relative(root, file);
  if (isAbsolute(offset) || offset === '..' || offset.startsWith('..' + sep) || !(await stat(file)).isFile()) throw new Error('参考素材路径无效');
  return file;
}
