import {assetBranches, executionOrder, fixedDependencies, inputsOf, workflowBinding} from './model.mjs';

const assetLanes = new Map(assetBranches.flatMap(branch => branch.stages.map(stage => [stage, branch.kind])));
const storyboardStages = new Set(['script', 'keyframePrompts', 'action', 'decision', 'storyboard', 'feed', 'qc']);
export const stageLane = stage => assetLanes.get(stage) || (['assets', 'assetImages'].includes(stage) ? 'assets' : storyboardStages.has(stage) ? 'storyboard' : 'common');

export function stageDependencies(doc, order) {
  const binding = workflowBinding(doc);
  const owners = new Map(Object.entries(binding.stages).map(([stage, node]) => [node.id, stage]));
  for (const node of doc.nodes) {
    const output = node.metadata?.redrawOutput;
    if (output?.controllerNodeId === binding.controller.id && order.includes(output.stage)) owners.set(node.id, output.stage);
  }
  const dependencies = new Map(order.map(stage => [stage, new Set(inputsOf(doc, binding.stages[stage])
    .map(node => owners.get(node.id)).filter(owner => owner && owner !== stage && order.includes(owner)))]));
  // Both visible branches join here, even while their generated children are
  // still being populated. A template's presence is never an asset-ready signal.
  if (dependencies.has('matching')) for (const stage of ['storyboard', ...assetBranches.map(branch => branch.stages[2])]) {
    if (order.includes(stage)) dependencies.get('matching').add(stage);
  }
  for (const [stage, fixed] of Object.entries(fixedDependencies)) if (dependencies.has(stage)) {
    for (const dependency of fixed) if (order.includes(dependency)) dependencies.get(stage).add(dependency);
  }
  return dependencies;
}

// At most one step per asset category or storyboard branch. Short canvas writes/submissions are
// serialized by the runtime; upstream model execution can overlap freely. A step `hold` keeps back (a review that
// is not approved yet) does not start; the others run on, and once nothing is left running the run waits for review.
export async function scheduleWorkflow(read, request, execute, stopped, hold = () => null) {
  const completed = new Set(), running = new Map(), held = new Set();
  let failure;
  while (true) {
    const doc = await read(), order = executionOrder(doc, {only: request.stage, lane: request.kind});
    const dependencies = stageDependencies(doc, order);
    if (!failure && !stopped()) for (const stage of order) {
      if (completed.has(stage) || running.has(stage)) continue;
      const lane = stageLane(stage), occupied = [...running.keys()].map(stageLane);
      if (occupied.includes('common') || occupied.includes(lane) || lane === 'common' && running.size) continue;
      if (!request.stage && [...dependencies.get(stage)].some(dependency => !completed.has(dependency))) continue;
      if (hold(stage, order)) { held.add(stage); continue; }
      running.set(stage, Promise.resolve().then(() => execute(stage)).then(
        () => ({stage}), error => { failure ||= error; return {stage, error}; },
      ));
    }
    if (!running.size) {
      if (failure) throw failure;
      if (stopped() || order.every(stage => completed.has(stage))) return;
      // Read once everything has finished, so the review covers the whole finished phase.
      const waiting = [...held].map(stage => hold(stage, order)).find(Boolean);
      if (waiting) throw Object.assign(new Error(waiting.message), { flowCode: 'workflow-confirmation', waiting });
      throw new Error('流程连线无法继续，请核对当前步骤的上游依赖');
    }
    const result = await Promise.race(running.values());
    running.delete(result.stage);
    if (result.error) failure ||= result.error;
    else completed.add(result.stage);
  }
}
