import {inputsOf, workflowBinding} from './model.mjs';
import {flowFault} from './faults.mjs';
import {videoSection} from './v8-output.mjs';

const normalize = text => text.replace(/[\s\p{P}\p{S}]/gu, '');
const quotes = text => [...text.matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"\n]+)"/g)]
  .map(match => normalize(match[1] || match[2] || match[3] || match[4])).filter(Boolean);

function scriptDialogue(text) {
  return text.split('\n').flatMap(line => {
    if (!/^\s*△/.test(line)) return quotes(line);
    // Quoted lyric fragments in action lines are also speech; retain explicitly
    // stated repetitions rather than treating them as an optional substring.
    let previous = 0;
    return [...line.matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"\n]+)"/g)].flatMap(match => {
      const prefix = line.slice(previous, match.index); previous = match.index + match[0].length;
      if (!/唱|喊|说出|说道/.test(prefix)) return [];
      const repeat = prefix.match(/([二两三四五六七八九十\d]+)次/);
      const count = repeat ? ({二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10}[repeat[1]] || Number(repeat[1])) : 1;
      return Array.from({length:count}, () => normalize(match[1] || match[2] || match[3] || match[4]));
    });
  }).join('');
}

export function validateTextOutput(doc, stage) {
  const binding = workflowBinding(doc), node = binding.stages[stage], text = node?.metadata?.content?.trim();
  if (!text) throw flowFault('text-incomplete', '当前步骤没有交付完整文本');
  if (stage === 'script' && !/^\s*场[：:]\s*\S/m.test(text)
    && /(?:你希望我如何处理|请粘贴|请提供|告诉我你的目标|希望我怎么处理|需要你提供)/.test(text)) {
    throw Object.assign(flowFault('text-no-artifact', '剧本整理返回了询问或索要原文，没有生成剧本；请检查执行要求和上游输入，当前结果不能交给V8'), { retryable: false });
  }
  if (!['storyboard','action'].includes(stage)) return;
  if (stage === 'action') {
    if (scriptDialogue(binding.stages.script?.metadata?.content || '') !== scriptDialogue(text)) throw flowFault('text-incomplete', '动作稿改动了上游对白或歌词，需按原字、顺序和重复次数修正');
    return;
  }
  if (/尚未完成全稿|不能视为完整分镜|不代表全剧编译完成|后续[^\n]{0,120}尚未(?:编译|输出)|余下内容[^\n]{0,80}尚未输出/.test(text)) {
    throw Object.assign(flowFault('text-incomplete', 'V8只返回了部分分镜，尚未覆盖完整剧本；已保留返回正文，当前结果不能进入资产匹配'), { retryable: false });
  }
  if ((text.match(/^```/gm) || []).length % 2) throw flowFault('text-incomplete', 'V8代码块被截断，需要完整返回后再继续');
  const video = videoSection(text);
  const numbers = [...video.matchAll(/【视频编号\s*(\d+)】/g)].map(match => Number(match[1]));
  if (!numbers.length || numbers.some((number,index) => number !== index + 1)) throw flowFault('text-incomplete', 'V8视频编号缺失、重复或不连续');
  const upstream = inputsOf(doc, node).find(input => ['script','action'].some(stage => binding.stages[stage]?.id === input.id));
  const script = binding.stages.script?.metadata?.content || upstream?.metadata?.content || '';
  const dialogue = scriptDialogue(script);
  const soundLines = [];
  let inSound = false;
  for (const line of video.split('\n')) {
    if (/^\s*(?:【声音与台词】|声音与台词[：:])/.test(line)) inSound = true;
    else if (/^\s*(?:【|```|(?:构图|画面进程|表演与互动)[：:])/.test(line)) inSound = false;
    if (inSound) soundLines.push(line);
  }
  const actual = quotes(soundLines.length ? soundLines.join('\n') : video).join('');
  if (dialogue !== actual) throw flowFault('text-incomplete', 'V8对白或歌词与上游不一致（增词、漏词、换词、顺序或重复次数），需要按原文修正后再继续');
}
