// The friend's V7 flow: every step is reviewed before money goes into the next one — script, prompts, asset images,
// keyframes, director prompts, then video. A full run stops after each finished phase; starting it again approves.
import { hash } from './shared.mjs';

const phases = [
  { stages: ['recognition', 'rewrite', 'script'],
    review: '分段剧本写好了：请审每段的场景、台词和合规说法，可以直接在节点里改。审完点「一键开始」，接着写人物、场景、道具和关键帧提示词。' },
  { stages: ['characters', 'characterPlan', 'scenes', 'scenePlan', 'props', 'propPlan', 'keyframePrompts'],
    review: '人物、场景、道具和关键帧提示词写好了：请审提示词。审完点「一键开始」，接着出人物、场景、道具图。' },
  { stages: ['characterImages', 'sceneImages', 'propImages'],
    review: '人物、场景、道具图出好了：请看长相和场景。审完点「一键开始」，接着出关键帧。' },
  { stages: ['keyframes'], review: '关键帧出好了：请逐张看合规、道具和人物。审完点「一键开始」，接着写导演提示词。' },
  { stages: ['director'], review: '导演提示词写好了：请审每段的站位、声线和镜头。审完点「一键开始」，接着出分镜视频。' },
  { stages: ['video', 'delivery'] },
];
const phaseOf = stage => phases.findIndex(phase => phase.stages.includes(stage));

// The first earlier phase whose review is still open. An approval covers the results the user saw: a reviewed
// step that runs again with new inputs needs a new review.
export function reviewHold(run, order, stage) {
  for (let i = 0; i < phaseOf(stage); i++) {
    const reviewed = phases[i].stages.filter(item => order.includes(item));
    if (!phases[i].review || !reviewed.length) continue;
    const fingerprint = hash(reviewed.map(item => run.steps[item]?.basis || null));
    if (run.reviews?.[i] !== fingerprint) return { review: i, fingerprint, message: phases[i].review };
  }
  return null;
}

// Starting a full run while a review is open is the approval of that review. A reviewed step rerun since then has
// a new fingerprint, so the approval does not cover it and the run stops there again.
export function approveReview(run, previous) {
  if (!Number.isInteger(previous?.waiting?.review)) return run;
  return { ...run, reviews: { ...run.reviews, [previous.waiting.review]: previous.waiting.fingerprint } };
}
