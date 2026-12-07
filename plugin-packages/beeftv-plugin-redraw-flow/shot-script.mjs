// The imitation mode's segmented script is arithmetic over the shot table: which shots share a video, how long each
// row runs and which line sits on which shot. No model writes it, so the source's shots and lines stay as they are.
import { lineSeconds } from './segment-script.mjs';

// Raised whenever the arithmetic below changes, so scripts built under the old rules are built again.
export const scriptRevision = 2;

const section = (text, name) => String(text || '').match(new RegExp(`^##\\s*${name}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'm'))?.[1] || '';
const cell = text => String(text || '').replace(/\s*\n\s*/g, ' ').replace(/[|｜]/g, '／').trim();
const seconds = value => String(Number(value.toFixed(1)));
const sentences = text => text.match(/[^。？！?!…]+[。？！?!…]*/gu)?.map(part => part.trim()).filter(Boolean) || [text];
const silentKind = kind => /画外|旁白|OS|内心|心声|独白|电话|手机|通话/i.test(kind || '');

// Reads the recognition text back as data: the people, each line's source seconds, each shot.
export function parseShotTable(text) {
  const cast = [...section(text, '人物').matchAll(/^-\s*([^：:\n]+?)(?:[：:]\s*(.*))?$/gm)].map(match => ({ name: match[1].trim(), look: (match[2] || '').trim() }));
  const lines = [...section(text, '原声文案').matchAll(/^\s*\d+[.、．]\s*[^\n]+\n\s*\[原片\s*([\d.]+)\s*—\s*([\d.]+)\s*秒\]/gm)]
    .map(match => ({ start: Number(match[1]), end: Number(match[2]) }));
  const shots = [...section(text, '原片镜头').matchAll(/^\s*\d+[.、．]\s*([\d.]+)\s*—\s*([\d.]+)\s*秒((?:｜[^｜：:\n]*)*)[：:]\s*(?:【([^】\n]*)】)?(.*)$/gm)].map(match => {
    const notes = match[3].split('｜').map(note => note.trim()).filter(Boolean), people = notes.find(note => note.startsWith('入画'));
    return { start: Number(match[1]), end: Number(match[2]), place: notes.find(note => !note.startsWith('入画')) || '',
      people: people ? people.replace(/^入画\s*/, '').split('、').map(name => name.trim()).filter(Boolean) : [],
      framing: (match[4] || '').trim(), picture: match[5].trim() };
  });
  return { cast, lines, shots };
}

// A line that runs over several shots is cut at its sentence ends, one part per shot, so the cut-aways keep their sound.
function placeLines(shots, lines) {
  const held = shots.map(() => []);
  lines.forEach(line => {
    // A line that opens just before a cut and is mostly said after it belongs to the next shot.
    let first = Math.max(0, shots.findLastIndex(shot => shot.start <= line.start));
    const next = shots[first + 1];
    const before = shots[first].end - line.start;
    if (next && before < 1 && before < Math.min(next.end, line.end) - next.start) first++;
    const parts = sentences(line.line);
    const last = Math.max(first, shots.findLastIndex(shot => shot.start < line.end - 0.3));
    const span = Math.min(last - first + 1, parts.length);
    for (let i = 0; i < span; i++) {
      const text = i < span - 1 ? parts[i] : parts.slice(i).join('');
      held[first + i].push({ speaker: line.speaker, kind: line.kind, line: text });
    }
  });
  return held;
}

// A shot keeps its source length unless its lines need longer at the video model's speaking rate.
function shotRows(shot, lines) {
  const length = Math.max(1, shot.end - shot.start), picture = (shot.framing ? `【${shot.framing}】` : '') + shot.picture;
  if (!lines.length) return [{ seconds: length, picture }];
  const needs = lines.map(item => lineSeconds(item.line)), spare = Math.max(0, length - needs.reduce((sum, need) => sum + need, 0)) / lines.length;
  return lines.map((item, i) => ({ ...item, seconds: needs[i] + spare, picture: i ? `（同一个镜头不切，接上一行）${picture}` : picture }));
}

// Shots in one place share a video up to the model's length; a longer stay in one place is divided evenly at shot changes.
function groupShots(shots, maxSeconds) {
  const runs = [];
  for (const shot of shots) {
    const run = runs.at(-1);
    if (run && (!shot.place || shot.place === run.place)) run.shots.push(shot);
    else runs.push({ place: shot.place, shots: [shot] });
  }
  // The fewest videos that fit, and among those the most even lengths.
  return runs.flatMap(run => {
    const best = [{ count: 0, cost: 0 }];
    for (let end = 1; end <= run.shots.length; end++) {
      let seconds = 0;
      for (let start = end - 1; start >= 0; start--) {
        seconds += run.shots[start].seconds;
        if (seconds > maxSeconds && start < end - 1) break;
        const option = { count: best[start].count + 1, cost: best[start].cost + seconds * seconds, start, seconds };
        if (!best[end] || option.count < best[end].count || option.count === best[end].count && option.cost < best[end].cost) best[end] = option;
      }
    }
    const groups = [];
    for (let end = run.shots.length; end > 0; end = best[end].start) groups.unshift({ place: run.place, shots: run.shots.slice(best[end].start, end), seconds: best[end].seconds });
    return groups;
  });
}

/**
 * table: parseShotTable(recognition text). lines: the upstream lines in order ({ speaker, kind, line }), the source's
 * own or the polished ones; there must be as many as the recognition heard, since each takes its source seconds.
 */
export function buildScript({ table, lines, maxSeconds }) {
  if (!table.shots.length) throw new Error('识别结果里没有「## 原片镜头」，请重新执行原片识别');
  if (lines.length !== table.lines.length) throw new Error(`上游台词有 ${lines.length} 句，原片识别有 ${table.lines.length} 句；润色只能改措辞，不能增删句子`);
  const held = placeLines(table.shots, lines.map((line, i) => ({ ...line, ...table.lines[i] })));
  const shots = table.shots.map((shot, i) => {
    const rows = shotRows(shot, held[i]);
    return { ...shot, rows, seconds: rows.reduce((sum, row) => sum + row.seconds, 0) };
  });
  const names = table.cast.map(person => person.name), places = [...new Set(shots.map(shot => shot.place).filter(Boolean))];
  const body = groupShots(shots, maxSeconds).map((group, index) => {
    const rows = group.shots.flatMap(shot => shot.rows);
    const seen = new Set(group.shots.flatMap(shot => shot.people));
    for (const row of rows) if (row.line && !silentKind(row.kind) && names.includes(row.speaker)) seen.add(row.speaker);
    const cast = names.filter(name => seen.has(name)), place = group.place || '原片未写明';
    let clock = 0;
    const table = rows.map(row => {
      const start = clock;
      clock += row.seconds;
      return `| ${seconds(start)}—${seconds(clock)} | ${cell(row.picture)} | ${row.line ? `**${row.speaker}（${row.kind}）：** ${cell(row.line)}` : '—'} | — |`;
    });
    return [`## 第${String(index + 1).padStart(2, '0')}段｜${cell(place.split(/[，,]/).at(-1))}｜${seconds(clock)}秒`,
      `**时间地点：** ${cell(place)}`, `**出场：** ${cast.join('、') || '无'}`, `**关键帧：** ${cell(rows[0].picture)}`, '',
      '| 秒 | 画面 | 台词 | 表情 · 语气 · 内心 |', '|---|---|---|---|', ...table, '', `**段尾：** ${cell(group.shots.at(-1).picture)}`].join('\n');
  });
  return ['# 分段剧本（按原片镜头表排）', '', '## 人物', '| 称呼 | 身份 | 外观 |', '|---|---|---|',
    ...table.cast.map(person => `| ${cell(person.name)} |  | ${cell(person.look)} |`), '', '## 场景', ...places.map(place => cell(place)), '', body.join('\n\n')].join('\n') + '\n';
}
