import { readFile } from 'node:fs/promises';
import { stagePrompt } from './prompts.mjs';

const engineFor = {
  topics: 'sd-recon-engine', recon: 'sd-recon-engine', registration: 'sd-script-engine', ip: 'sd-script-engine',
  bible: 'sd-script-engine', episodes: 'sd-script-engine', script: 'sd-script-engine', roundtable: 'sd-script-engine',
  assets: 'sd-asset-engine', decision: 'sd-decision-engine', storyboard: 'sd-storyboard-engine', feed: 'sd-feed-engine', qc: 'sd-qc-engine',
};

const methodReferenceMarker = '【本节点原方法细则】';
const scriptReference = name => `sd-script-engine/references/${name}.md`;
const sharedReference = name => `short-drama-director/references/${name}.md`;
const stageReferences = {
  recon: ['sd-recon-engine/references/intel-card.md', 'sd-recon-engine/references/recon-evidence.md'],
  registration: [scriptReference('source-registration')],
  ip: [scriptReference('story-bible-and-ip')],
  bible: [scriptReference('story-bible-and-ip')],
  episodes: [scriptReference('episode-planning')],
  script: [scriptReference('six-stage-pipeline'), scriptReference('dialogue-naturalization')],
  roundtable: [scriptReference('roundtable-review')],
  assets: ['scene-grid-template', 'character-portrait-templates', 'character-diversity-engine', 'prop-template', 'three-list-extraction', 'continuity-and-crowd']
    .map(name => `sd-asset-engine/references/${name}.md`).concat(sharedReference('asset-spatial-ledger'), sharedReference('asset-delivery-modes')),
  decision: ['context-mapping', 'emotion-anchor-table', 'forbidden-zone-whitelist'].map(name => `sd-decision-engine/references/${name}.md`),
  storyboard: ['short-drama-camera-system', 'shot-economy-and-acting', 'scene-space-adaptation', 'storyboard-sheet-template', 'plot-deduction-grid']
    .map(name => `sd-storyboard-engine/references/${name}.md`).concat(['wenxi-wuxi-storyboard-logic', 'acting-direction', 'blocking-direction', 'segment-splicing', 'blooper-prevention-playbook'].map(sharedReference)),
  feed: ['feed-mode-and-gates', 'asset-mapping-and-rules', 'engineering-language-cleanup'].map(name => `sd-feed-engine/references/${name}.md`)
    .concat(['model-adapters', 'segment-splicing', 'prompt-feeding-checklist', 'blooper-prevention-playbook'].map(sharedReference)),
  qc: ['machine-check-manual', 'continuity-ledger', 'editing-transition-gate', 'sound-design-template', 'rule-taxonomy-and-verdict', 'stage-acceptance-table']
    .map(name => `sd-qc-engine/references/${name}.md`).concat(sharedReference('asset-delivery-modes')),
};

export async function methodPrompts(mode) {
  const entries = await Promise.all(Object.entries(engineFor).map(async ([stage, engine]) => {
    const method = await readFile(new URL(`./skills/manju-laoli-workflow/references/upstream/${engine}/SKILL.md`, import.meta.url), 'utf8');
    const details = await Promise.all((stageReferences[stage] || []).map(async path =>
      `【原文来源：${path}】\n${await readFile(new URL('./skills/manju-laoli-workflow/references/upstream/' + path, import.meta.url), 'utf8')}`));
    const reference = details.length ? `${methodReferenceMarker}\n${details.join('\n\n')}\n【本节点原方法细则结束】` : '';
    // The upstream method is reference material. App-specific node scope,
    // confirmation receipts and lossless JSON contracts remain explicit.
    return [stage, `【老李原方法参考】\n${method}\n\n${reference}\n\n【BeefTV节点适配，以下合同优先】\n${stagePrompt(stage, mode)}\n\n只完成当前节点。原方法中的其他阶段、弹窗、脚本运行和外部平台操作由软件调度，不得伪造执行；输出形态遵守本节点合同。`];
  }));
  return Object.fromEntries(entries);
}
