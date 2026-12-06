/** @jsxRuntime classic */
import { workflowBinding } from '../beeftv-plugin-redraw-flow/model.mjs';
import { referenceNodes } from '../beeftv-plugin-redraw-flow/references.mjs';
import { createVideoSettingsView } from '../beeftv-plugin-redraw-flow/video-settings-view.jsx';
import { createDirectorySettingsView } from '../beeftv-plugin-redraw-flow/directory-view.jsx';
import { activeStages, laoliProfile, profileOf } from './profile.mjs';
import { browserApprovalStamp } from './basis.mjs';
import { createLaoliNavigation } from './navigation.jsx';
import { readTopics } from './contracts.mjs';
import { createSetupForm } from './setup-form.jsx';
import { automaticKeys } from './benchmark-config.mjs';

export function createLaoliWorkflowView(React) {
  const { useState, useRef, useEffect } = React;
  const VideoSettings = createVideoSettingsView(React);
  const DirectorySettings = createDirectorySettingsView(React);
  const Navigation = createLaoliNavigation(React);
  const SetupForm = createSetupForm(React);
  return function LaoliWorkflowView(props) {
    const { canvas, run, Modal } = props;
    const [dialog, setDialog] = useState(), [form, setForm] = useState({}), [error, setError] = useState('');
    const [selected, setSelected] = useState(), [videoOpen, setVideoOpen] = useState(false), [saving, setSaving] = useState(false);
    const [directoryOpen, setDirectoryOpen] = useState(false);
    const version = useRef(0), formPending = useRef(false);
    useEffect(() => () => { version.current++; }, []);
    useEffect(() => { if (props.videoSettingsRequest) setVideoOpen(true); }, [props.videoSettingsRequest?.id]);
    let binding, bindingError;
    try { binding = workflowBinding(canvas); } catch (cause) { bindingError = cause.message; }
    const liveProfile = profileOf(canvas), profile = liveProfile || (props.modeKey ? laoliProfile(props.modeKey) : null), settings = binding?.settings || {};
    const loaded = Boolean(liveProfile && binding);
    const running = Boolean(props.busy), modalBusy = saving || Boolean(props.settingsBusy);
    const open = async (kind, stage) => {
      setError(''); const ticket = ++version.current;
      if (kind === 'directory') { setDirectoryOpen(true); return; }
      if (kind === 'setup') setForm({ ...settings, ...(profile.mode === 'benchmark' ? { autoFields: automaticKeys(settings) } : {}) });
      if (kind === 'source') setForm({ content: binding.stages.source.metadata?.content || '' });
      if (kind === 'approval') {
        try {
          const stamp = await browserApprovalStamp(canvas, stage);
          if (ticket !== version.current) return;
          setForm({ stage, stamp, choice: settings.topicChoice || '', route: settings.topicRoute || '' });
        } catch (cause) { if (ticket === version.current) setError(cause.message); return; }
      }
      setDialog(kind);
    };
    const field = (key, value) => setForm(old => ({ ...old, [key]: value }));
    const review = dialog === 'approval' && binding?.stages[form.stage];
    let topics = [], topicError = '';
    if (review && form.stage === 'topics') {
      try { topics = readTopics(review.metadata?.content); } catch (cause) { topicError = cause.message; }
    }
    const save = async () => {
      if (formPending.current || modalBusy) return;
      formPending.current = true; setSaving(true); setError(''); const ticket = version.current;
      try {
        const saved = await props.configure(dialog === 'approval' ? 'approve' : dialog, form);
        if (saved !== false && version.current === ticket) setDialog(undefined);
      } catch (cause) { if (version.current === ticket) setError(cause.message); }
      finally { formPending.current = false; if (version.current === ticket) setSaving(false); }
    };
    const add = async kind => { setError(''); try { await props.addReference(kind); } catch (cause) { setError(cause.message); } };
    const stages = profile ? activeStages(canvas, profile) : [];
    const sourceLabel = profile?.labels.source;
    const selectedNode = binding?.stages[selected];
    const execute = key => { setError(''); void props.execute(key); };
    return <section className="laoli-workflow" aria-label={props.modeLabel} data-canvas-keyboard-scope data-canvas-no-zoom data-canvas-wheel-scroll onWheel={e => e.stopPropagation()}>
      <header><strong>{props.modeLabel}</strong><span/>
        <button type="button" disabled={running} onClick={() => void props.load()}>{loaded ? '重新加载' : '加载模式'}</button>
        {run?.status === 'running' || props.stopping ? <button type="button" disabled={props.stopping} onClick={() => void props.stop()}>{props.stopping ? '停止中…' : '停止执行'}</button>
          : <button type="button" className="laoli-start" disabled={running || !loaded} onClick={() => execute()}>{run?.status === 'waiting' || run?.status === 'stopped' ? '继续执行' : '一键开始'}</button>}
      </header>
      {props.modeNotices}
      {(bindingError || props.error || (!dialog && error)) && <p role="alert">{bindingError || props.error || error}</p>}
      {profile ? <>
        <nav aria-label="流程前置配置">
          <button type="button" disabled={running || !loaded} onClick={() => open('setup')}>开工配置</button>
          {profile.mode === 'benchmark' && <button type="button" disabled={running || !loaded} title={canvas.sourceDirectory || '选择本地视频文件夹'} onClick={() => setDirectoryOpen(true)}>导入目录{canvas.sourceDirectory ? props.sourceCount === undefined ? ' · 已配置' : ` · ${props.sourceCount}个视频` : ''}</button>}
          <button type="button" disabled={running || !loaded} onClick={() => open('source')}>{sourceLabel}</button>
          <button type="button" disabled={running || !loaded} onClick={() => void add('characters')}>人物参考 {loaded && (referenceNodes(canvas, 'characters', binding).length || '')}</button>
          <button type="button" disabled={running || !loaded} onClick={() => void add('voices')}>音色参考 {loaded && (referenceNodes(canvas, 'voices', binding).length || '')}</button>
          <button type="button" disabled={props.settingsBusy || !loaded || !binding?.stages.video} onClick={() => setVideoOpen(true)}>视频通道</button>
          <button type="button" disabled={!loaded} onClick={props.openEditor}>剪辑台</button>
        </nav>
        <Navigation stages={stages} binding={loaded ? binding : null} run={run} selected={selected} onSelect={setSelected}/>
        {selected && <div className="laoli-workflow-selection">
          <span className="laoli-workflow-selection-model" title={selectedNode?.metadata?.model}>{selectedNode?.metadata?.model ? `模型：${selectedNode.metadata.model}` : loaded ? '沿用本步画布配置' : '加载后使用本步画布配置'}</span>
          <button type="button" disabled={running || !selectedNode} onClick={() => execute(selected)}>执行本步</button>
          <button type="button" disabled={!selectedNode} onClick={() => { if (selected === 'delivery') props.openEditor(); else props.focus?.(selectedNode.id); }}>{selected === 'delivery' ? '打开剪辑台' : '定位节点'}</button>
          {selectedNode?.metadata?.content && <button type="button" disabled={running} onClick={() => open('approval', selected)}>查看并确认</button>}
          {run?.steps?.[selected]?.error && <p role="alert">{run.steps[selected].error}</p>}
        </div>}
        {run?.status === 'waiting' && run.waiting && <div className="laoli-workflow-waiting" role="status">
          <span>{run.waiting.message}</span><button type="button" disabled={running} onClick={() => open(run.waiting.kind, run.waiting.stage)}>打开确认</button>
        </div>}
      </> : <p>加载{props.modeLabel}的专用流程，再配置本画布的输入与模型。</p>}
      <Modal open={Boolean(dialog)} scrollBody width={dialog === 'approval' ? 800 : 540}
        title={dialog === 'setup' ? '开工配置' : dialog === 'source' ? sourceLabel : `确认${profile?.labels[form.stage] || '完整结果'}`}
        okText={dialog === 'approval' ? '接受本批结果' : '保存'} confirmLoading={modalBusy}
        okButtonProps={{ disabled: Boolean(topicError) }}
        onCancel={() => { if (!modalBusy) { version.current++; setDialog(undefined); setSaving(false); } }} onOk={() => void save()} destroyOnHidden>
        <div className="laoli-workflow-form" data-canvas-keyboard-scope>
          {dialog === 'setup' && <SetupForm mode={profile.mode} form={form} settings={settings} setForm={setForm}/>}
          {dialog === 'source' && <label>{profile?.mode === 'benchmark' ? sourceLabel : '完整输入'}<textarea rows={profile?.mode === 'benchmark' ? 6 : 14} value={form.content || ''} onChange={e => field('content', e.target.value)}
            placeholder={profile?.mode === 'benchmark' ? '可留空，直接使用当前视频。例如：参考原片节奏，改成古装，保留反转结构。'
              : profile?.mode === 'original' ? '题材、人物、集数、本批范围和创作要求'
              : profile?.mode === 'hotspot' ? '填写热点方向和已有资料；保留来源、日期及已知事实，未核实内容请说明'
              : '粘贴完整小说、大纲或成型剧本，保留场次、原台词及不可改项'}/></label>}
          {review && <>
            <pre>{review.metadata?.content || ''}</pre>
            {form.stage === 'assetImages' && <div className="laoli-review-images">{canvas.nodes.filter(n => n.metadata?.redrawOutput?.stage === 'assetImages'
              && n.metadata.redrawOutput.executionId === binding.controller.metadata.redrawWorkflow.executionId && n.metadata.storageKey).map(n => <figure key={n.id}><img src={n.metadata.content} alt={n.title}/><figcaption>{n.title}</figcaption></figure>)}</div>}
            {form.stage === 'topics' && <>
              <label>选题方向<select aria-label="选题方向" value={form.choice || ''} onChange={e => field('choice', e.target.value)}><option value="">请选择候选</option>{topics.map(topic => <option key={topic.id} value={topic.id}>{topic.id} · {topic.title}</option>)}</select></label>
              <label>接续路径<select aria-label="接续路径" value={form.route || ''} onChange={e => field('route', e.target.value)}><option value="">请选择</option><option value="original">原创</option><option value="benchmark">对标</option></select></label>
            </>}
          </>}
          {error && <p role="alert">{error}</p>}
          {topicError && <p role="alert">{topicError}</p>}
        </div>
      </Modal>
      {directoryOpen && <DirectorySettings canvas={canvas} settings={settings} Modal={Modal} busy={running}
        configure={props.configure} chooseDirectory={props.chooseDirectory} close={() => setDirectoryOpen(false)} defaultCompletedAction="keep"/>}
      {videoOpen && binding?.stages.video && <VideoSettings node={binding.stages.video} Modal={Modal} initialMode={props.videoSettingsRequest?.mode}
        busy={props.settingsBusy} videoOptions={props.videoOptions} h3Options={props.h3Options} focus={props.focus}
        save={value => props.configure('video', value)} releaseMemory={() => props.configure('release-video-memory', { model: binding.stages.video.metadata.model })}
        close={() => setVideoOpen(false)}/>}
    </section>;
  };
}
