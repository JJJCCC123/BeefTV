import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecognitionExecutor } from '../recognition-executor.mjs';

function fixture() {
  const calls = [], canvas = { rules: 'edited rules', model: 'chosen::model' };
  let saved;
  const ports = {
    sync: async id => { calls.push(['sync', id]); saved = structuredClone(canvas); },
    status: async id => { calls.push(['status', id]); return { running: false }; },
    submit: async (id, request) => { calls.push(['submit', id, request, saved]); return { running: true }; },
    refresh: async id => { calls.push(['refresh', id]); },
  };
  const input = { canvasId: 'current-canvas', signal: new AbortController().signal };
  return { calls, canvas, ports, input };
}

test('the node button saves the live canvas then starts only recognition once', async () => {
  const { calls, canvas, ports, input } = fixture();
  await createRecognitionExecutor(ports)(input);
  assert.deepEqual(calls, [
    ['sync', input.canvasId], ['status', input.canvasId],
    ['submit', input.canvasId, { action: 'run', stage: 'recognition' }, canvas],
    ['refresh', input.canvasId],
  ]);
});

test('the extraction node button uses the same single-step contract with its own stage', async () => {
  const { calls, ports, input } = fixture();
  await createRecognitionExecutor(ports, 'extraction')(input);
  assert.deepEqual(calls[2].slice(0, 3), ['submit', input.canvasId, { action: 'run', stage: 'extraction' }]);
});

test('a running flow is not resubmitted or reported as another completed step', async () => {
  const { calls, ports, input } = fixture();
  ports.status = async () => ({ running: true });
  await assert.rejects(createRecognitionExecutor(ports)(input), /正在执行/);
  assert.deepEqual(calls, [['sync', input.canvasId]]);
});

test('a failed or uncertain submission propagates without another paid attempt', async () => {
  const { ports, input } = fixture();
  let attempts = 0;
  const failure = new Error('response lost');
  ports.submit = async () => { attempts++; throw failure; };
  await assert.rejects(createRecognitionExecutor(ports)(input), error => error === failure);
  assert.equal(attempts, 1);
});

test('cancelled or unsaved requests never start recognition', async () => {
  const { calls, ports, input } = fixture();
  const controller = new AbortController(); controller.abort();
  await assert.rejects(createRecognitionExecutor(ports)({ ...input, signal: controller.signal }));
  assert.deepEqual(calls, []);
  ports.sync = async () => { throw new Error('save failed'); };
  await assert.rejects(createRecognitionExecutor(ports)(input), /save failed/);
  assert.deepEqual(calls, []);
});

test('cancellation while saving prevents submitting the saved step', async () => {
  const { calls, ports, input } = fixture();
  const controller = new AbortController();
  ports.sync = async () => controller.abort();
  await assert.rejects(createRecognitionExecutor(ports)({ ...input, signal: controller.signal }));
  assert.deepEqual(calls, []);
});
