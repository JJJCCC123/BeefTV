import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile,mkdir,access } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { saveJson } from './pipeline.mjs';

const exec=promisify(execFile);

export async function exportShotMedia(config,dir,manifest,signal){
 signal?.throwIfAborted();
 const cachePath=join(dir,'shot-media.json');
 const fingerprint=createHash('sha256').update(JSON.stringify({source:manifest.sourceHash,shots:manifest.shots.map(s=>[s.index,s.start,s.end]),width:960,version:1})).digest('hex');
 let cache;
 try{cache=JSON.parse(await readFile(cachePath,'utf8'));}
 catch(e){if(e.code!=='ENOENT')throw e;}
 if(cache?.fingerprint===fingerprint){
  await Promise.all(cache.shots.map(s=>access(join(dir,s.file))));
  return cache;
 }
 const shots=manifest.shots;
 if(!shots.length||Math.abs(shots[0].start)>0.0001||Math.abs(shots.at(-1).end-manifest.duration)>0.001)throw new Error('镜头未完整覆盖原片');
 for(let i=0;i<shots.length;i++){
  if(shots[i].end<=shots[i].start||i&&Math.abs(shots[i].start-shots[i-1].end)>0.0001)throw new Error('镜头区间有空缺或重叠');
 }
 await mkdir(join(dir,'shots'),{recursive:true});
 const probe=JSON.parse((await exec(config.ffprobe,['-v','error','-show_streams','-of','json',config.sourcePath],{windowsHide:true,signal,maxBuffer:2e6})).stdout);
 const video=probe.streams.find(s=>s.codec_type==='video');
 const [fpsNumerator,fpsDenominator]=video.r_frame_rate.split('/').map(Number);
 const fps=fpsNumerator/fpsDenominator;
 if(!Number.isFinite(fps)||fps<=0)throw new Error('原片帧率无效');
 const height=Math.round(video.height*960/video.width/2)*2;
 const cuts=shots.slice(1).map(s=>s.start).join(',');
 const args=['-y','-v','error','-threads','2','-filter_threads','1','-i',config.sourcePath,'-map','0:v:0','-map','0:a:0','-vf','scale=960:-2','-fps_mode','cfr','-r',video.r_frame_rate,'-c:v','libx264','-threads','2','-preset','fast','-crf','23','-bf','0','-sc_threshold','0'];
 if(cuts)args.push('-force_key_frames','expr:'+shots.slice(1).map(s=>`eq(n,${Math.round(s.start*fps)})`).join('+'));
 args.push('-c:a','aac','-ar','48000','-f','segment','-segment_start_number','1','-segment_time_delta',String(0.5/fps),'-reset_timestamps','1','-segment_format','mp4','-segment_format_options','movflags=+faststart');
 if(cuts)args.push('-segment_times',cuts);
 else args.push('-segment_time',String(manifest.duration+1));
 args.push(join(dir,'shots','shot-%03d.mp4'));
 // Decode the source once. Segmentation changes only the display media, never model requests.
 await exec(config.ffmpeg,args,{windowsHide:true,signal,maxBuffer:2e6});
 const outputs=[];
 for(const shot of shots){
  signal?.throwIfAborted();
  const file=`shots/shot-${String(shot.index).padStart(3,'0')}.mp4`;
  const info=JSON.parse((await exec(config.ffprobe,['-v','error','-show_streams','-show_format','-of','json',join(dir,file)],{windowsHide:true,signal,maxBuffer:2e6})).stdout);
  const v=info.streams.find(s=>s.codec_type==='video'),a=info.streams.find(s=>s.codec_type==='audio');
  const expectedFrames=Math.round((shot.end-shot.start)*fps);
  if(!a||Number(v?.nb_frames)!==expectedFrames)throw new Error(`镜 ${shot.index} 帧数或音轨核查失败`);
  outputs.push({...shot,file,hash:createHash('sha256').update(await readFile(join(dir,file))).digest('hex'),media:{width:960,height,fps,frames:Number(v.nb_frames),duration:Number(v.duration),audioDuration:Number(a.duration),bytes:Number(info.format.size)}});
 }
 cache={fingerprint,shots:outputs};
 await saveJson(cachePath,cache);
 return cache;
}
