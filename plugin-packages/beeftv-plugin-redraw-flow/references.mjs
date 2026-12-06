import { workflowBinding, inputsOf } from './model.mjs';
import { flowFault } from './faults.mjs';

export const referenceKinds = { characters: { type: 'image', label: '人物参考' }, voices: { type: 'audio', label: '音色参考' } };
export const roleNames = role => String(role || '').split(/[,，、]/).map(s => s.trim()).filter(Boolean);

export function referenceNodes(doc, kind, binding = workflowBinding(doc)) {
  const target = binding?.stages[kind === 'characters' ? (binding.controller.metadata.redrawWorkflow.profile === 'laoli' ? 'assets' : 'characterPlan') : 'video'];
  return inputsOf(doc, target).filter(node => node.type === referenceKinds[kind]?.type).map(node => {
    const ref = (binding.settings[kind] || []).find(ref => ref.nodeId === node.id);
    return { nodeId: node.id, role: ref?.role || node.title?.replace(/\.(?:png|jpe?g|webp|gif|bmp|wav|mp3|m4a|ogg|flac|aac)$/i, '') || '', node };
  });
}

export function attachReferences(doc, kind, ids) {
  const spec = referenceKinds[kind], binding = workflowBinding(doc);
  if (!binding || !spec) throw flowFault('reference-kind', '请先加载模式，再添加人物或音色参考。');
  if (!Array.isArray(ids) || !ids.length || ids.some(id => doc.nodes.find(n => n.id === id)?.type !== spec.type)) {
    throw flowFault('reference-missing', '请选择本画布中的' + spec.label + '素材。');
  }
  const target = binding.stages[kind === 'characters' ? (binding.controller.metadata.redrawWorkflow.profile === 'laoli' ? 'assets' : 'characterPlan') : 'video'];
  if (!target) throw flowFault('reference-target', '请先加载对应的流程节点。');
  const next = structuredClone(doc);
  for (const id of new Set(ids)) {
    const node = next.nodes.find(n => n.id === id);
    node.metadata = { ...node.metadata, redrawPersistent: true, pluginData: { ...node.metadata?.pluginData,
      redrawReference: { controllerNodeId: binding.controller.id, kind } } };
    if (!next.connections.some(edge => edge.fromNodeId === id && edge.toNodeId === target.id)) {
      next.connections.push({ id: 'redraw-reference-' + id + '-' + target.id, fromNodeId: id, toNodeId: target.id });
    }
  }
  return next;
}

export function validateReferences(doc, kind, refs) {
  if (!referenceKinds[kind] || !Array.isArray(refs)) throw flowFault('reference-config', '参考配置需要人物或音色列表。');
  if (new Set(refs.map(r => r.nodeId)).size !== refs.length) throw flowFault('reference-duplicate', '同一个参考节点不能重复绑定。');
  for (const ref of refs) {
    const node = doc.nodes.find(n => n.id === ref.nodeId);
    if (node?.type !== referenceKinds[kind].type || typeof ref.role !== 'string') throw flowFault('reference-missing', '参考节点已删除或类型不符，请重新添加或移除绑定。');
  }
  // Empty nodes/roles are valid drafts. Execution validates only the references it uses.
  return refs.map(({ nodeId, role }) => ({ nodeId, role: role.trim() }));
}

export function referencesForRole(doc, kind, name, binding = workflowBinding(doc), aliases = []) {
  const names = new Set([name, ...(Array.isArray(aliases) ? aliases : roleNames(aliases))]);
  const refs = referenceNodes(doc, kind, binding).filter(ref => roleNames(ref.role).some(role => names.has(role)));
  for (const ref of refs) assertReferenceReady(ref, kind);
  return refs;
}

function assertReferenceReady(ref, kind) {
  if (ref.node?.type !== referenceKinds[kind].type || !ref.node.metadata?.storageKey?.startsWith('resource:')) {
    throw flowFault('reference-upload', `${referenceKinds[kind].label}尚未上传完成，请在参考节点上传后重试本步。`);
  }
}

export function validateReferenceConfiguration(doc, kind) {
  for (const ref of referenceNodes(doc, kind)) {
    if (!roleNames(ref.role).length) throw flowFault('reference-role', `请先填写${referenceKinds[kind].label}对应的角色名，多个别名用逗号分隔。`);
    assertReferenceReady(ref, kind);
  }
}

export async function syncVoiceReferences(runtime, id) {
  const doc = await runtime.read(), binding = workflowBinding(doc), node = doc.nodes.find(n => n.id === id);
  if (!node || node.metadata?.taskId || node.metadata?.appH3Receipt || node.metadata?.storageKey) return;
  const text = node.metadata?.composerContent || '';
  const selected = node.metadata?.laoliVoiceRoles;
  const refs = referenceNodes(doc, 'voices', binding).filter(ref => roleNames(ref.role).some(name => Array.isArray(selected) ? selected.includes(name) : text.includes(name)));
  for (const ref of refs) assertReferenceReady(ref, 'voices');
  // Replace this workflow's previous voice links; retain manually attached references.
  const managed = doc.connections.filter(e => e.toNodeId === id && e.id?.startsWith('redraw-voice-'));
  const old = new Set(managed.map(e => e.fromNodeId));
  const next = { ...doc, nodes: doc.nodes.map(n => n.id !== id ? n : { ...n, metadata: { ...n.metadata,
    referenceNodeIds: [...new Set([...(n.metadata.referenceNodeIds || []).filter(ref => !old.has(ref)), ...refs.map(r => r.nodeId)])] } }),
    connections: [...doc.connections.filter(e => !managed.includes(e)), ...refs.map(ref => ({ id: 'redraw-voice-' + id + '-' + ref.nodeId, fromNodeId: ref.nodeId, toNodeId: id }))] };
  const previous = node.metadata.referenceNodeIds || [], expected = next.nodes.find(n => n.id === id).metadata.referenceNodeIds;
  if (previous.length !== expected.length || previous.some((ref, i) => ref !== expected[i]) || managed.length !== refs.length
    || managed.some(edge => !refs.some(ref => ref.nodeId === edge.fromNodeId))) await runtime.commit(doc, next);
}
