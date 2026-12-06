import { flowFault } from './faults.mjs';
import { maxRetries } from './retry.mjs';

// Classify the legacy MCP error at the boundary before transport retries. A
// rejected revision needs a fresh read; replaying the stale document cannot work.
export function revisionCheckedClient(connection) {
  return { ...connection, call: async (tool, params) => {
    try { return await connection.call(tool, params); }
    catch (error) {
      if (tool === 'canvas.document.commit' && /revision|conflict|版本/i.test(error.message)) {
        throw Object.assign(flowFault('canvas-conflict', '画布版本刚发生变化，请重试当前操作；不会覆盖新编辑。'), { retryable: true });
      }
      throw error;
    }
  } };
}

// Rebuild only the intended change against the latest document. Generation and
// paid submissions are never part of this retry section.
export function updateCurrentDocument(runtime, build) {
  return runtime.exclusive(async () => {
    for (let attempt = 0; ; attempt++) {
      runtime.checkStopped();
      const doc = await runtime.read();
      const next = await build(doc);
      try { return await runtime.commitUnlocked(doc, next); }
      catch (error) {
        if (error.flowCode !== 'canvas-conflict' || attempt >= maxRetries) throw error;
        await runtime.delay(100 * (attempt + 1));
      }
    }
  });
}
