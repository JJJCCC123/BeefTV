const normalize = text => text.replace(/[\s，。！？、,.!?“”"「」：:；;]/g, '');

export function sameUtterance(a, b) {
  if (a.timing === 'segment' || b.timing === 'segment') return false;
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  const shortest = Math.min(a.end - a.start, b.end - b.start);
  if (overlap <= 0 || overlap < shortest * 0.5 || Math.abs(a.start - b.start) > 1.5) return false;
  const first = normalize(a.text), second = normalize(b.text);
  return first === second || Math.min(first.length, second.length) >= 4 && (first.includes(second) || second.includes(first));
}

export function mergeAudio(units) {
  const utterances = [], sounds = [], uncertainties = [];
  for (const unit of units) {
    uncertainties.push(...unit.result.uncertainties.map(text => `${unit.id}：${text}`));
    for (const item of unit.result.utterances) {
      const candidate = { ...item, start: item.start + unit.clipStart, end: item.end + unit.clipStart,
        speaker: `${unit.id} · ${item.speaker}〔声音候选，画面身份未确认〕`, unitId: unit.id };
      if (candidate.end <= unit.start || candidate.start >= unit.end) continue;
      const previous = utterances.find(other => other.unitId !== unit.id && sameUtterance(other, candidate));
      if (!previous) { utterances.push(candidate); continue; }
      if (normalize(previous.text) !== normalize(candidate.text)) uncertainties.push(`跨段同次发声保留较完整听写，需听校：${previous.text} / ${candidate.text}`);
      if (normalize(candidate.text).length > normalize(previous.text).length) Object.assign(previous, candidate);
    }
    for (const item of unit.result.sounds) {
      const start = Math.max(unit.start, item.start + unit.clipStart), end = Math.min(unit.end, item.end + unit.clipStart);
      if (start < end) sounds.push({ ...item, start, end });
    }
  }
  utterances.sort((a, b) => a.start - b.start || a.end - b.end);
  return { utterances, sounds, uncertainties };
}

const objects = items => items.length ? items.map(item => `${item.name}〔${item.localId}，${item.region}〕：${item.description}${item.ownerId ? `；归属本帧${item.ownerId}` : ''}`).join('；') : '无可确认对象';

// Expand every returned frame directly; never submit a second summary request.
export function assembleSampled(journal, { partial = false } = {}) {
  if (!partial && journal.units.some(unit => unit.status !== 'completed')) throw new Error('逐帧或原声子批尚未完成');
  const completed = journal.units.filter(unit => unit.status === 'completed');
  const audio = mergeAudio(completed.filter(unit => unit.kind === 'audio'));
  const observations = new Map(completed.filter(unit => unit.kind === 'frames').flatMap(unit => unit.result.frames).map(frame => [frame.id, frame]));
  const expected = journal.units.filter(unit => unit.kind === 'frames').flatMap(unit => unit.frames);
  if (!partial && (observations.size !== expected.length || expected.some(frame => !observations.has(frame.id)))) throw new Error('最终逐帧覆盖不完整');
  const uncertainties = [...audio.uncertainties,
    '画面按每镜每秒真实帧观察，短镜至少一帧；采样之间的动作、精确切点和运镜未连续核实，不应据此宣称完整连续视频审看。',
    journal.method === 'sampled_asr'
      ? '台词由专用语音模型独立听写；所列时间仅为实际音频片段范围，不是逐句发声时间。说话人、语气和音乐环境音未分离，不能按字幕或台词含义猜身份。'
      : '原声独立识别，时码为模型估计；声音候选尚未逐句与画面人物对齐，不能按字幕或台词含义猜身份。'];
  if (partial) uncertainties.push('当前仅展示已成功子请求的内容，未完成的画面或原声不补写，不交给下游。');
  const shots = journal.shots.flatMap(shot => {
    const frames = expected.filter(frame => frame.shotIndex === shot.index && observations.has(frame.id)).sort((a, b) => a.time - b.time);
    if (!frames.length) { if (partial) return []; throw new Error(`原镜${shot.index}缺少帧`); }
    const records = frames.map(frame => ({ ...frame, result: observations.get(frame.id) }));
    for (const frame of records) uncertainties.push(...(frame.result.uncertainties ?? []).map(text => `${frame.id} 原片${frame.time.toFixed(3)}秒：${text}`));
    const expand = get => records.map(frame => `[原片${frame.time.toFixed(3)}秒 ${frame.id}] ${get(frame.result)}`).join('\n');
    return [{
      index: shot.index, start: shot.start - journal.clipStart, end: shot.end - journal.clipStart,
      location: expand(frame => objects(frame.scenes)),
      characters: records.map(frame => `[${frame.id}] ${objects(frame.result.people)}`),
      action_and_expression: expand(frame => frame.visual),
      props_and_relations: expand(frame => objects(frame.props)),
      screen_text: expand(frame => frame.screen_text),
      camera_movement: '仅按所列采样帧确认可见构图；帧间运镜与连续动作待复核。',
      transition: '候选切点由本地检测，实际剪辑和帧间短暂画面待复核。',
      other_sounds: audio.sounds.filter(sound => sound.start < shot.end && sound.end > shot.start)
        .map(sound => `[原片${sound.start.toFixed(3)}—${sound.end.toFixed(3)}秒] ${sound.description}`).join('；')
        || (journal.method === 'sampled_asr' ? '专用听写未分析音乐、环境音和音效，不能据此判为无声' : '未识别到可确认的其他声音'),
      utterance_ids: [], sampled_frames: frames.map(({ id, time }) => ({ id, time })),
    }];
  });
  return { recognition_method: journal.method, audio_access: completed.some(unit => unit.kind === 'audio') ? '已独立访问原声音轨' : '原声音轨待识别', shots,
    utterances: audio.utterances.map((item, index) => ({ ...item, id: `a${index + 1}`, start: item.start - journal.clipStart, end: item.end - journal.clipStart })), uncertainties };
}
