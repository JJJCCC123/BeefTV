import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mergeResults, renderResult } from './result.mjs';
import { saveJson } from './pipeline.mjs';

// Keep canvas commits and partial transcripts in the same order, even when
// several recognition batches finish together.
export function createProgressPublisher(input, media, publisher, signal) {
  let tail = Promise.resolve();
  return (state, manifest, batches) => {
    const snapshot = structuredClone({ state, manifest, batches });
    const work = tail.then(async () => {
      signal.throwIfAborted();
      const result = mergeResults(snapshot.manifest, snapshot.batches);
      await saveJson(join(input.dir, 'merged-result.json'), result);
      await writeFile(state.resultPath, renderResult(result));
      signal.throwIfAborted();
      return publisher.publish(snapshot.state, snapshot.manifest, snapshot.batches, media.shots);
    });
    tail = work.catch(() => {});
    return work;
  };
}
