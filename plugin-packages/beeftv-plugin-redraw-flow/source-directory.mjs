import { readdir, realpath, stat, mkdir, copyFile, unlink } from 'node:fs/promises';
import { constants, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, extname, basename, dirname } from 'node:path';
import { hash } from './shared.mjs';
import { flowFault } from './faults.mjs';

export async function sourceFiles(path) {
  try {
    const root = await realpath(resolve(path));
    if (!(await stat(root)).isDirectory()) throw flowFault('directory-type', '请选择文件夹，不能选择单个视频。');
    const files = [];
    for (const file of (await readdir(root, { withFileTypes: true })).filter(f => f.isFile()).sort((a,b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))) {
      if (!['.mp4','.mov','.mkv','.webm','.m4v','.avi'].includes(extname(file.name).toLowerCase())) continue;
      const full = join(root, file.name), info = await stat(full);
      files.push({ path: full, name: file.name, identity: hash([full, info.size, info.mtimeMs]) });
    }
    return { directory: root, files };
  } catch (error) {
    if (error.flowCode) throw error;
    throw flowFault('directory-access', error.code === 'ENOENT' ? '文件夹不存在，请重新选择目录。' : '无法读取这个文件夹，请检查访问权限后重新选择。');
  }
}

export async function archiveDirectory(directory, selected) {
  const root = await realpath(directory);
  const destination = resolve(selected?.trim() || join(root, '已处理'));
  let actual;
  try {
    actual = await realpath(destination);
    if (!(await stat(actual)).isDirectory()) throw flowFault('archive-type', '完成后移至的位置必须是文件夹。');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const comparable = path => process.platform === 'win32' ? path.toLowerCase() : path;
  if (comparable(actual || destination) === comparable(root)) throw flowFault('archive-source', '完成后移至的目录不能与导入目录相同。');
  return actual || destination;
}

export async function archiveSource(directory, file, selected) {
  try {
    const root = await realpath(directory), path = await realpath(file.path);
    if (dirname(path) !== root) throw new Error('source-location');
    const unchanged = async () => {
      const info = await stat(path);
      if (hash([path, info.size, info.mtimeMs]) !== file.identity) throw new Error('source-changed');
    };
    await unchanged();
    const archive = await archiveDirectory(root, selected);
    await mkdir(archive, { recursive: true });
    if (await realpath(archive) !== archive) throw new Error('archive-location');
    const ext = extname(file.name), destination = join(archive, basename(file.name, ext) + '-' + file.identity.slice(0, 12) + ext);
    try { await copyFile(path, destination, constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const digest = async location => {
      const sum = createHash('sha256');
      for await (const chunk of createReadStream(location)) sum.update(chunk);
      return sum.digest('hex');
    };
    if (await digest(path) !== await digest(destination)) throw new Error('archive-conflict');
    await unchanged();
    await unlink(path);
    return destination;
  } catch {
    throw flowFault('source-archive', '成片已完成，原片移动失败或文件已变化；完成记录已保留，不会重复生成。请检查目录后重试。');
  }
}
