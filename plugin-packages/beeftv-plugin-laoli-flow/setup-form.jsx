/** @jsxRuntime classic */
import { automaticFields, automaticKeys, automaticLabel } from './benchmark-config.mjs';

const choices = [
  ['ratio', '画幅', [['16:9', '16:9'], ['9:16', '9:16'], ['21:9', '21:9']]],
  ['transition', '段缝衔接', ['末帧定格', '换机位硬切', '空镜过渡', '技巧型转场'].map(value => [value, value])],
  ['characterBoard', '人物图板式', [['四格', '16:9 四格'], ['八格', '3:2 八格']]],
  ['sceneLayout', '场景站位方案', [['C+', 'C+ 实景和白模分开'], ['C++', 'C++ 等轴测合图']]],
  ['interaction', '确认方式', [['full', '整批执行，保留必要确认'], ['stepwise', '剧本逐步确认']]],
];

export function createSetupForm(React) {
  return function SetupForm({ mode, form, settings, setForm }) {
    const benchmark = mode === 'benchmark', auto = benchmark ? automaticKeys(form) : [];
    const change = (key, value) => setForm(old => ({ ...old,
      ...(benchmark && automaticFields.includes(key) ? { autoFields: value === 'auto' ? [...new Set([...automaticKeys(old), key])] : automaticKeys(old).filter(item => item !== key) } : {}),
      ...(value !== 'auto' ? { [key]: value } : {}),
    }));
    const resolved = key => auto.includes(key) && <span className="laoli-setup-resolved" role="status">{settings[key] || '识别原片后自动填写'}</span>;
    return <>
      <label>画风
        {benchmark && <select aria-label="画风设置" value={auto.includes('style') ? 'auto' : 'manual'} onChange={event => {
          if (event.target.value === 'auto') change('style', 'auto');
          else change('style', form.style || '');
        }}><option value="auto">{automaticLabel}</option><option value="manual">手动固定</option></select>}
        {!auto.includes('style') && <input aria-label="画风" value={form.style || ''} onChange={event => change('style', event.target.value)} placeholder="填写画风"/>}
        {resolved('style')}
      </label>
      {[...choices, ...(mode === 'adaptation' ? [['sourceType', '原文类型', [['novel', '小说、梗概或大纲'], ['script', '成型剧本，只补表演与调度']]]] : [])].map(([key, label, options]) => {
        const available = benchmark && key === 'ratio' ? [...options, ['1:1', '1:1'], ['4:3', '4:3']] : options;
        const extra = form[key] && !available.some(([value]) => value === form[key]) ? [[form[key], form[key]]] : [];
        return <label key={key}>{label}<select aria-label={label} value={auto.includes(key) ? 'auto' : form[key] || ''} onChange={event => change(key, event.target.value)}>
          <option value="">请选择</option>
          {benchmark && automaticFields.includes(key) && <option value="auto">{automaticLabel}</option>}
          {[...available, ...extra].map(([value, title]) => <option value={value} key={value}>{title}</option>)}
        </select>{resolved(key)}</label>;
      })}
    </>;
  };
}
