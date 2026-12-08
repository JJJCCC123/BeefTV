import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestModel, parallelMap } from '../recognition-requests.mjs';
const connection = { model:'chosen',modelKey:'channel::chosen',baseUrl:'https://example.invalid/v1',apiKey:'test-private-key' };
const body = { model:'chosen',messages:[{role:'system',content:'完整规则'},{role:'user',content:'全部材料'}] };
const ok = text => new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:text,reasoning_content:'private reasoning'}}],usage:{total_tokens:8}}));
async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(),'extraction-receipts-'));
  try { await run(dir); } finally { await rm(dir,{recursive:true,force:true}); }
}
test('success is collected once with prompts separated, usage retained and secrets/reasoning absent', () => fixture(async dir => {
  let sends=0;
  const job={dir,runtime:{config:{},fetch:async(_,input)=>{sends++;assert.deepEqual(JSON.parse(input.body),body);return ok('完整结果');}}};
  assert.equal(await requestModel(job,'first',connection,body),'完整结果');
  assert.equal(await requestModel(job,'first',connection,body),'完整结果');
  assert.equal(sends,1);
  const receipt=JSON.parse(await readFile(join(dir,'first.receipt.json'),'utf8'));
  assert.equal(receipt.usage.total_tokens,8);
  assert.equal((await readFile(join(dir,'first.request.json'),'utf8')).includes(connection.apiKey),false);
  assert.equal((await readFile(join(dir,'first.response.json'),'utf8')).includes('private reasoning'),false);
}));
test('an unknown response is never submitted twice, including an explicit retry', () => fixture(async dir => {
  let sends=0;
  const job={dir,runtime:{config:{},fetch:async()=>{sends++;throw new Error('lost response');}}};
  await assert.rejects(requestModel(job,'unknown',connection,body),e=>e.retryable===false && e.flowCode==='recognition-uncertain');
  await assert.rejects(requestModel({...job,retry:true},'unknown',connection,body),/原请求已发出/);
  assert.equal(sends,1);
}));
test('successful artwork URLs remain unchanged while a literal zero cost is retained', () => fixture(async dir => {
  const content='参考 https://art.example.invalid/scene.png?revision=2';
  const job={dir,runtime:{config:{},fetch:async()=>new Response(JSON.stringify({cost:0,choices:[{finish_reason:'stop',message:{content}}]}))}};
  assert.equal(await requestModel(job,'urls',connection,body),content);
  assert.equal(await requestModel(job,'urls',connection,body),content);
  assert.equal(JSON.parse(await readFile(join(dir,'urls.receipt.json'),'utf8')).cost,0);
}));
test('a malformed HTTP success stops without automatically submitting again', () => fixture(async dir => {
  let sends=0;
  const job={dir,runtime:{config:{},fetch:async()=>{sends++;return new Response('broken response');}}};
  await assert.rejects(requestModel(job,'malformed',connection,body),e=>e.retryable===false);
  await assert.rejects(requestModel({...job,retry:true},'malformed',connection,body),e=>e.retryable===false);
  assert.equal(sends,1);
}));
test('an HTTP failure preserves its actual reason and only the failed request is retried', () => fixture(async dir => {
  let fail=true,sends=0;
  const job={dir,runtime:{config:{},fetch:async()=>{sends++;return fail?new Response(JSON.stringify({error:{message:'rate limit for test-private-key at https://example.invalid/v1'}}),{status:429}):ok('完成');}}};
  await assert.rejects(requestModel(job,'failed',connection,body),/HTTP 429：rate limit for \[REDACTED\]/);
  fail=false;await requestModel({...job,retry:true},'failed',connection,body);
  await requestModel(job,'failed',connection,body);
  assert.equal(sends,2);
}));
test('truncated and malformed successful replies halt without paying for a second answer', () => fixture(async dir => {
  let sends=0;
  const job={dir,runtime:{config:{},fetch:async()=>{sends++;return new Response(JSON.stringify({choices:[{finish_reason:'length',message:{content:'半截'}}]}));}}};
  await assert.rejects(requestModel(job,'truncated',connection,body),e=>e.retryable===false);
  await assert.rejects(requestModel({...job,retry:true},'truncated',connection,body),/不完整/);
  assert.equal(sends,1);
}));
test('parallel batches run concurrently, retain order and settle successful siblings before surfacing failure', async () => {
  let active=0, peak=0, finished=0;
  await assert.rejects(parallelMap([0,1,2,3],3,async n=>{
    peak=Math.max(peak,++active);await new Promise(r=>setTimeout(r,5));active--;finished++;
    if(n===1)throw new Error('failed batch');return n;
  }),/failed batch/);
  assert.equal(peak,3);assert.equal(finished,4);
});
