export async function runQueue(items,concurrency,runItem,shouldStop=()=>false){
 if(!Number.isInteger(concurrency)||concurrency<1)throw new Error('识别并发必须为正整数');
 let cursor=0;
 async function worker(){
  while(!shouldStop()){
   const item=items[cursor++];
   if(item===undefined)return;
   await runItem(item);
  }
 }
 await Promise.all(Array.from({length:Math.min(concurrency,items.length)},worker));
}
