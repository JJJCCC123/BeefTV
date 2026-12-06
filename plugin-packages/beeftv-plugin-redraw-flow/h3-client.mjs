import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { hash } from './shared.mjs';
import { h3QueueReader } from './h3-queue.mjs';
import { sharedH3Observation, h3ClientMutex } from './h3-observer.mjs';
import { readH3Status } from './h3-status.mjs';
import { flowFault } from './faults.mjs';

const exec = promisify(execFile);
const reads = new Set(['queue', 'workflows', 'status', 'tasks']);

export async function h3Connection(runtime, { autoLaunch = true } = {}) {
  const root = runtime.boot.skills['daju-video'];
  if (!root) throw new Error('请先安装 APP H3 提交技能');
  const config = JSON.parse(await readFile(join(root, 'local-config.json'), 'utf8'));
  const sharedFile = join(dirname(runtime.task.directory), '.app-h3-observation', hash(config.cliPath));
  const lockOptions = { delay: ms => runtime.delay(ms), checkStopped: () => runtime.checkStopped?.() };
  const startup = h3ClientMutex(sharedFile + '.startup', lockOptions);
  const raw = async (command, args = []) => {
    for (let attempt = 1; ; attempt++) {
      runtime.checkStopped?.();
      let output;
      try {
        output = await exec(config.nodePath || process.execPath, [config.cliPath, command, ...args, '--no-reload'],
          { windowsHide: true, shell: false, timeout: command === 'enqueue' ? 180000 : command === 'launch' ? 90000 : 30000, maxBuffer: 16 * 1024 * 1024 });
      } catch (error) {
        // A lost enqueue response may already represent a charged task.
        if (!reads.has(command) || attempt === 3) throw new Error('APP H3 客户端未完成操作，请检查原队列和客户端连接');
        await runtime.delay(attempt * 1000);
        continue;
      }
      let reply;
      try { reply = JSON.parse(output.stdout.replace(/^\uFEFF/, '')); } catch { throw new Error('APP H3 未返回可读取的回执'); }
      if (reply.ok !== true) throw new Error('APP H3 拒绝操作，请在客户端查看具体原因');
      return reply;
    }
  };
  let readiness;
  const connect = async () => {
    let status = await raw('status');
    if (status.clientRunning === false) {
      if (!autoLaunch) throw flowFault('client-not-running', 'CLI 客户端未启动，请先启动客户端后重新读取工作流。');
      if (!config.exePath) throw new Error('APP H3 尚未启动，请先配置客户端路径');
      await raw('launch', ['--exe', config.exePath]);
      status = await raw('status');
    }
    return status;
  };
  const ready = () => readiness ||= (autoLaunch ? startup(connect) : connect())
    .catch(error => { readiness = undefined; throw error; });
  const invoke = async (command, args) => {
    if (command === 'status') return raw(command, args);
    const status = await ready();
    if (command === 'queue') {
      const snapshot = await readH3Status(config.localApiBaseURL);
      if (snapshot) return snapshot;
    }
    if (!reads.has(command) && status.portAlive !== true) throw new Error('APP H3 提交通道未开启，请保存当前工作后通过 CLI 启动一次客户端；现有任务保留');
    return raw(command, args);
  };
  const shared = sharedH3Observation(sharedFile + '.json', lockOptions);
  const queue = h3QueueReader(invoke, { shared });
  return { config, queue, admit: h3ClientMutex(sharedFile + '.admission', lockOptions), call: async (command, args) => {
    try { return await invoke(command, args); }
    finally { if (!reads.has(command)) await queue.invalidate(); }
  } };
}
