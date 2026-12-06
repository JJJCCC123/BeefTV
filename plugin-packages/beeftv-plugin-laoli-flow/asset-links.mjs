import { workflowBinding } from '../beeftv-plugin-redraw-flow/model.mjs';
import { compactAssetTemplate } from './asset-template.mjs';

// The text plan records provenance without turning the empty image template
// into a media reference. Only real dependency/face images feed generation.
export function syncLaoliAssetLinks(canvas) {
  const compacted = compactAssetTemplate(canvas);
  const { controller, stages } = workflowBinding(canvas);
  const executionId = controller.metadata.redrawWorkflow.executionId;
  const outputs = canvas.nodes.filter(node => node.type === 'image' && node.metadata?.laoliAsset
    && node.metadata.redrawOutput?.controllerNodeId === controller.id
    && node.metadata.redrawOutput.executionId === executionId && node.metadata.redrawOutput.stage === 'assetImages');
  const sources = new Map(outputs.map(node => [node.id, new Set([stages.assets.id, ...(node.metadata.referenceNodeIds || [])])]));
  if (stages.matching) sources.set(stages.matching.id, new Set(outputs.map(n => n.id)));
  let changed = compacted;
  const seen = new Set();
  canvas.connections = canvas.connections.filter(edge => {
    const expected = sources.get(edge.toNodeId);
    if (!expected) return true;
    const owned = edge.id?.startsWith('laoli-asset-ref-') || edge.id?.startsWith('laoli-asset-output-') || edge.id?.startsWith('laoli-asset-handoff-');
    if (owned && !expected.has(edge.fromNodeId)) { changed = true; return false; }
    if (!expected.has(edge.fromNodeId)) return true;
    const key = edge.fromNodeId + '\0' + edge.toNodeId;
    if (seen.has(key) && owned) { changed = true; return false; }
    seen.add(key); return true;
  });
  for (const [target, expected] of sources) for (const source of expected) {
    const key = source + '\0' + target;
    if (seen.has(key)) continue;
    canvas.connections.push({ id: target === stages.matching?.id ? `laoli-asset-handoff-${source}-${target}`
      : source === stages.assets.id ? 'laoli-asset-output-' + target : `laoli-asset-ref-${source}-${target}`,
      fromNodeId: source, toNodeId: target });
    seen.add(key); changed = true;
  }
  return { changed, linked: outputs.length };
}
