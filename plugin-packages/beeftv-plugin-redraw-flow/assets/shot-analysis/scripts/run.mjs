import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { executeCapability } from './capability.mjs';
import { deferredConnection } from './mcp-client.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
let mcp;
try {
  const args = process.argv.slice(2);
  if (args.includes('--describe')) {
    console.log(JSON.stringify({ name: '拉片', actions: ['preflight', 'local', 'run', 'status', 'publish'], canvasBindingRequired: false, nodeBindingRequired: false, input: 'canvasId + sourceNodeId / sourcePath', credentials: '读取现有模型配置，不在技能包中保存密钥' }));
  } else {
    const file = args.find(a => !a.startsWith('--'));
    let text = file ? await readFile(file, 'utf8') : '';
    if (!file) for await (const chunk of process.stdin) text += chunk;
    if (!text.trim()) throw new Error('请通过任务JSON文件或 stdin 指定本次视频；--describe 可查看入口');
    const task = JSON.parse(text.replace(/^\uFEFF/, ''));
    const action = args.find(a => /^--(preflight|local|run|status|publish)$/.test(a));
    if (action) task.action = action.slice(2);
    const config = JSON.parse(await readFile(join(root, 'references', 'runtime.json'), 'utf8'));
    const prompt = await readFile(join(root, 'references', 'recognition-rules.md'), 'utf8');
    mcp = deferredConnection(config);
    const result = await executeCapability(task, config, mcp, prompt);
    console.log(JSON.stringify(result));
    if (result.stage === 'failed' || result.publishError || result.stage === 'incomplete') process.exitCode = 1;
  }
} catch (e) { console.error(JSON.stringify({ stage: 'failed', error: e.message })); process.exitCode = 1; }
finally { await mcp?.close(); }
