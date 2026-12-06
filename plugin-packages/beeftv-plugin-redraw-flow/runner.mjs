import { createInterface } from 'node:readline';
import { executeWorkflow } from './runner-core.mjs';
import { createRuntime } from './runtime.mjs';
import { publicFailure } from './faults.mjs';
import { runtimeForCanvas } from '../beeftv-plugin-laoli-flow/runtime.mjs';

const lines = createInterface({ input: process.stdin });
let started = false;
const control = new AbortController();
lines.on('line', async line => {
  if (started) { try { if (JSON.parse(line).stop) control.abort(); } catch { /* Ignore malformed control frames. */ } return; }
  started = true;
  let runtime;
  try {
    const boot = JSON.parse(line);
    runtime = await createRuntime(boot, undefined, { signal: control.signal });
    runtime = await runtimeForCanvas(runtime);
    const result = await executeWorkflow(boot.request, runtime, () => control.signal.aborted);
    if (['h3-options', 'video-options', 'configure'].includes(boot.request.action)) process.stdout.write(JSON.stringify({ result }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ failure: publicFailure(error) }) + '\n');
    process.exitCode = 1;
  } finally { await runtime?.close(); lines.close(); process.stdin.destroy(); }
});
