const detailPattern = /【本节点原方法细则】[\s\S]*?【本节点原方法细则结束】/g;

// Recover only an exact, incomplete prefix of our own generated default.
// A custom replacement or an authored suffix is never guessed or discarded.
export function upgradeTruncatedMethodPrompt(prompt, fullPrompt) {
  const contextIndex = prompt.indexOf('【软件当前制作事实】');
  const prefix = (contextIndex < 0 ? prompt : prompt.slice(0, contextIndex)).trimEnd();
  if (!prefix.startsWith('【老李原方法参考】') || !prefix.includes('【本节点原方法细则】')
    || prefix.includes('【本节点原方法细则结束】') || !fullPrompt?.startsWith(prefix)) return prompt;
  return fullPrompt + (contextIndex < 0 ? '' : '\n\n' + prompt.slice(contextIndex));
}

// Early templates stored the execution summary as the editable rule, which
// took precedence over the recognition capability's complete default prompt.
// Upgrade only that exact generated prefix; authored replacements stay intact.
export function upgradeRecognitionPrompt(prompt, fullRule, summary) {
  if (!fullRule || !summary || !prompt.startsWith(summary)) return prompt;
  return fullRule + prompt.slice(summary.length);
}

// Replace only identified software-owned blocks; a full custom replacement is
// left intact, including when prompt and composerContent differ.
export function upgradeMethodDetail(prompt, detail) {
  if (!detail || !(prompt.includes('【BeefTV节点适配，以下合同优先】') || prompt.includes('【本节点原方法细则】'))) return prompt;
  if (!prompt.includes('【本节点原方法细则】')) return prompt + '\n\n' + detail;
  let inserted = false;
  return prompt.replace(detailPattern, () => {
    if (inserted) return '';
    inserted = true; return detail;
  });
}

export function upgradeFeedContract(prompt, contract) {
  if (!(prompt.includes('【BeefTV节点适配，以下合同优先】') || prompt.includes('【投喂交接规则】'))) return prompt;
  const withoutOld = prompt.replace(/【投喂交接规则】[\s\S]*?【投喂交接规则结束】/g, '')
    .replace(/将导演分镜组装为实际视频投喂单元。[\s\S]*?不丢掉独立的台词、声音续行。/g, '').trimEnd();
  return withoutOld + '\n\n' + contract;
}

export function upgradeQcContract(prompt, contract) {
  if (!(prompt.includes('【BeefTV节点适配，以下合同优先】') || prompt.includes('【出稿质检交接规则】'))) return prompt;
  return prompt.replace(/【出稿质检交接规则】[\s\S]*?【出稿质检交接规则结束】/g, '').trimEnd() + '\n\n' + contract;
}
