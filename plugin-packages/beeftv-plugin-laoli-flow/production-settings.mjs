import { workflowBinding, nodeConfiguration } from '../beeftv-plugin-redraw-flow/model.mjs';

export const productionContextStages = ['decision', 'storyboard', 'feed', 'qc'];

export function productionModelSettings(doc, stage) {
  return productionContextStages.includes(stage)
    ? nodeConfiguration(workflowBinding(doc).stages.video) : null;
}
