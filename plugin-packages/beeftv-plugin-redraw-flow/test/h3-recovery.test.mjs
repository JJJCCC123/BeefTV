import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recoverH3Item } from '../h3-queue.mjs';

const failure = overrides => ({ queueId: 'original', status: 'failed', taskId: 'remote', failure: { reason: 'remote_task_failed', stage: 'poll' }, ...overrides });
const neverMutate = () => assert.fail('The official CLI has no retry or redownload command');

test('observes client automatic retry on the original ID without a host mutation', async () => {
  const job = { queueId: 'original', state: 'accepted', taskId: 'remote' }, saved = [];
  const save = async value => saved.push(structuredClone(value));
  assert.equal(await recoverH3Item(neverMutate, job, failure(), save, 1000), 'checking');
  await recoverH3Item(neverMutate, job, { status: 'pending', queueId: 'original' }, save, 61000);
  assert.equal(job.queueId, 'original'); assert.equal(job.taskId, undefined);
  assert.equal(job.history[0].taskId, 'remote'); assert.equal(job.retryCount, undefined);
  assert.equal(job.failureSeenAt, undefined); assert(saved.length > 0);
});

test('known client retries share the three retry budget; missing counts remain unknown', async () => {
  const job = { queueId: 'original' }, save = async () => {};
  for (let count = 1; count <= 3; count++) await recoverH3Item(neverMutate, job, failure({ status: 'pending', retryAt: 99, autoRetryCount: count }), save, count * 60000);
  assert.equal(job.retryCount, 3);
  await assert.rejects(recoverH3Item(neverMutate, job, failure({ autoRetryCount: 3 }), save, 240000), error => error.retryExhausted);
  const unknown = { queueId: 'original' };
  await recoverH3Item(neverMutate, unknown, { status: 'running' }, save, 1000);
  assert.equal(unknown.clientRetryCount, undefined);
});

test('persistent explicit failure stops collection while keeping the original receipt', async () => {
  const job = { queueId: 'original', taskId: 'remote' }, save = async () => {};
  await recoverH3Item(neverMutate, job, failure(), save, 1000);
  await assert.rejects(recoverH3Item(neverMutate, job, failure(), save, 61000), error => error.retryExhausted && /回执保留/.test(error.message));
  assert.equal(job.queueId, 'original'); assert.equal(job.taskId, 'remote');
});

test('query failures and uncertain remote outcomes never enqueue or retry a paid task', async () => {
  for (const reason of ['network_failed', 'upstream_error', 'response_contract_invalid', undefined]) {
    const job = { queueId: 'original' }, item = failure({ failure: { stage: 'poll', reason } });
    for (const now of [1000, 61000, 121000]) assert.equal(await recoverH3Item(neverMutate, job, item, async () => {}, now), 'checking');
    assert.equal(job.retryCount, undefined);
  }
});

test('official queue failures without structured reasons retain accepted remote tasks as unknown', async () => {
  for (const identity of [{ taskId: 'remote' }, { queueTaskId: 'remote-queue' }, { serverAccepted: true }]) {
    const job = { queueId: 'original' };
    const item = { queueId: 'original', status: 'failed', progress: 65, error: 'Gateway unavailable', ...identity };
    for (const now of [1000, 61000, 121000]) {
      assert.equal(await recoverH3Item(neverMutate, job, item, async () => {}, now), 'checking');
      assert.equal(job.failureSeenAt, undefined);
    }
    assert.equal(job.queueId, 'original');
    assert.equal(job.taskId, identity.taskId);
    assert.equal(job.queueTaskId, identity.queueTaskId);
    assert.equal(job.retryCount, undefined);
  }
});

test('successful generation waits for its original download without unsupported CLI commands', async () => {
  const job = { queueId: 'original' }, item = { status: 'completed', taskId: 'ready', backendStatus: 'SUCCESS' };
  for (const now of [1000, 61000]) assert.equal(await recoverH3Item(neverMutate, job, item, async () => {}, now), 'downloading');
  assert.equal(job.retryCount, undefined);
});

test('a confirmed execution failure stops rather than being treated as a query outage', async () => {
  const job = { queueId: 'original' }, item = failure({ failure: { reason: 'definite_program_error', stage: 'poll' } });
  assert.equal(await recoverH3Item(neverMutate, job, item, async () => {}, 1000), 'checking');
  await assert.rejects(recoverH3Item(neverMutate, job, item, async () => {}, 61000), error => error.retryExhausted);
});
