import { sameUtterance } from './sampled-result.mjs';

export function parseResponse(text, batch) {
  const fenced=text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```/i);
  let body=fenced?fenced[1]:text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  let repaired=false;
  let data;
  try {data=JSON.parse(body);} catch (original) {
    // Only close unfinished containers; never invent missing values or content.
    let quoted=false,escape=false;
    const stack=[];
    for(const ch of body){
      if(quoted){if(escape)escape=false;else if(ch==='\\')escape=true;else if(ch==='"')quoted=false;}
      else if(ch==='"')quoted=true;
      else if(ch==='{'||ch==='[')stack.push(ch==='{'?'}':']');
      else if(ch==='}'||ch===']'){if(stack.pop()!==ch)throw original;}
    }
    if(quoted||!stack.length)throw original;
    try{data=JSON.parse(body+stack.reverse().join(''));repaired=true;}catch{throw original;}
  }
  const singleton=Array.isArray(data)&&data.length===1&&data[0]&&typeof data[0]==='object';
  if(singleton)data=data[0];
  if(!Array.isArray(data.shots)||!Array.isArray(data.utterances))throw new Error('识别结果缺少镜头或对白数组');
  if(!data.audio_access||/unavailable|无法访问|不能访问|无法听|未能访问|未能听/.test(data.audio_access))throw new Error('模型未确认能够访问原声音轨');
  const expected=batch.shots.map(s=>s.index);
  const actual=data.shots.map(s=>s.index);
  if(actual.length!==expected.length||new Set(actual).size!==actual.length||expected.some(id=>!actual.includes(id)))throw new Error('识别镜号覆盖不完整');
  // Explicitly silent intervals are sound annotations, not empty dialogue.
  // Keep the provider response on disk and leave every spoken word untouched.
  const silent=data.utterances.filter(u=>typeof u.text==='string'&&!u.text.trim()&&['无','无对白','无台词','no_speech','silence'].includes(u.type));
  if(silent.length){
    const ids=new Set(silent.map(u=>u.id));
    data.utterances=data.utterances.filter(u=>!silent.includes(u));
    for(const shot of data.shots)if(Array.isArray(shot.utterance_ids))shot.utterance_ids=shot.utterance_ids.filter(id=>!ids.has(id));
  }
  const duration=batch.clipEnd-batch.clipStart;
  for(const u of data.utterances){
    if(!Number.isFinite(u.start)||!Number.isFinite(u.end)||u.start<0||u.end<u.start||u.end>duration+0.25||typeof u.text!=='string'||!u.text.trim())throw new Error('对白时码或正文无效');
  }
  for(const s of data.shots){
    if(typeof s.action_and_expression!=='string'||!s.action_and_expression.trim())throw new Error(`原镜 ${s.index} 缺少动作描述`);
    if(!Number.isFinite(s.start)||!Number.isFinite(s.end)||s.start<0||s.end<s.start||s.end>duration+0.25)throw new Error(`原镜 ${s.index} 时码无效`);
  }
  data.uncertainties=Array.isArray(data.uncertainties)?data.uncertainties:[];
  if(silent.length)data.uncertainties.push(`模型另列 ${silent.length} 段空文本的无对白标注，未计入原声句子；完整原响应保留。`);
  if(repaired)data.uncertainties.push('返回 JSON 缺少末尾容器结束符；程序仅补全结束符，原文另存。');
  if(singleton)data.uncertainties.push('模型将唯一结果对象包在数组内，程序提取该对象，未改写识别内容。');
  if(fenced&&text.trim().slice(fenced[0].length).trim())data.uncertainties.push('JSON 之后还有模型附注，完整原文已另存。');
  return {data,repaired};
}
export const time=s=>{const ms=Math.round(s*1000);return `${Math.floor(ms/60000).toString().padStart(2,'0')}:${Math.floor(ms/1000%60).toString().padStart(2,'0')}.${(ms%1000).toString().padStart(3,'0')}`;};
const normalized=t=>t.replace(/[\s，。！？、,.!?“”"「」：:；;]/g,'');
export const batchResult = batch => batch.status === 'completed' ? batch.result : batch.partialResult;
export function mergeResults(manifest,batches){
 const shots=manifest.shots.map(s=>({...s,details:[],utteranceIds:[]}));
 const utterances=[],uncertainties=[];
 for(const b of batches){
  const d=batchResult(b);
  if(!d)continue;
  for(const text of d.uncertainties)uncertainties.push(`批 ${b.index}：${text}`);
  for(const s of d.shots){
   const target=shots.find(x=>x.index===s.index);
   target.details.push({batch:b.index,start:Math.max(b.start,target.start),end:Math.min(b.end,target.end),...Object.fromEntries(Object.entries(s).filter(([k])=>!['index','start','end','utterance_ids'].includes(k)))});
  }
  for(const u of d.utterances){
   const start=u.start+b.clipStart,end=u.end+b.clipStart,mid=(start+end)/2;
   // Keep a crossing utterance when it intersects the main interval, then deduplicate by time and text.
   if(end<=b.start||start>=b.end)continue;
   const key=normalized(u.text);
   const duplicate=utterances.find(v=>v.batch!==b.index&&u.timing!=='segment'&&v.timing!=='segment'&&(d.recognition_method==='sampled_av'
    ? sameUtterance(v,{...u,start,end})
    : Math.min(v.end,end)-Math.max(v.start,start)>-0.35&&Math.abs(v.start-start)<2.0&&(normalized(v.text)===key||normalized(v.text).includes(key)||key.includes(normalized(v.text)))));
   if(duplicate){
    const previous=normalized(duplicate.text);
    if(key!==previous)uncertainties.push(`跨批对白包含关系合并：${duplicate.text} / ${u.text}；保留较完整版本，需听校。`);
    if(key.length>previous.length){Object.assign(duplicate,u,{start,end,batch:b.index,contextMerged:true});}
    continue;
   }
   utterances.push({...u,id:`b${b.index}-${u.id}`,start,end,batch:b.index,contextOnly:mid<b.start||mid>=b.end});
  }
 }
 utterances.sort((a,b)=>a.start-b.start||a.end-b.end);
 utterances.forEach((u,i)=>{u.id=`u${String(i+1).padStart(3,'0')}`;});
 for(const s of shots)s.utteranceIds=utterances.filter(u=>u.start<s.end&&u.end>s.start).map(u=>u.id);
 return {duration:manifest.duration,shots,utterances,uncertainties,complete:batches.length>0&&batches.every(b=>b.status==='completed')&&shots.every(s=>s.details.length>0)};
}
export function renderResult(result,title='原片逐镜音画描述'){
 const segments=result.utterances.some(u=>u.timing==='segment');
 const lines=[`# ${title}`,`覆盖 ${time(0)}—${time(result.duration)}；${result.shots.length} 个本地候选镜头，${result.utterances.length} ${segments?'条原声记录（含片段听写）':'句识别对白'}。`,
  segments?'本地切点用于定位；片段听写时间为实际附件范围，未逐句对齐、分离说话人或分析环境声音。图片子批未获取音轨是识别分工，不否定下方已成功的独立原声听写。':'本地切点用于定位；对白时码为模型估计，尚未逐句人工听校。'];
 if(!result.complete)lines.push('当前为部分结果，未识别镜头明确列为待完成。');
 for(const s of result.shots){
  lines.push(`\n## 原镜 ${String(s.index).padStart(3,'0')} · ${time(s.start)}—${time(s.end)}`);
  if(!s.details.length)lines.push('画面待识别');
  for(const d of s.details){
   if(s.details.length>1)lines.push(`本镜片段：${time(d.start)}—${time(d.end)}`);
   for(const [key,label]of Object.entries({location:'场景',characters:'人物',appearance_and_wardrobe:'外貌与服装',blocking_and_gaze:'位置与视线',action_and_expression:'动作与表情',props_and_relations:'道具与关系',shot_size:'景别',camera_angle:'角度',camera_movement:'运镜',lighting_color:'光色',transition:'转场',other_sounds:'音乐、环境与音效',screen_text:'画面文字'})){
    const value=Array.isArray(d[key])?d[key].join('、'):d[key];
    if(value)lines.push(`**${label}**：${value}`);
   }
  }
  for(const u of result.utterances.filter(u=>s.utteranceIds.includes(u.id))){
   if(u.timing==='segment')lines.push(`**原声片段 ${u.id}** · ${time(u.start)}—${time(u.end)}：完整听写见下方原声记录；本镜与该音频范围相交，未确定逐句画面对应。`);
   else lines.push(`**原声 ${u.id}** · ${time(u.start)}—${time(u.end)} · ${u.speaker}（${u.type}）：${u.text}${u.delivery?`〔${u.delivery}〕`:''}`);
  }
 }
 lines.push(segments?'\n## 完整原声记录（片段听写各列一次；时间不代表逐句对齐）':'\n## 完整原声逐句清单（每句仅列一次）');
 for(const u of result.utterances)lines.push(`${u.id} · ${time(u.start)}—${time(u.end)} · ${u.speaker}（${u.type}）：${u.text}`);
 if(result.uncertainties.length)lines.push('\n## 待复核项',...result.uncertainties.map(t=>`- ${t}`));
 return lines.join('\n\n');
}

// Display the returned batch directly. No extra AI rewriting or cross-batch summary.
export function renderBatch(batch,seamReview=null){
 const data=batch.result;
 const lines=[`片段 ${String(batch.index).padStart(2,'0')} · ${time(batch.start)}—${time(batch.end)}`,`实际送识别片段 ${time(batch.clipStart)}—${time(batch.clipEnd)}，含首尾上下文。`, '以下是本片段识别返回内容；原声时码为模型估计。'];
 const seam=seamReview?.seam;
 if(seam&&batch.start<seam.end&&batch.end>seam.start){
  lines.push('边缘专项复核（扩大原片范围后自动识别，未人工听校）',`“${seam.sentence}”被专项识别为 ${time(seam.start)}—${time(seam.end)} 的同一句话。原批次的时码存在冲突，下游不得把相邻片段里的这句话当成两次对白；原始返回保留如下。`,seam.assessment);
 }
 if(seamReview?.opening&&batch.start===0)lines.push('开头声音仍需听校：专项模型将其判断为背景歌词，具体字词不确定，不应据此补写人物对白。');
 const fields={location:'场景',characters:'人物',appearance_and_wardrobe:'外貌服装',blocking_and_gaze:'位置视线',action_and_expression:'动作表情',props_and_relations:'道具关系',shot_size:'景别',camera_angle:'角度',camera_movement:'运镜',lighting_color:'光色',transition:'转场',other_sounds:'音乐环境音效',screen_text:'画面文字'};
 for(const shot of data.shots){
  lines.push(`原镜 ${shot.index} · ${time(shot.start+batch.clipStart)}—${time(shot.end+batch.clipStart)}`);
  for(const [key,label]of Object.entries(fields)){const value=Array.isArray(shot[key])?shot[key].join('、'):shot[key];if(value)lines.push(`${label}：${value}`);}
 }
 lines.push('原声逐句记录');
 for(const u of data.utterances)lines.push(`${time(u.start+batch.clipStart)}—${time(u.end+batch.clipStart)} · ${u.speaker}（${u.type}）：${u.text}${u.delivery?'〔'+u.delivery+'〕':''}`);
 if(data.uncertainties?.length)lines.push('待复核项（模型报告，尚非确认结论）',...data.uncertainties.map(t=>'• '+t));
 return lines.join('\n\n');
}
