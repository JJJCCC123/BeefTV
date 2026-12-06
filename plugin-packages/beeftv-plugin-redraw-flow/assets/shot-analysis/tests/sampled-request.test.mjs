import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestUnit, sendSampledRequest } from '../scripts/sampled-request.mjs';

const signal = new AbortController().signal;
async function fixture(handler, run) {
  const directory = await mkdtemp(join(tmpdir(), 'sampled-request-'));
  const server = createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const providerSettings = join(directory, 'settings.json');
    await writeFile(providerSettings, JSON.stringify({ settings: { customProviders: [{ id: 'fixture',
      apiUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'private-test-key' }] } }));
    const config = { providerSettings, providerId: 'fixture', model: 'fixture' };
    const unit = { id: 'a1', kind: 'audio', clipStart: 0, clipEnd: 1 };
    await run({ directory, config, unit });
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}

test('a real socket disconnect keeps an unknown receipt and a redacted underlying transport cause', () => fixture((req) => {
  req.socket.destroy();
}, async ({ directory, config, unit }) => {
  await assert.rejects(requestUnit(config, directory, unit, '音轨识别', [], signal, sendSampledRequest, async () => {}), /回执未知/);
  assert.equal(unit.status, 'uncertain'); assert.equal(unit.attempt, 1);
  const diagnostic = await readFile(join(directory, 'a1-attempt-1-error.json'), 'utf8');
  assert.match(diagnostic, /UND_ERR_SOCKET/);
  assert(!diagnostic.includes('127.0.0.1')); assert(!diagnostic.includes('private-test-key'));
}));

test('an interrupted success response body stays unknown even after HTTP headers have arrived', () => fixture((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{');
  setTimeout(() => res.destroy(), 20);
}, async ({ directory, config, unit }) => {
  await assert.rejects(requestUnit(config, directory, unit, '音轨识别', [], signal, sendSampledRequest, async () => {}), /回执未知/);
  assert.equal(unit.status, 'uncertain'); assert.equal(unit.responseStatus, 200);
}));

test('HTTP rejection and invalid returned JSON are real failures eligible for the normal retry budget', () => fixture((req, res) => {
  res.writeHead(503); res.end('private upstream rejection');
}, async ({ directory, config, unit }) => {
  await assert.rejects(requestUnit(config, directory, unit, '音轨识别', [], signal, sendSampledRequest, async () => {}), /HTTP 503/);
  assert.equal(unit.status, 'failed'); assert.equal(unit.responseStatus, 503);
  delete unit.responseStatus;
  await assert.rejects(requestUnit(config, directory, unit, '音轨识别', [], signal,
    async () => ({ status: 200, raw: '{}' }), async () => {}), /未正常结束/);
  assert.equal(unit.status, 'failed'); assert.equal(unit.attempt, 2);
}));

test('a failure before submission is retryable and never masquerades as an accepted request', () => fixture((req, res) => res.end(),
  async ({ directory, config, unit }) => {
    config.providerId = 'missing-provider';
    await assert.rejects(requestUnit(config, directory, unit, '音轨识别', [], signal, sendSampledRequest, async () => {}), /尚未发出/);
    assert.equal(unit.status, 'failed');
    await assert.rejects(requestUnit(config, directory, unit, '音轨识别', [], signal,
      async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('private connection'), { code: 'ECONNREFUSED' }) }); },
      async () => {}), /ECONNREFUSED/);
    assert.equal(unit.status, 'failed');
  }));
