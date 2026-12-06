import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToolResult } from '../assets/shot-analysis/scripts/mcp-client.mjs';
import { retryingClient } from '../shared.mjs';
import { retryOperation } from '../retry.mjs';

const message = '当前节点的模型暂不可用，请重新选择模型后再生成';
const detail = { code: 5, message, reason: 'generation_model_unavailable' };
const response = value => ({ isError: true, content: [{ type: 'text', text: JSON.stringify(value) }] });

test('model rejection preserves the public message and reason across CLI error envelope shapes', () => {
  for (const envelope of [detail, { error: detail }, { error: { message: JSON.stringify(detail) } }]) {
    assert.throws(() => parseToolResult(response(envelope)), error => {
      assert.equal(error.message, message);
      assert.equal(error.reason, detail.reason);
      assert.equal(error.code, 5);
      return true;
    });
  }
  assert.deepEqual(parseToolResult({ content: [{ type: 'text', text: '{"result":{"complete":true}}' }] }), { complete: true });
});

test('unavailable model stops at the rejected proposal once and remains resumable after configuration is fixed', async () => {
  let calls = 0, waits = 0, fixed = false;
  const client = retryingClient({ call: async () => {
    calls++;
    return fixed ? { proposalId: 'valid-proposal' } : parseToolResult(response(detail));
  } }, async () => { waits++; });
  const state = {};
  const execute = () => retryOperation(() => client.call('canvas.generation.propose', { nodeIds: ['restoration'] }), {
    state, delay: async () => { waits++; },
  });
  await assert.rejects(execute(), error => error.message === message && error.reason === detail.reason && error.retryable === false);
  assert.equal(calls, 1);
  assert.equal(waits, 0);
  assert.equal(state.exhausted, undefined);
  fixed = true;
  assert.deepEqual(await execute(), { proposalId: 'valid-proposal' });
  assert.equal(calls, 2);
});
