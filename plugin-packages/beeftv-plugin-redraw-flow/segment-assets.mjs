// Program-only asset matching: every script segment gets its reference list by name, never by a model.
import { parseSegments, splitNames } from './segment-script.mjs';

const placeOnly = place => String(place || '').replace(/^[^，,]*?(?:清晨|早上|上午|中午|下午|傍晚|黄昏|夜晚|深夜|夜里|白天|晚上|凌晨|夜)[^，,]*[，,]\s*/, '');

// "小满的求救手机" must match a script that only says "手机", and "小满家厨房与玄关" a place that says
// "厨房": try the full name, each joined part, the part after the last "的", then shorter endings.
export function nameKeys(name) {
  const full = String(name || '').trim(), keys = new Set([full]);
  for (const part of full.split(/[与和及、]/)) {
    const tail = part.split('的').at(-1).trim();
    keys.add(part.trim()); keys.add(tail);
    for (let i = 1; i <= tail.length - 2; i++) keys.add(tail.slice(i));
  }
  return [...keys].filter(key => key.length >= 2).sort((a, b) => b.length - a.length);
}
const bestKey = (name, text) => nameKeys(name).find(key => text.includes(key));
const sceneParts = name => { const [place, title] = String(name || '').split(/——|--/); return { place: place.trim(), title: title?.trim() || '' }; };

// The script's own cast table supplies each subject's look for the video prompt.
export function scriptCast(text) {
  const section = String(text || '').match(/^##\s*人物\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m)?.[1] || '';
  return section.split('\n').filter(line => /^\s*\|/.test(line)).map(line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim()))
    .filter(cells => cells.length >= 3 && !/^:?-{2,}/.test(cells[0]) && cells[0] !== '称呼')
    .map(([name, identity, look]) => ({ name, identity, look }));
}

// Exact name or alias first; a looser "民警" ⊂ "出警民警" match uses names only, so an alias such as
// "爸爸的女儿" can never claim the father.
const findCharacter = (assets = [], name) => assets.find(item => item.name === name || item.aliases?.includes(name))
  || assets.find(item => item.name.includes(name) || name.includes(item.name));

// The keyframe is the opening instant only: the people its prompt puts in frame and the segment's first scene.
// Someone who enters later in the segment must not be painted into the opening still. Props are those the frame
// names or the previous segment ended with ("听电话" still holds the phone the last segment ended on).
export function openingRefs(match, keyframe) {
  const frame = [keyframe.scene, keyframe.camera, keyframe.moment].join('\n'), carried = `${frame}\n${match.previousEnding || ''}`;
  return { characters: keyframe.visible.map(name => match.characters.find(item => item.role === name)).filter(Boolean),
    scenes: match.scenes.slice(0, 1), props: match.props.filter(prop => bestKey(prop.name, carried)) };
}

/**
 * assets: { characters, scenes, props: [{ nodeId, name, aliases? }], voices: [{ nodeId, roles: [] }] }
 * limits: { images, audios } of the selected video model; one image slot is held for the keyframe.
 * limits.crops: { [sheetNodeId]: { face, costume } } crop nodes the video uses instead of the whole sheet.
 */
export function matchSegments(script, assets, limits = {}) {
  const segments = parseSegments(script), maxImages = limits.images ?? 9, maxAudios = limits.audios ?? 3;
  return segments.map((segment, position) => {
    const label = `第${String(segment.index).padStart(2, '0')}段`;
    const text = [segment.firstFrame, segment.ending, ...segment.rows.flatMap(row => [row.picture, row.acting])].join('\n');
    const cast = splitNames(segment.cast);
    const characters = [], missing = [];
    // role is what this segment calls the person; the director and the prompts use it.
    for (const name of cast) {
      const asset = findCharacter(assets.characters, name);
      if (asset && !characters.some(item => item.nodeId === asset.nodeId)) characters.push({ ...asset, role: name });
      else if (!asset) missing.push(name);
    }
    const place = placeOnly(segment.place);
    // A scene cut lists the segments it covers ("对应原文段落"); that is the surest link. Older cuts named
    // "地点——段名" follow the segment title; the place is the last fallback.
    const covering = (assets.scenes || []).filter(scene => scene.segments?.includes(segment.index));
    const titled = (assets.scenes || []).filter(scene => {
      const cut = sceneParts(scene.name).title;
      return cut && segment.title && (cut.startsWith(segment.title) || segment.title.startsWith(cut));
    });
    const scenes = covering.length ? covering.slice(0, 2) : titled.length ? titled.slice(0, 2)
      : (assets.scenes || []).map(scene => ({ scene, key: bestKey(sceneParts(scene.name).place, place) }))
        .filter(item => item.key).sort((a, b) => b.key.length - a.key.length).slice(0, 2).map(item => item.scene);
    if (!scenes.length && assets.scenes?.length === 1) scenes.push(assets.scenes[0]);
    const props = (assets.props || []).filter(prop => bestKey(prop.name, text));
    const speakers = [...new Set(segment.rows.filter(row => row.speaker).map(row => row.speaker))];
    const voices = speakers.flatMap(speaker => (assets.voices || []).filter(voice => voice.roles.includes(speaker)).slice(0, 1).map(voice => ({ ...voice, speaker })));
    // For the video a person's sheet is cut into face and costume (two slots). The keyframe holds slot 1; when the
    // slots run short, props drop from the end first, then costumes from the last person back; faces always stay.
    const room = maxImages - 1, cut = limits.crops || {};
    for (const [i, item] of characters.entries()) if (cut[item.nodeId]) characters[i] = { ...item, ...cut[item.nodeId] };
    let used = characters.reduce((count, item) => count + (item.costume ? 2 : 1), 0) + scenes.length;
    for (const item of [...characters].reverse()) if (used > room && item.costume) { delete item.costume; used--; }
    const droppedProps = [];
    for (const prop of props) (used < room ? used++ : droppedProps.push(prop));
    const problems = [];
    if (missing.length) problems.push(`${label}出场的「${missing.join('、')}」没有对应的人物图`);
    if (!scenes.length && assets.scenes?.length) problems.push(`${label}的「${place || segment.place}」没有对应的场景图`);
    if (used > room) problems.push(`${label}的人物和场景参考共 ${used} 张，超过模型可用的 ${room} 张`);
    if (voices.length > maxAudios) problems.push(`${label}有 ${voices.length} 个固定音色，超过模型可用的 ${maxAudios} 条`);
    return { index: segment.index, title: segment.title, seconds: segment.seconds, segment, previousEnding: segments[position - 1]?.ending || '',
      characters, scenes, props: props.filter(prop => !droppedProps.includes(prop)), droppedProps, voices, problems };
  });
}
