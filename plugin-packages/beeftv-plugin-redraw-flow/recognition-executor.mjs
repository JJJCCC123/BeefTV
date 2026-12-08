export const recognitionExecutorBinding = Object.freeze({ pluginId: 'local-redraw-flow', id: 'recognition' });

// Replace only the retired program binding; a user-selected executor stays intact.
export function bindRecognitionExecutor(node, stage = 'recognition') {
  const binding = node.metadata.generationExecutor;
  if (!binding || binding.pluginId === 'beeftv-plugin-shot-analysis' && binding.id === 'analyze') {
    node.metadata.generationExecutor = { ...recognitionExecutorBinding, id: stage };
  }
}

// The node button starts the same single step as the toolbar. The existing flow
// owns progress, stopping and collection; accepting a run is not completion.
export function createRecognitionExecutor({ sync, status, submit, refresh }, stage = 'recognition') {
  return async ({ canvasId, signal }) => {
    signal.throwIfAborted();
    await sync(canvasId);
    signal.throwIfAborted();
    const current = await status(canvasId, signal);
    if (current.running) throw new Error('当前画布流程正在执行，请等待完成或先停止，勿重复提交');
    signal.throwIfAborted();
    await submit(canvasId, { action: 'run', stage }, signal);
    await refresh(canvasId);
  };
}
