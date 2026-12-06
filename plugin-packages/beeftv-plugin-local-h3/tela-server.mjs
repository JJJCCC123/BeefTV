import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { access, mkdir, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { telaModel } from './tela-catalog.mjs';
import { alive, identity, prepareJob, readJSON, writeJSON } from './tela-jobs.mjs';

const safeId = /^[a-zA-Z0-9_-]{1,160}$/;
export async function createTelaServer(config) {
  if (!Array.isArray(config.args) || !config.args.every(value => typeof value === 'string')) throw new Error('Tela 启动参数无效');
  const root = resolve(config.dataDir);
  await mkdir(root, { recursive: true });
  const jobs = new Map();
  for (const id of await readdir(root)) {
    if (!safeId.test(id)) continue;
    try { const state = await readJSON(join(root, id, 'state.json')); jobs.set(id, state); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  let pumping = false, accepting = Promise.resolve(), closed = false;
  const stateOf = async id => {
    if (!jobs.has(id)) throw Object.assign(new Error('没有找到原 Tela 任务，不会重新提交'), { status: 404 });
    const state = await readJSON(join(root, id, 'state.json'));
    jobs.set(id, state);
    return state;
  };
  const pump = async () => {
    if (pumping || closed) return;
    pumping = true;
    try {
      const states = await Promise.all([...jobs.keys()].map(stateOf));
      if (states.some(state => state.status === 'processing')) return;
      const next = states.find(state => state.status === 'queued');
      if (!next) return;
      // The detached worker retains the receipt and finishes even when the
      // bridge/client restarts. Its exclusive lock prevents duplicate work.
      const directory = join(root, next.taskId);
      try { await access(join(directory, 'worker.lock')); return; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const child = spawn(process.execPath, [fileURLToPath(new URL('./tela-worker.mjs', import.meta.url)), directory], {
        windowsHide: true, detached: true, stdio: 'ignore',
      });
      child.on('error', () => {
        next.status = 'failed'; next.message = 'Tela 无法启动本地工作进程，请检查运行时配置';
        void writeJSON(join(directory, 'state.json'), next).catch(console.error);
      }); child.unref();
    } finally { pumping = false; }
  };
  const timer = setInterval(() => pump().catch(console.error), 500);
  timer.unref();
  const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const server = createServer(async (req, res) => {
    try {
      // No browser cross-origin API, no user supplied filesystem paths.
      if (req.headers.origin) return send(res, 403, { message: '请通过 BeefTV 本地后端访问 Tela' });
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'GET' && (path === '/health' || path === '/models')) {
        await Promise.all([access(config.executable), access(config.ffprobe)]);
        return send(res, 200, path === '/models' ? [telaModel] : { ok: true, ready: true });
      }
      if (req.method === 'POST' && path === '/jobs') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { message: '需要 JSON 请求' });
        let bytes = 0; const chunks = [];
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 420 * 1024 * 1024) throw Object.assign(new Error('参考素材请求过大'), { status: 413 });
          chunks.push(chunk);
        }
        const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const id = identity(request), directory = join(root, id);
        const accept = async () => {
          if (jobs.has(id)) return stateOf(id);
          await prepareJob(request, directory, config);
          const state = { taskId: id, status: 'queued', createdAt: Date.now() };
          await writeJSON(join(directory, 'state.json'), state); jobs.set(id, state);
          return state;
        };
        const operation = accepting.then(accept);
        accepting = operation.catch(() => {});
        const state = await operation;
        send(res, 200, { taskId: id, status: state.status === 'queued' ? 'processing' : state.status, ...(state.message ? { message: state.message } : {}) });
        void pump().catch(console.error);
        return;
      }
      if (req.method === 'POST' && path === '/free') {
        const states = await Promise.all([...jobs.keys()].map(stateOf));
        return send(res, 200, { released: !states.some(state => ['queued', 'processing'].includes(state.status)) });
      }
      const match = /^\/jobs\/([a-zA-Z0-9_-]{1,160})(\/video)?$/.exec(path);
      if (req.method === 'GET' && match) {
        const state = await stateOf(match[1]);
        if (match[2]) {
          if (state.status !== 'succeeded') return send(res, 409, { message: '原任务尚未完成' });
          const file = join(root, match[1], 'output.mp4');
          res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': (await stat(file)).size, 'Cache-Control': 'no-store' });
          await pipeline(createReadStream(file), res); return;
        }
        if (state.status === 'processing' && !alive(state.workerPid)) {
          return send(res, 409, { message: 'Tela 原任务运行被中断，结果尚未确认；请检查本地日志，不会自动重新生成' });
        }
        if (state.status === 'queued') {
          try { await access(join(root, match[1], 'worker.lock')); return send(res, 409, { message: 'Tela 原任务正在交接，结果尚未确认；不会重新提交' }); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        return send(res, 200, { taskId: state.taskId, status: state.status === 'queued' ? 'processing' : state.status,
          ...(state.message ? { message: state.message } : {}) });
      }
      send(res, 404, { message: '未找到 Tela 接口' });
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const message = error.code ? 'Tela 本地文件不可用，请检查服务配置和推理日志' : error.message;
      send(res, error.status || 400, { message });
    }
  });
  server.on('close', () => { closed = true; clearInterval(timer); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = await readJSON(resolve(process.argv[2]));
  const server = await createTelaServer(config);
  server.listen(config.port || 8766, '127.0.0.1', () => console.log('Tela 本地任务服务已启动'));
}
