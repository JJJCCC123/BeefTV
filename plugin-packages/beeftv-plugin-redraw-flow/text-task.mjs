// Execution intent is separate from the user's authored template and V8 rules.
export const scriptInstruction = '本次执行「剧本整理」：按节点原文的剧本模板格式，将上游节点提供的完整故事整理为本片剧本。节点原文中的人物、情节和台词仅为格式样例，不属于本片素材。上游故事就是本次待处理原文，直接交付完整剧本正文。';
export const storyboardInstruction = '本次执行「V8分镜」：上游节点已经提供本次完整剧本，按节点原文的完整V8及配套启动要求执行，覆盖剧本全部片段直到结尾，交付全部要求的部分。视频编号是同一份交付内的分组，不是本次请求只处理开头一批；需要多个编号时在正文中连续展开，不停在开头等待用户说继续。';

export function applyScriptInstruction(node, originalTemplate) {
  applyInstruction(node, originalTemplate, scriptInstruction);
}

export function applyStoryboardInstruction(node, originalTemplate) {
  applyInstruction(node, originalTemplate, storyboardInstruction);
}

function applyInstruction(node, originalTemplate, instruction) {
  const meta = node?.metadata;
  if (!meta || (meta.composerContent ?? meta.prompt) !== originalTemplate || meta.generationInstruction !== undefined) return;
  meta.generationInstruction = instruction;
}
