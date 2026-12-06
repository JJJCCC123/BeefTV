import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { endpoint, json } from './common.mjs';
import { readJSON } from './tela-jobs.mjs';

let starting;
export async function ensureTela(ctx) {
  try { await json(ctx, '/health', {}, 5000); return; }
  catch (error) {
    // A reachable service's failures must be surfaced, never hidden by
    // starting a second GPU owner or retrying a render submission.
    if (error.cause?.code !== 'ECONNREFUSED') throw error;
  }
  if (!starting) {
    starting = start(ctx).finally(() => { starting = undefined; });
  }
  await starting;
}

async function start(ctx) {
  const settingsRoot = process.env.APPDATA || join(homedir(), ...(process.platform === 'win32' ? ['AppData', 'Roaming'] : ['.config']));
  const file = process.env.BEEFTV_TELA_CONFIG || join(settingsRoot, 'BeefTV', 'tela.json');
  let config;
  try { config = await readJSON(file); }
  catch { throw new Error('Tela 尚未配置，请先安装本地运行时并设置 Tela 启动配置'); }
  if (endpoint(ctx) !== `http://127.0.0.1:${config.port || 8766}`) throw new Error('Tela 启动配置与当前服务地址不一致');
  const child = spawn(process.execPath, [fileURLToPath(new URL('./tela-server.mjs', import.meta.url)), file], {
    detached: true, windowsHide: true, stdio: 'ignore',
  });
  let failure;
  child.once('error', error => { failure = error; }); child.unref();
  for (let attempt = 0; attempt < 50; attempt++) {
    ctx.signal?.throwIfAborted();
    if (failure) throw new Error('无法启动 Tela 本地任务服务');
    try { await json(ctx, '/health', {}, 1000); return; }
    catch (error) { if (error.cause?.code !== 'ECONNREFUSED') throw error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Tela 本地任务服务未能启动，请检查运行时配置');
}
