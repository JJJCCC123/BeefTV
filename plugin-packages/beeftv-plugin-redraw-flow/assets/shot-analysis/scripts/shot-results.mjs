import { mergeResults,time,batchResult } from './result.mjs';

export const fields={location:'场景',characters:'人物',appearance_and_wardrobe:'外貌服装',blocking_and_gaze:'位置视线',action_and_expression:'动作表情',props_and_relations:'道具关系',shot_size:'景别',camera_angle:'角度',camera_movement:'运镜',lighting_color:'光色',transition:'转场',other_sounds:'音乐环境音效',screen_text:'画面文字'};

export function shotResults(manifest,batches){
 if(!manifest)return {shots:[],utterances:[],complete:false};
 const result=mergeResults(manifest,batches);
 for(const shot of result.shots){
  shot.uncertainties=batches.filter(b=>batchResult(b)&&b.shots.some(s=>s.index===shot.index)).flatMap(b=>(batchResult(b).uncertainties??[]).map(text=>`识别批 ${b.index}：${text}`));
  shot.needsBoundaryReview=shot.details.some(d=>/由[二三四五六七八九十\d]+段|段内.*(?:硬切|快剪)|快速剪辑组成/.test(d.location+' '+d.action_and_expression+' '+d.transition));
 }
 return result;
}

export function renderShot(shot,result,seamReview=null){
 const lines=[`原镜 ${String(shot.index).padStart(3,'0')} · ${time(shot.start)}—${time(shot.end)}`,`视频只含本镜 ${time(shot.end-shot.start)}，保持原片帧率。切点为本地检测候选，尚未全部人工复核。`];
 if(shot.needsBoundaryReview)lines.push('切点待复核：识别返回提到本镜内还有快切，当前候选可能包含多个镜头，不能视为已切准。');
 if(!shot.details.length)lines.push('本镜尚未识别。');
 for(const detail of shot.details){
  if(shot.details.length>1)lines.push(`本镜识别范围 ${time(detail.start)}—${time(detail.end)}`);
  for(const [key,label]of Object.entries(fields)){
   const value=Array.isArray(detail[key])?detail[key].join('、'):detail[key];
   if(value)lines.push(`${label}：${value}`);
  }
 }
 const seam=seamReview?.seam;
 if(seam&&shot.start<seam.end&&shot.end>seam.start)lines.push(`跨镜专项复核（自动识别，未人工听校）：“${seam.sentence}”约为 ${time(seam.start)}—${time(seam.end)} 的同一句；原批次时码存在冲突，不应按切点重复算作两句。`);
 const related=result.utterances.filter(u=>u.start<shot.end&&u.end>shot.start);
 if(related.length)lines.push(related.some(u=>u.timing==='segment')?'原声记录（片段范围未逐句对齐，不据此判定本镜人物正在说这些台词）':'原声记录（时码为模型估计；跨镜整句保留，不按画面截断）');
 for(const u of related){
  const owner=result.shots.find(s=>u.start<s.end&&u.end>s.start);
  if(owner.index!==shot.index){lines.push(`延续原声 ${u.id}，完整原话见原镜 ${String(owner.index).padStart(3,'0')}；${u.timing==='segment'?'共用该片段听写，逐句画面对应未知':'同一句跨镜关联'}。`);continue;}
  lines.push(`${u.id} · ${time(u.start)}—${time(u.end)} · ${u.speaker}（${u.type}）：${u.text}${u.delivery?'〔'+u.delivery+'〕':''}`);
 }
 if(shot.uncertainties.length)lines.push('本镜所属识别批的待复核项（模型报告）',...shot.uncertainties.map(t=>'• '+t));
 return lines.join('\n\n');
}
