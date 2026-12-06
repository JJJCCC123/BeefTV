import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture.mjs';
import { approvalStamp } from '../state.mjs';
import { browserApprovalStamp } from '../basis.mjs';
import { workflowBinding } from '../../beeftv-plugin-redraw-flow/model.mjs';

test('browser WebCrypto and runner produce the same approval identity for every stage', async t => {
  for (const mode of ['original', 'adaptation', 'benchmark', 'hotspot']) {
    const doc = (await fixture(t, mode)).get();
    for (const stage of Object.keys(workflowBinding(doc).stages)) {
      assert.equal(await browserApprovalStamp(doc, stage), approvalStamp(doc, stage));
    }
  }
});
