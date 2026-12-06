export const localRules = `本地拉片规则
1. 逐帧解码并使用真实帧时间戳检测切镜；保存原片镜号、起止时间和关键帧。
2. 自适应检测：阈值 3，最短候选 0.2 秒；黑边不参与稀释切镜分数。切点仍是候选，快切、闪光与渐变需要复核。
3. 一个分镜对应原片一段连续拍摄画面。实际剪接到新镜头才拆；同镜内的动作、表情、台词、运镜变化不单独拆镜，闪光也不能直接当切镜。
4. 短片在约一分钟内尽量整段识别；长片按候选镜头边界连续分组，默认目标60秒、首尾各2秒上下文，不按固定秒数截断连续长镜。分组不是分镜，跨镜台词按实际整句记录，不按切点截句。
5. 展示视频按原片实际帧时间逐镜裁切，保留帧率与音轨，不带邻镜上下文；快切、叠化及特效疑点明确标为待复核。
6. 每镜一个原生视频节点，连接本镜一个识别文本；一批包含多镜时仍须逐镜输出，不能一批只建一对节点。H3 生成时长与参考图限制属于后续生成分组。`;
export const avRules = `音画识别与合并规则
1. 每批一次请求：保留原帧率与原声音轨的 MP4 + 本批镜号及时间清单，同时识别音频和画面；不将识别视频降为每秒2帧，以免漏掉短镜头。
2. 逐镜详细记录人物、服装、位置视线、动作变化、道具、景别、角度、运镜、光色、转场和声音。
3. 逐句保留原话、语气词、否定词、说话人和可听语气，区分对白、画外音、旁白、OS、歌词。
4. 音频是听写依据，字幕单列，禁止用字幕冒充听写；听不清、无法确认及边界截断必须标注。
5. 仅输出原片事实，不润色、不续写、不生成提示词，不压缩为剧情概述。
6. 检查 JSON、镜号覆盖和时码范围；失败保留原文，只补失败批次，成功批次不重复收费。
7. 程序转换为原片时间，按原镜号合并。对白按主区间归属并去重，跨镜或重叠上下文中的同次发声只登记一次；不同时刻的真实重说分别保留。跨批整句合并有疑点时保留复核项。
8. 按实际原片镜号逐镜创建可播放视频节点及本镜原生文本结果，按镜号顺序收进一个文件夹；后台识别批次不能当作展示分镜。文本只映射本镜返回及跨镜对白关联，不另建整理节点，不调用 AI 二次总结。
9. 候选区间含多个实际构图切换时，按附件相对时间依次完整记录各段画面、动作和转场，并在 uncertainties 标出切换时间；不自行改变候选镜号。短画面、未知身份或局部模糊不等于视频无法访问，局部疑点标明时段并继续记录其他可确认事实。
10. 原声时间以实际听到为准，不照抄字幕出现时间。听不清不等于静音，可辨对白与静音标注不能覆盖同一时段。交付前核对短镜、人物、道具、动作结果、字幕和完整对白，保留真实重复次数。`;

export function promptFor(batch) {
  const list = batch.shots.map(s=>({index:s.index,start:+(Math.max(s.start,batch.start)-batch.clipStart).toFixed(3),end:+(Math.min(s.end,batch.end)-batch.clipStart).toFixed(3)}));
  const shotSchema=list.map(s=>({...s,location:'',characters:[],appearance_and_wardrobe:'',blocking_and_gaze:'',action_and_expression:'完整动作和表情变化',props_and_relations:'',shot_size:'',camera_angle:'',camera_movement:'',lighting_color:'',transition:'',utterance_ids:[],other_sounds:'',screen_text:'画面文字或字幕'}));
  return `${avRules}\n\n附件是一段带原声音轨的原片。所有返回时间以附件起点为0秒，时长 ${(batch.clipEnd-batch.clipStart).toFixed(3)} 秒。主识别范围 ${(batch.start-batch.clipStart).toFixed(3)}—${(batch.end-batch.clipStart).toFixed(3)} 秒；其余仅作跨句上下文。必须返回以下清单中每个镜号，首尾镜仅描述主区间内可见内容，保留原镜号，不重编号：\n${JSON.stringify(list)}\n\nshots数组必须严格为${list.length}项，index依次为${JSON.stringify(list.map(s=>s.index))}，每项start/end使用清单给定锚点。不允许新增镜号、合并相邻镜号或省略短镜。同机位、同人物也要逐项填全。上下文中的邻镜不能加入shots。发现清单内还有疑似切镜，仅在uncertainties报告位置，不自行加项；看不清则明确写看不清，不用邻镜内容替代。\n必须完整听取原声。连续一句跨镜头时仅建立一个句子，记录实际听到的整句，镜头引用对应句子id。上下文中延续的整句也可记录，其时码不能越出附件。画面字幕逐字另存 screen_text；字幕与原声不同必须说明。无法访问音轨时 audio_access 明确为 unavailable。方位、年龄、焦距及人物关系不能臆测。\n按下列JSON骨架逐项填写全部镜头（不要代码围栏）：{"audio_access":"实际能否访问原音轨及说明","shots":${JSON.stringify(shotSchema)},"utterances":[{"id":"u01","start":0,"end":1,"speaker":"人物称呼或未知","type":"对白/画外对白/旁白/OS/歌词","text":"完整原话","delivery":"仅可听语气"}],"uncertainties":["看不清、听不清、切镜错误、句子截断或其他疑点"]}。输出前核对shots数量、index和时码与清单一一对应。不要在详细描述后再作概述。`;
}
