export const automaticFields = ['style', 'ratio', 'transition', 'characterBoard', 'sceneLayout'];
export const automaticLabel = '自动跟随原片';

export function automaticKeys(settings) {
  return Array.isArray(settings.autoFields) ? settings.autoFields.filter(key => automaticFields.includes(key)) : automaticFields.filter(key => !settings[key]);
}

// Resolved values belong to the current source. Preferences remain stable while
// the report writes those values back, so filling them never restarts recognition.
export function benchmarkInputSettings(settings, stage) {
  if (stage === 'recognition' || stage === 'sourceVideo') return {};
  const result = { ...settings, autoFields: automaticKeys(settings) };
  if (['setup', 'source', 'recon'].includes(stage)) for (const key of result.autoFields) delete result[key];
  if (stage === 'recon') delete result.interaction;
  return result;
}

export function configureBenchmark(settings, value) {
  const autoFields = value.autoFields ?? automaticFields.filter(key => value[key] === undefined && automaticKeys(settings).includes(key));
  if (!Array.isArray(autoFields) || autoFields.some(key => !automaticFields.includes(key))) throw new Error('自动适配项目无效');
  const result = { ...settings, ...value, autoFields: [...new Set(autoFields)] };
  for (const key of automaticFields) {
    if (result.autoFields.includes(key)) continue;
    if (typeof result[key] !== 'string' || !result[key].trim()) throw new Error('请填写固定配置，或选择自动跟随原片');
  }
  if (!['full', 'stepwise'].includes(result.interaction)) throw new Error('请选择确认方式');
  if (!result.autoFields.includes('ratio') && (!/^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(result.ratio) || result.ratio.split(':').some(part => !(Number(part) > 0)))) throw new Error('画幅必须为正数宽高比例');
  if (!result.autoFields.includes('characterBoard') && !['四格', '八格'].includes(result.characterBoard)) throw new Error('人物图板式无效');
  if (!result.autoFields.includes('sceneLayout') && !['C+', 'C++'].includes(result.sceneLayout)) throw new Error('场景站位方案无效');
  if (JSON.stringify(benchmarkInputSettings(settings, 'recon')) !== JSON.stringify(benchmarkInputSettings(result, 'recon'))) {
    for (const key of result.autoFields) delete result[key];
  }
  return result;
}

export function clearAutomaticValues(controller) {
  const settings = controller.metadata.pluginData.redrawMode;
  for (const key of automaticKeys(settings)) delete settings[key];
  controller.metadata.content = JSON.stringify({ mode: 'benchmark', ...settings }, null, 2);
}

export function readAdaptation(text) {
  let value;
  try { value = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
  catch { throw new Error('对标情报需返回完整原片适配 JSON'); }
  const config = value?.adaptation;
  if (typeof value?.report !== 'string' || !value.report.trim() || !config || ['style', 'transition'].some(key => typeof config[key] !== 'string' || !config[key].trim())
    || !['四格', '八格'].includes(config.characterBoard) || !['C+', 'C++'].includes(config.sceneLayout)
    || !Array.isArray(value.evidence) || !value.evidence.length
    || value.evidence.some(item => !Number.isInteger(item?.shotIndex) || item.shotIndex < 1 || typeof item.observation !== 'string' || !item.observation.trim())) {
    throw new Error('原片适配结果缺少完整情报、制作方案或逐镜依据');
  }
  return value;
}

export function sourceRatio({ width, height }) {
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error('无法读取原片真实画幅');
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  const w = Math.round(width * 1000), h = Math.round(height * 1000), divisor = gcd(w, h);
  return `${w / divisor}:${h / divisor}`;
}
