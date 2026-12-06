// Keep authored content when a route stops using a step, using the canvas's
// existing collapsed frame instead of leaving inactive nodes on the main line.
export function arrangeInactiveSteps(doc, controller, profile, previousIds) {
  const folderId = controller.id + '-inactive-steps';
  const active = new Set(profile.stages.filter(item => !(profile.mode === 'hotspot' && item.key === 'recon'
    && controller.metadata.pluginData.redrawMode.topicRoute === 'original')).map(item => item.key));
  const managed = new Set([...previousIds, ...controller.metadata.redrawWorkflow.steps.map(item => item.nodeId),
    ...doc.nodes.filter(node => node.parentId === folderId).map(node => node.id)]);
  const inactive = [];
  for (const node of doc.nodes) {
    if (!managed.has(node.id) || !node.metadata?.laoliStage) continue;
    if (!active.has(node.metadata.laoliStage)) inactive.push(node);
    else if (node.metadata.laoliInactiveStep) {
      const original = node.metadata.laoliInactiveStep;
      node.position = original.position;
      if (original.parentId) node.parentId = original.parentId; else delete node.parentId;
      delete node.metadata.laoliInactiveStep;
    }
  }
  let folder = doc.nodes.find(node => node.id === folderId);
  if (folder && (folder.type !== 'frame' || folder.metadata?.laoliInactiveFolder !== controller.id)) throw new Error('未启用步骤分组的编号已被其他节点占用，请保留原节点并核对');
  if (!inactive.length) {
    if (folder && !doc.nodes.some(node => node.parentId === folderId)
      && !doc.connections.some(edge => edge.fromNodeId === folderId || edge.toNodeId === folderId)) doc.nodes = doc.nodes.filter(node => node.id !== folderId);
    return;
  }
  if (!folder) {
    folder = { id: folderId, type: 'frame', title: '未启用步骤', position: { x: 0, y: 920 }, width: 360, height: 180,
      metadata: { redrawPersistent: true, laoliInactiveFolder: controller.id, frame: { collapsed: true, expandedWidth: 1260, expandedHeight: 700 } } };
    doc.nodes.push(folder);
  }
  inactive.forEach((node, index) => {
    if (!node.metadata.laoliInactiveStep) {
      node.metadata.laoliInactiveStep = { position: { ...node.position }, parentId: node.parentId };
      node.position = { x: folder.position.x + 30 + (index % 3) * 400, y: folder.position.y + 60 + Math.floor(index / 3) * 300 };
    }
    node.parentId = folderId;
  });
}
