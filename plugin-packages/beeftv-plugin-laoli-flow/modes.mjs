export const modes = [
  { key: 'original', label: '原创' },
  { key: 'adaptation', label: '改编' },
  { key: 'benchmark', label: '对标爆款' },
  { key: 'hotspot', label: '热点速成' },
];

export const laoliMode = key => modes.find(mode => mode.key === key);

export function laoliModeForCanvas(canvasId) {
  return laoliMode(/^jcw-([a-z]+)-[a-f0-9]{32}$/.exec(canvasId)?.[1]);
}

// The mode is stable within its project, including across windows and reloads.
export async function laoliCanvasId(projectId, key) {
  if (!projectId || !laoliMode(key)) throw new Error('请先选择项目和老李模式');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(projectId));
  return 'jcw-' + key + '-' + Array.from(new Uint8Array(hash, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
}
