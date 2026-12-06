import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h3Port } from './fixtures/h3-port.mjs';
import { executeVideos } from '../runtime-videos.mjs';

for (const model of ['local-h3-ref2va::h3Ref2va', 'configured-api::video']) {
  test(`recovering accepted client jobs with ${model} selected never launches the client`, { timeout: 10000 }, async t => {
    const port = await h3Port(t), canvas = await port.canvas('accepted-client');
    await canvas.adapter.submitGeneration('1', ['1']);
    const doc = canvas.current(), controller = doc.nodes.find(node => node.id === 'control');
    const original = structuredClone(doc.nodes.find(node => node.id === '1'));
    doc.nodes.find(node => node.id === 'template').metadata.model = model;
    port.connection({ clientRunning: false, portAlive: false });
    const before = port.events.length;
    let nativeSubmissions = 0;
    Object.assign(canvas.runtime, {
      prepareVideoDrafts: async () => ({ nodeIds: ['1'], executionId: controller.metadata.redrawWorkflow.executionId }),
      addVoiceReferences: async () => {},
      submitGeneration: async () => { nativeSubmissions++; assert.fail('accepted client job must not be resubmitted locally'); },
    });
    await assert.rejects(executeVideos(canvas.runtime, () => false, { retryItem: (_, operation) => operation() }), { flowCode: 'client-not-running' });
    assert.deepEqual(port.events.slice(before), ['status']);
    assert.deepEqual(canvas.current().nodes.find(node => node.id === '1'), original);
    assert.equal(port.items.length, 1);
    assert.equal(nativeSubmissions, 0);
    assert.equal(canvas.current().nodes.find(node => node.id === 'template').metadata.model, model);
  });
}
