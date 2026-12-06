import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseResponse } from './result.mjs';

// Saved successful responses are never sent to the provider again.
export async function recoverResponses(dir,batches){
 for(const b of batches.filter(b=>['failed','uncertain'].includes(b.status))){
  try{
   const raw=JSON.parse(await readFile(join(dir,`batch-${b.index}-response.json`),'utf8'));
   if(raw.choices?.[0]?.finish_reason==='length')throw new Error('识别输出达到长度上限，请缩小本批');
   const parsed=parseResponse(raw.choices[0].message.content,b);
   b.result=parsed.data;b.meta={...b.meta,usage:raw.usage,finishReason:raw.choices[0].finish_reason,jsonClosingRepaired:parsed.repaired,reusedResponse:true};b.status='completed';delete b.error;
  }catch(e){if(e.code!=='ENOENT'){b.status='failed';b.error=e.message;}}
 }
}
