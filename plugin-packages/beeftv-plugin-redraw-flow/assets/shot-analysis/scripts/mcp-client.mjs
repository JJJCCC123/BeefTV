import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

// The local controller remains available across desktop exits and restarts.
export function deferredConnection(config){
  let current=null;
  return {
    async call(name,args){
      const pending=current??=connect(config);
      let client;
      try{client=await pending;return await client.call(name,args);}
      catch(e){
        if(!client||/连接已结束|runtime_not_found|未发现运行中的|EPIPE/.test(e.message)){
          if(current===pending)current=null;
          client?.close();
        }
        throw e;
      }
    },
    async close(){if(current){const pending=current;current=null;try{(await pending).close();}catch{}}}
  };
}

export async function connect(config) {
  const text = await readFile(config.codexConfig, 'utf8');
  const section = text.match(/\[mcp_servers\.beeftv\.env\]\s*([\s\S]*?)(?=\n\[|$)/)?.[1];
  if (!section) throw new Error('未找到当前 BeefTV MCP 客户端配置');
  const env = { ...process.env };
  for (const line of section.split('\n')) {
    const m = line.match(/^\s*(BEEFTV_[A-Z_]+)\s*=\s*("(?:[^"\\]|\\.)*")\s*$/);
    if (m) env[m[1]] = JSON.parse(m[2]);
    const literal = line.match(/^\s*(BEEFTV_[A-Z_]+)\s*=\s*'([^']*)'\s*$/);
    if (literal) env[literal[1]] = literal[2];
  }
  env.BEEFTV_DATA_DIR = config.dataDir;
  const child = spawn(config.cli, ['mcp', 'serve'], { env, windowsHide: true, stdio: ['pipe','pipe','pipe'] });
  let id = 0;
  const pending = new Map();
  createInterface({ input: child.stdout }).on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(operationError(msg.error)); else entry.resolve(msg.result);
  });
  let stderr='';
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-2000);});
  child.on('exit', code => {
    for (const entry of pending.values()) entry.reject(new Error(`BeefTV 连接已结束（${code}）：${stderr}`));
    pending.clear();
  });
  const request = (method, params) => new Promise((resolve,reject) => {
    const n = ++id;
    pending.set(n, {resolve,reject});
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n');
  });
  await request('initialize', {protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'shot-analysis-local',version:'0.1.0'}});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  const listing = await request('tools/list', {});
  const names = new Set(listing.tools.map(x=>x.name));
  return {
    close:()=>child.kill(),
    async call(name,args) {
      name=names.has(name)?name:name.replaceAll('_','.');
      if (!names.has(name)) throw new Error(`工作区未提供 ${name}`);
      const response = await request('tools/call', {name,arguments:args});
      return parseToolResult(response);
    }
  };
}

function operationError(value) {
  let detail = value?.error ?? value;
  // Older CLI versions wrap the operation envelope inside message.
  if (typeof detail?.message === 'string') {
    try {
      const nested = JSON.parse(detail.message);
      if (nested && typeof nested.message === 'string') detail = nested;
    } catch { /* A plain public message needs no decoding. */ }
  }
  return Object.assign(new Error(detail?.message || (typeof detail === 'string' ? detail : '业务操作未能完成')), {
    ...(detail?.code !== undefined ? { code: detail.code } : {}),
    ...(detail?.reason ? { reason: detail.reason } : {}),
    ...(detail?.details ? { details: detail.details } : {}),
  });
}

export function parseToolResult(response) {
  const item = response.content?.find(x => x.type === 'text');
  let value;
  try { value = JSON.parse(item?.text ?? 'null'); }
  catch { throw new Error(item?.text || '空业务回执'); }
  if (response.isError || value?.error) throw operationError(value);
  return value?.result ?? value;
}
