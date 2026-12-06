import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readH3Status } from '../h3-status.mjs';

test('official read API preserves accepted IDs, retry counts and failure reasons without private payloads', async t => {
  const requests = [];
  let response = { dispatching: true, occupied: 1, concurrencyLimit: 3,
    license: { private: 'must not escape' }, items: [{ queueId: 'original', taskId: 'remote',
      status: 'failed', progress: 65, progressKnown: true, backendStatus: 'CLIENT_TERMINATED',
      serverAccepted: true, autoRetryCount: 2, retryAt: 123,
      error: 'private upstream URL', failure: { reason: 'network_failed', stage: 'poll', httpStatus: 502,
        businessCode: '502', serverMessage: 'private upstream URL' } }] };
  const server = createServer((req, res) => {
    requests.push([req.method, req.url]);
    if (!response) { res.writeHead(503); res.end('unavailable'); return; }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(response));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const observed = await readH3Status(url), item = observed.items[0];
  assert.equal(observed.occupied, 1);
  assert.equal(item.taskId, 'remote'); assert.equal(item.serverAccepted, true);
  assert.equal(item.backendStatus, 'CLIENT_TERMINATED'); assert.equal(item.autoRetryCount, 2);
  assert.equal(item.retryAt, 123);
  assert.deepEqual(item.failure, { reason: 'network_failed', stage: 'poll', httpStatus: 502, businessCode: '502' });
  assert.equal(item.error, undefined); assert.equal(observed.license, undefined);
  response = { items: [{ queueId: 'waiting', progress: 0, progressKnown: false }] };
  assert.equal((await readH3Status(url)).items[0].progress, undefined);
  response = { items: null }; assert.equal(await readH3Status(url), null);
  response = null; assert.equal(await readH3Status(url), null);
  assert(requests.every(([method, path]) => method === 'GET' && path === '/api/status'));
});
