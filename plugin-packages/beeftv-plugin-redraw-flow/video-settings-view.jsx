/** @jsxRuntime classic */
import { videoMode, videoModes } from './video-mode.mjs';

export function createVideoSettingsView(React) {
const { useState, useEffect, useRef } = React;
return function VideoSettings({ node, initialMode, Modal, busy, videoOptions, h3Options, save, releaseMemory, close, focus }) {
  const [models, setModels] = useState(), [mode, setMode] = useState(initialMode || videoMode(node.metadata.model));
  const [defaults, setDefaults] = useState({});
  const [native, setNative] = useState({}), [definitions, setDefinitions] = useState(), [client, setClient] = useState({});
  const [error, setError] = useState(''), [nativeError, setNativeError] = useState(''), [clientError, setClientError] = useState('');
  const [nativeLoading, setNativeLoading] = useState(true), [clientLoading, setClientLoading] = useState(true), [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [releasing, setReleasing] = useState(false), [notice, setNotice] = useState('');
  const [secondPass, setSecondPass] = useState(node.metadata.providerOptions?.['local-h3-ref2va']?.secondPass === true);
  const [polish, setPolish] = useState(node.metadata.providerOptions?.['hi-run-h3']?.optimizePrompt === true);
  const releasePending = useRef(false);
  const routeChosen = useRef(Boolean(initialMode));
  const currentModel = useRef(node.metadata.model);
  currentModel.current = node.metadata.model;
  const mounted = useRef(true), sequence = useRef(0);
  const nodeKey = JSON.stringify([node.id, node.metadata.model]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current++; }; }, []);
  useEffect(() => {
    routeChosen.current = Boolean(initialMode);
    setMode(initialMode || models?.find(model => model.key === node.metadata.model)?.mode || videoMode(node.metadata.model)); setNative({}); setClient({});
    setSecondPass(node.metadata.providerOptions?.['local-h3-ref2va']?.secondPass === true);
    setPolish(node.metadata.providerOptions?.['hi-run-h3']?.optimizePrompt === true);
  }, [nodeKey]);
  useEffect(() => {
    const version = ++sequence.current;
    setNativeLoading(true); setNativeError('');
    videoOptions().then(options => {
      if (!mounted.current || version !== sequence.current) return;
      setModels(options.models);
      setDefaults(options.defaultModels || {});
      if (!routeChosen.current) setMode(options.models.find(model => model.key === currentModel.current)?.mode || videoMode(currentModel.current));
    }).catch(cause => { if (mounted.current && version === sequence.current) { setModels(undefined); setNativeError(cause.message); } })
      .finally(() => { if (mounted.current && version === sequence.current) setNativeLoading(false); });
  }, [node.id, reload]);
  useEffect(() => {
    if (mode !== 'client') return;
    let active = true;
    setClientLoading(true); setClientError('');
    h3Options().then(options => {
      if (!active) return;
      if (!options.workflows?.length) throw new Error('CLI 当前没有可用工作流');
      const current = options.workflows.find(w => 'app-h3::' + w.name === node.metadata.model);
      const preferred = options.workflows.find(w => w.name === options.defaultWorkflow);
      if (!current && options.defaultWorkflow && !preferred) throw new Error('预设的全能无增强工作流暂不可用，请检查客户端；尚未切换工作流');
      setDefinitions(options.workflows);
      setClient(previous => options.workflows.some(w => w.name === previous.workflow) ? previous : { workflow: (current || preferred || options.workflows[0]).name });
    }).catch(cause => { if (active) { setDefinitions(undefined); setClientError(cause.message); } })
      .finally(() => { if (active) setClientLoading(false); });
    return () => { active = false; };
  }, [mode, node.id, node.metadata.model, reload]);
  const choices = models?.filter(m => m.mode === mode) || [];
  const model = native[mode] || choices.find(m => m.key === node.metadata.model)?.key || defaults[mode];
  const selected = choices.find(m => m.key === model);
  const loading = mode === 'client' ? clientLoading : nativeLoading;
  const visibleError = error || (mode === 'client' ? clientError : nativeError);
  const ready = mode === 'client' ? Boolean(definitions?.some(d => d.name === client.workflow)) : Boolean(selected);
  return <Modal scrollBody width={440} open title="分镜视频 · 通道设置" destroyOnHidden
    onCancel={() => { if (!saving && !busy && !releasing) close(); }} confirmLoading={saving || busy}
    okButtonProps={{ disabled: loading || !ready || busy || saving || releasing }} onOk={async () => {
      if (saving || busy || releasing || !ready || loading) return;
      setSaving(true); setError('');
      try { if (await save(mode === 'client' ? client : { model, ...(selected?.protocol === 'local-h3-ref2va' ? { secondPass } : {}),
        ...(selected?.protocol === 'hi-run-h3' ? { polish } : {}) }) && mounted.current) close(); }
      catch (cause) { if (mounted.current) setError(cause.message); }
      finally { if (mounted.current) setSaving(false); }
    }}>
    <div className="redraw-flow-video-settings" data-canvas-keyboard-scope>
      <fieldset className="redraw-flow-channel-options" role="radiogroup" aria-label="生成通道" disabled={saving || busy || releasing}>
        <legend>生成通道</legend>
        {Object.entries(videoModes).map(([key, label]) => <label key={key} className="redraw-flow-route redraw-flow-channel-choice" data-route={key}>
          <input type="radio" name="video-route" value={key} checked={mode === key} onChange={() => {
            routeChosen.current = true; setMode(key); setError(''); setNotice('');
          }}/><span>{label}</span>
        </label>)}
      </fieldset>
      {loading ? <p role="status">{mode === 'client' ? '正在读取 CLI 工作流…' : '正在读取视频通道…'}</p> : mode === 'client'
        ? !definitions ? null : <label>工作流<select aria-label="CLI 工作流" value={client.workflow || ''} disabled={saving || busy}
          onChange={e => setClient({ workflow: e.target.value })}>{definitions.map(d => <option key={d.name}>{d.name}</option>)}</select></label>
        : <label>通道与模型<select aria-label="通道与模型" value={selected?.key || ''} disabled={!choices.length || saving || busy || releasing}
          onChange={e => { setNative(previous => ({ ...previous, [mode]: e.target.value })); setNotice(''); setError(''); }}>
          {!selected && <option value="">{choices.length ? '请选择模型' : '尚未配置此类视频服务'}</option>}
          {choices.map(model => <option key={model.key} value={model.key}>{model.channel} · {model.label}</option>)}
        </select></label>}
      {!loading && mode === 'local' && selected?.protocol === 'local-h3-ref2va' && <div className="redraw-flow-video-switch">
        <div><span>720p 二采精修</span><p>开启会增加生成时间，仅影响新提交的任务。</p></div>
        <button type="button" role="switch" aria-label="720p 二采精修" aria-checked={secondPass} aria-pressed={secondPass}
          disabled={saving || busy || releasing} onClick={() => setSecondPass(value => !value)}>{secondPass ? '开启' : '关闭'}</button>
      </div>}
      {!loading && mode === 'api' && selected?.protocol === 'hi-run-h3' && <div className="redraw-flow-video-switch">
        <div><span>官方提示词润色</span><p>H3 云端先把提示词整理成它的格式再生成，仅影响新提交的任务。</p></div>
        <button type="button" role="switch" aria-label="官方提示词润色" aria-checked={polish} aria-pressed={polish}
          disabled={saving || busy} onClick={() => setPolish(value => !value)}>{polish ? '开启' : '关闭'}</button>
      </div>}
      <p>新分镜使用所选通道，已有任务从原通道取回。</p>
      {visibleError && <p role="alert" className="redraw-flow-error">{visibleError}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="redraw-flow-video-actions">{mode === 'local' && <button type="button" disabled={saving || busy || loading || releasing || !selected}
        onClick={async () => {
          if (releasePending.current) return;
          releasePending.current = true; setReleasing(true); setError(''); setNotice('');
          try {
            const result = await releaseMemory(selected.key);
            if (!result) throw new Error('未能释放显存，请稍后重试');
            if (mounted.current) setNotice('已请求释放显存');
          } catch (cause) { if (mounted.current) setError(cause.message); }
          finally { releasePending.current = false; if (mounted.current) setReleasing(false); }
        }}>{releasing ? '正在释放…' : '释放显存'}</button>}
        <button type="button" disabled={saving || busy || loading || releasing} onClick={() => { setNotice(''); setReload(n => n + 1); }}>重新读取</button>
        <button type="button" disabled={saving || busy || releasing} onClick={() => { close(); focus(node.id); }}>定位视频模板</button></div>
    </div>
  </Modal>;
};
}
