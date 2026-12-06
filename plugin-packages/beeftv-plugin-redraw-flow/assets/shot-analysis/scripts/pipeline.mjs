import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash,randomUUID } from 'node:crypto';
import { createSceneDetector } from './scene-detector.mjs';
import { promptFor } from './rules.mjs';
import { parseResponse, mergeResults, renderResult } from './result.mjs';
const exec=promisify(execFile);
export async function saveJson(path,data){
 const temporary=path+'.'+randomUUID()+'.tmp';
 await writeFile(temporary,JSON.stringify(data,null,2));
 for(let attempt=0;;attempt++){
  try{await rename(temporary,path);return;}
  catch(error){
   if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt>=5)throw error;
   await new Promise(resolve=>setTimeout(resolve,25*2**attempt));
  }
 }
}
const decodeLimits=['-threads','2','-filter_threads','1','-filter_complex_threads','1'];
export function groupShots(shots,duration,target=60,context=2){
 const batches=[];
 let start=0;
 while(start<duration-0.001){
  const limit=Math.min(start+target,duration);
  const cuts=shots.map(s=>s.end).filter(t=>t>start+0.001&&t<=limit+0.00001);
  // A long continuous shot remains whole; target is a grouping preference, never a cut.
  const end=cuts.length?cuts.at(-1):shots.find(s=>s.end>start+0.001)?.end??duration;
  batches.push({index:batches.length+1,start,end,clipStart:Math.max(0,start-context),clipEnd:Math.min(duration,end+context),shots:shots.filter(s=>s.start<end-0.00001&&s.end>start+0.00001),status:'pending'});
  start=end;
 }
 return batches;
}
export async function detect(config,dir,signal){
 const sourceHash=createHash('sha256').update(await readFile(config.sourcePath)).digest('hex');
 const probe=JSON.parse((await exec(config.ffprobe,['-v','error','-show_streams','-show_format','-of','json',config.sourcePath],{windowsHide:true,signal,maxBuffer:2e6})).stdout);
 const duration=+probe.format.duration;
 if(!probe.streams.some(s=>s.codec_type==='audio'))throw new Error('原片没有音轨，不能执行音画联合识别');
 const width=96,height=54,frameBytes=width*height*3;
 const {stdout,stderr}=await exec(config.ffmpeg,['-hide_banner',...decodeLimits,'-i',config.sourcePath,'-map','0:v:0','-an','-vf',`scale=${width}:${height},showinfo`,'-threads','1','-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer',windowsHide:true,signal,maxBuffer:220*1024*1024});
 const times=[...stderr.toString().matchAll(/\bn:\s*\d+\s+pts:\s*[-\d]+\s+pts_time:([\d.e+-]+)/g)].map(m=>+m[1]);
 if(times.length*frameBytes!==stdout.length)throw new Error(`解码帧与时间戳不一致：${times.length} / ${stdout.length/frameBytes}`);
 const detector=createSceneDetector({method:'adaptive',threshold:config.threshold,minSceneSeconds:config.minSceneSeconds,ignoreBlackBorders:true});
 const boundaries=[];
 for(let i=0;i<times.length;i++){boundaries.push(...detector.processFrame(stdout.subarray(i*frameBytes,(i+1)*frameBytes),times[i]));if(i%120===0)await new Promise(resolve=>setImmediate(resolve));}
 boundaries.push(...detector.finish());
 const points=[0,...boundaries.filter(t=>t>0&&t<duration-config.minSceneSeconds),duration];
 const shots=points.slice(0,-1).map((start,i)=>({index:i+1,start,end:points[i+1],keyframeTime:(start+points[i+1])/2}));
 const manifest={sourceHash,duration,decodedFrames:times.length,detector:{method:'adaptive',threshold:config.threshold,minSceneSeconds:config.minSceneSeconds,ignoreBlackBorders:true,width,height},shots};
 await saveJson(join(dir,'manifest.json'),manifest);
 return manifest;
}
export async function exportBatch(config,dir,batch,signal){
 signal.throwIfAborted();
 const file=`batch-${String(batch.index).padStart(2,'0')}.mp4`;
 await exec(config.ffmpeg,['-y','-hide_banner','-loglevel','error',...decodeLimits,'-ss',String(batch.clipStart),'-i',config.sourcePath,'-t',String(batch.clipEnd-batch.clipStart),'-map','0:v:0','-map','0:a:0','-vf','scale=960:-2','-fps_mode','passthrough','-c:v','libx264','-threads','2','-preset','fast','-crf','23','-c:a','aac','-ar','24000','-ac','1','-movflags','+faststart',join(dir,file)],{windowsHide:true,signal,maxBuffer:2e6});
 const hash=createHash('sha256').update(await readFile(join(dir,file))).digest('hex');
 const probe=JSON.parse((await exec(config.ffprobe,['-v','error','-show_streams','-show_format','-of','json',join(dir,file)],{windowsHide:true,signal,maxBuffer:2e6})).stdout);
 if(!probe.streams.some(s=>s.codec_type==='audio')||Math.abs(+probe.format.duration-(batch.clipEnd-batch.clipStart))>0.6)throw new Error(`片段 ${batch.index} 导出缺音轨或时长不符`);
 const video=probe.streams.find(s=>s.codec_type==='video');
 batch.file=file;batch.hash=hash;
 batch.media={duration:+probe.format.duration,bytes:+probe.format.size,width:video.width,height:video.height,frameRate:video.avg_frame_rate,audio:probe.streams.find(s=>s.codec_type==='audio').codec_name};
 return batch;
}
export async function exportKeyframes(config,dir,manifest,signal){
 await mkdir(join(dir,'keyframes'),{recursive:true});
 // Decode once for all requested timestamps instead of launching one decoder per shot.
 const count=manifest.shots.map(s=>`gte(t,${s.keyframeTime})`).join('+');
 await exec(config.ffmpeg,['-y','-v','error',...decodeLimits,'-i',config.sourcePath,'-map','0:v:0','-an','-vf',`select='gt(${count},selected_n)',scale=480:-2`,'-fps_mode','vfr','-threads','1','-q:v','3',join(dir,'keyframes','shot-%03d.jpg')],{windowsHide:true,signal,maxBuffer:1e6});
 for(const s of manifest.shots)s.keyframe=`keyframes/shot-${String(s.index).padStart(3,'0')}.jpg`;
 await saveJson(join(dir,'manifest.json'),manifest);
}
export async function recognize(config,dir,batch,signal){
 const settings=JSON.parse(await readFile(config.providerSettings,'utf8'));
 const provider=settings.settings.customProviders.find(p=>p.id===config.providerId);
 if(!provider?.apiKey||!provider?.apiUrl)throw new Error('原 MiMo 连接未配置完整');
 const prompt=[config.executionRules?`【节点当前规则】\n${config.executionRules}\n\n【本批传输格式】\n以上规则的自然语言格式用于最终逐镜文本展示。本次后台分批识别请使用下方 JSON 骨架；时码使用附件相对时间，程序会还原到原片时间。候选切点有疑问时记录到 uncertainties，不擅自改变本批镜号。`:'',promptFor(batch)].filter(Boolean).join('\n\n');
 await writeFile(join(dir,`batch-${batch.index}-prompt.txt`),prompt);
 const payload={model:config.model,stream:false,max_tokens:22000,response_format:{type:'json_object'},thinking:{type:'disabled'},messages:[{role:'user',content:[{type:'text',text:prompt},{type:'video_url',video_url:{url:'data:video/mp4;base64,'+(await readFile(join(dir,batch.file))).toString('base64')}}]}]};
 const timeout=AbortSignal.timeout(180000);
 const started=Date.now();
 await saveJson(join(dir,`batch-${batch.index}-request.json`),{index:batch.index,startedAt:new Date().toISOString(),sourceHash:batch.hash});
 const response=await fetch(provider.apiUrl.replace(/\/$/,'')+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+provider.apiKey,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.any([signal,timeout])});
 const raw=await response.text();
 await writeFile(join(dir,`batch-${batch.index}-response.json`),raw);
 if(!response.ok)throw new Error(`MiMo 返回 HTTP ${response.status}；响应已保存，请检查该批`);
 let value;try{value=JSON.parse(raw);}catch{throw new Error('MiMo 响应不是 JSON');}
 const text=value.choices?.[0]?.message?.content;
 if(typeof text!=='string')throw new Error('MiMo 响应没有识别正文');
 await writeFile(join(dir,`batch-${batch.index}-response.txt`),text);
 const parsed=parseResponse(text,batch);
 batch.result=parsed.data;
 batch.meta={elapsedMs:Date.now()-started,usage:value.usage,finishReason:value.choices[0].finish_reason,jsonClosingRepaired:parsed.repaired,model:value.model};
 if(batch.meta.finishReason==='length')throw new Error('识别输出达到长度上限，请缩小本批');
 await saveJson(join(dir,`batch-${batch.index}-result.json`),{result:batch.result,meta:batch.meta});
 return batch;
}
