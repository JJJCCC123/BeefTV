/** @jsxRuntime classic */
import { assetBranches, labels, workflowBinding, stageState } from './model.mjs';
import { referenceNodes } from './references.mjs';
import { useFlowPanel } from './panel-behavior.mjs';
import { createVideoSettingsView } from './video-settings-view.jsx';
import { videoModes } from './video-mode.mjs';
import { failedImageTargets } from './image-retry.mjs';
import { createDirectorySettingsView } from './directory-view.jsx';
import { rewriteMode, storyInputStage } from './story-routing.mjs';
import { segmentLengthPresets } from './segment-script.mjs';

export function createRedrawFlowView(React, icons) {
const { useState, useEffect } = React;
const VideoSettings = createVideoSettingsView(React);
const DirectorySettings = createDirectorySettingsView(React);
const { FolderOpen, Play, Square, LoaderCircle, ArrowRight, Settings2, UserPlus, AudioLines, LocateFixed } = icons;
function RedrawFlowView(props) {
  const { canvas, run, Modal } = props;
  const [config, setConfig] = useState();
  const [videoOpen, setVideoOpen] = useState(false);
  const [selected, setSelected] = useState();
  const [retryConfirmation, setRetryConfirmation] = useState();
  const panelState = useFlowPanel(React, Boolean(config) || videoOpen || Boolean(retryConfirmation), props.dockHidden, props.initialOpen);
  const open = props.inline || panelState.open;
  const [referenceError, setReferenceError] = useState('');
  const [customLength, setCustomLength] = useState();
  let binding = null, bindingError = '';
  try { binding = workflowBinding(canvas); } catch (e) { bindingError = e.message; }
  const settings = binding?.settings || {};
  const rewriteOn = binding && storyInputStage(binding.controller, binding.stages) === 'rewrite';
  const rewriteChoice = rewriteOn ? rewriteMode(binding.controller) : 'off';
  const segmentLength = settings.segmentLength?.preset ? settings.segmentLength : { preset: 'perSecond' };
  const running = run?.status === 'running', reviewing = run?.status === 'waiting' && run.waiting?.message;
  const failedImages = binding ? failedImageTargets(canvas, selected) : [];
  const executeSelected = () => {
    const tasks = failedImages.filter(item => item.regenerate === 'confirm');
    if (tasks.length) setRetryConfirmation({ stage: selected, tasks });
    else void props.execute(selected);
  };
  const queue = props.videoRoute?.mode === 'client' ? run?.steps?.video?.queue : undefined;
  useEffect(() => {
    if (!props.videoSettingsRequest) return;
    if (binding?.stages.video) setVideoOpen({ mode: props.videoSettingsRequest.mode });
    else setReferenceError('请先加载模式，再配置当前画布的视频模板。');
  }, [props.videoSettingsRequest?.id]);
  const configure = async (kind) => {
    setReferenceError('');
    if (kind === 'video') { setVideoOpen({}); return; }
    setConfig(kind);
  };
  const stage = (key, caption = labels[key]) => {
    const state = stageState(canvas, key, run);
    const node = binding?.stages[key];
    return <div className="redraw-flow-step" data-state={state.status} key={key}>
      <button type="button" className="redraw-flow-node" aria-label={labels[key]} aria-pressed={selected === key} onClick={() => setSelected(key)}
        title={node ? `${node.title}\n模型：${node.metadata?.model || '未选择'}\n${node.metadata?.composerContent || node.metadata?.prompt || ''}` : state.detail}>
        {state.status === 'running' ? <LoaderCircle className="redraw-flow-spinner" size={13}/> : <span className="redraw-flow-light"/>}
        <span>{caption}</span>{state.status === 'running' && state.retryCount > 0 ? <small>重试{state.retryCount}/3</small>
          : state.detail && /^\d+\/\d+$/.test(state.detail) && <small>{state.detail}</small>}
      </button>
    </div>;
  };
  const arrow = <ArrowRight className="redraw-flow-arrow" size={14}/>;
  const selectedNode = binding?.stages[selected], selectedState = selected && stageState(canvas, selected, run);
  const failedStage = Object.keys(run?.steps || {}).find(key => run.steps[key].status === 'failed');
  const error = bindingError || (run?.error ? `${labels[failedStage] || '流程'}：${run.error}` : props.error);
  const add = async kind => {
    setReferenceError('');
    try { await props.addReference(kind); } catch (cause) { setReferenceError(cause.message); }
  };
  const configureSetting = async (kind, value) => {
    setReferenceError('');
    try { await props.configure(kind, value); return true; }
    catch (cause) { setReferenceError(cause.message); return false; }
  };
  const chooseRewrite = choice => void configureSetting('rewrite', choice === 'off' ? { enabled: false } : { enabled: true, mode: choice });
  const chooseLength = preset => {
    if (preset === 'custom') { setCustomLength({ min: segmentLength.min ?? 10, max: segmentLength.max ?? 15 }); return; }
    setCustomLength(undefined); void configureSetting('segment-length', { preset });
  };
  const saveCustomLength = async () => {
    if (await configureSetting('segment-length', { preset: 'custom', ...customLength })) setCustomLength(undefined);
  };
  const choices = (label, current, options, choose) => <span className="redraw-flow-choices" role="group" aria-label={label}>
    {options.map(([value, caption, title]) => <button type="button" key={value} aria-pressed={current === value} title={title}
      disabled={running || props.busy} onClick={() => choose(value)}>{caption}</button>)}
  </span>;
  const panel = open && <section ref={panelState.panel} style={props.inline ? undefined : panelState.position} {...(props.inline ? {} : panelState.panelEvents)} className="redraw-flow-panel" data-inline={props.inline || undefined} aria-label={props.modeLabel || '当前画布流程'} data-canvas-keyboard-scope data-canvas-no-zoom data-canvas-wheel-scroll onWheel={e => e.stopPropagation()}>
      <header><strong>{props.modeLabel || '爆款转绘'}</strong><span title={run?.sourceName}>{run?.sourceName || (props.preview ? '' : '当前画布')}</span>
        {props.onSwitchMode && <button type="button" onClick={props.onSwitchMode} disabled={(props.preview && props.busy) || config || videoOpen || retryConfirmation}>切换模式</button>}
        <button type="button" onClick={() => void props.load()} disabled={running || props.busy}>加载模式</button>
        {running ? <button type="button" disabled={props.stopping} onClick={() => void props.stop()}><Square size={12}/>{props.stopping ? '停止中…' : '停止执行'}</button> : <button type="button" className="redraw-flow-start" disabled={props.busy || !binding} onClick={() => void props.execute()}><Play size={13}/>{reviewing ? '审核通过，继续' : '一键开始'}</button>}
      </header>
      {(referenceError || error) && <p role="alert" className="redraw-flow-error">{referenceError || error}</p>}
      {reviewing && !error && <p role="status" className="redraw-flow-review">{run.waiting.message}</p>}
      {binding ? <>
        <nav aria-label="流程前置配置">
          <button type="button" data-config="directory" disabled={props.busy} onClick={() => configure('directory')} title={canvas.sourceDirectory || '选择本地视频文件夹'}><FolderOpen size={14}/>导入目录<span>{canvas.sourceDirectory ? props.sourceCount === undefined ? '已配置' : `${props.sourceCount}个视频` : '未配置'}</span></button>
          <button type="button" data-config="characters" disabled={props.busy} onClick={() => void add('characters')} title="打开添加素材，上传人物图后自动连线；画布节点名作为对应角色名"><UserPlus size={14}/>人物参考<span>{referenceNodes(canvas, 'characters', binding).length || '可选'}</span></button>
          <button type="button" data-config="voices" disabled={props.busy} onClick={() => void add('voices')} title="打开添加素材，上传音频后自动连线；画布节点名作为对应角色名"><AudioLines size={14}/>音色参考<span>{referenceNodes(canvas, 'voices', binding).length || '可选'}</span></button>
          {binding.stages.video && <button type="button" className="redraw-flow-route" data-route={props.videoRoute?.mode} aria-label="视频通道设置" disabled={props.settingsBusy ?? props.busy} onClick={() => void configure('video')}
            title={binding.stages.video.metadata.model}><Settings2 size={14}/>{videoModes[props.videoRoute?.mode] || '视频通道'}{props.videoRoute?.channel && <span>{props.videoRoute.channel}</span>}</button>}
          {queue && <span className="redraw-flow-queue" aria-label="CLI 共享队列" title="所有画布共用客户端真实通道，每分钟更新；停止后保留最近一次状态">
            {running ? 'CLI' : '上次 CLI'} {queue.occupied ?? '?'}/{queue.concurrencyLimit ?? '?'} · 等待 {queue.waiting ?? '?'}
          </span>}
        </nav>
        <div className="redraw-flow-lines">
          <div className="redraw-flow-common">{binding.stages.extraction && <>{stage('extraction')}{arrow}</>}{stage('recognition')}{binding.stages.rewrite && <>
            {arrow}{stage('rewrite')}
            {choices('故事改写方式', rewriteChoice, [['off', '关闭', '不改写，分段剧本直接用识别结果'],
              ['light', '轻度', '情节照原片，换人物、场景和措辞'], ['bold', '激进', '保住框架，重构情节，加新悬念或反转']], chooseRewrite)}
          </>}{arrow}{stage('script')}
            {choices('分段时长', customLength ? 'custom' : segmentLength.preset, [
              ...Object.entries(segmentLengthPresets).map(([key, preset]) => [key, `${preset.label.slice(0, 2)} ${preset.min}—${preset.max}秒`, `${preset.label}的视频通道，每段 ${preset.min}—${preset.max} 秒`]),
              ['custom', segmentLength.preset === 'custom' ? `自定义 ${segmentLength.min}—${segmentLength.max}秒` : '自定义', '自己填每段最短和最长秒数']], chooseLength)}
            {customLength && <span className="redraw-flow-custom-length">
              <input type="number" min="1" aria-label="每段最短秒数" value={customLength.min} onChange={e => setCustomLength({ ...customLength, min: e.target.value })}/>
              <span>—</span>
              <input type="number" min="1" aria-label="每段最长秒数" value={customLength.max} onChange={e => setCustomLength({ ...customLength, max: e.target.value })}/>
              <span>秒</span>
              <button type="button" disabled={running || props.busy} onClick={() => void saveCustomLength()}>保存</button>
            </span>}
          </div>
          <div className="redraw-flow-branches">
            <div className="redraw-flow-line redraw-flow-assets">
              <span className="redraw-flow-line-label">资产</span>
              <div className="redraw-flow-asset-groups">{assetBranches.map(branch => <div className="redraw-flow-asset-branch" key={branch.kind}>
                <span className="redraw-flow-kind">{branch.label}</span>
                <div className="redraw-flow-asset-steps">{branch.stages.map((s, i) => <React.Fragment key={s}>{i > 0 && arrow}{stage(s, ['提取','方案','出图'][i])}</React.Fragment>)}</div>
              </div>)}</div>
              <div className="redraw-flow-asset-actions">
                <button type="button" className="redraw-flow-line-run" aria-label="执行资产线" disabled={running || props.busy}
                  title="人物、场景、道具三类并行；每类按画布连线执行提取、方案和出图" onClick={() => void props.executeLane()}><Play size={12}/>执行资产线</button>
              </div>
            </div>
            <div className="redraw-flow-line"><span className="redraw-flow-line-label">视频</span>{stage('keyframePrompts')}{arrow}{stage('keyframes')}{arrow}{stage('director')}{arrow}{stage('video')}{arrow}{stage('delivery')}</div>
          </div>
        </div>
        {selected ? <div className="redraw-flow-selection" aria-label="所选步骤操作">
          <strong title={selectedNode?.title}>{selectedNode?.title || labels[selected]}</strong>
          <span title={selectedNode?.metadata?.model}>模型：{selectedNode?.metadata?.model || (selected === 'delivery' ? '剪辑台设置' : '未选择')}</span>
          <span className="redraw-flow-selection-status">{selectedState?.status === 'skipped' ? selectedState.detail : '只执行本步'}</span>
          <button type="button" className="redraw-flow-locate" onClick={() => selected === 'delivery' ? props.openEditor() : selectedNode && props.focus(selectedNode.id)} disabled={!selectedNode && selected !== 'delivery'}><LocateFixed size={13}/>{selected === 'delivery' ? '打开剪辑台' : '定位节点'}</button>
          {selected === 'video' && selectedNode && <button type="button" aria-label="分镜视频设置" disabled={props.settingsBusy ?? props.busy} onClick={() => void configure('video')}><Settings2 size={13}/>设置</button>}
          <button type="button" className="redraw-flow-start" aria-label={`执行${labels[selected]}`} disabled={running || props.busy || ['missing','skipped'].includes(selectedState?.status)} onClick={executeSelected}><Play size={13}/>{failedImages.length ? '重试失败项' : '执行本步'}</button>
          {(selectedState?.error || selectedState?.detail && selectedState.status === 'failed') && <p role="alert" className="redraw-flow-error">{selectedState.error || selectedState.detail}</p>}
        </div> : <p className="redraw-flow-step-hint">点击步骤可单独执行；分段剧本完成后提取人物、场景、道具。</p>}
      </> : <p className="redraw-flow-empty">{props.emptyHint || '加载模式，复用现有流程并补齐缺失节点。'}</p>}
    </section>;
  return <>
    {!props.inline && <div ref={panelState.root} {...panelState.dockEvents} className="redraw-flow" data-dock-hidden={props.dockHidden || undefined} data-canvas-no-zoom data-canvas-wheel-scroll onWheel={e => e.stopPropagation()}>
    <button type="button" className="redraw-flow-toggle canvas-floating-dock libtv-main-dock" aria-label={props.modeLabel || '爆款转绘'} aria-expanded={open} onClick={panelState.toggle} title={`${props.modeLabel || '爆款转绘'} · 悬停或点击展开，离开后自动收起`}>
      <span className="redraw-flow-toggle-content"><span>{props.dockLabel || '爆'}</span>{running && <LoaderCircle size={14} className="redraw-flow-spinner"/>}</span>
    </button>
    {props.renderPanel ? props.renderPanel(panel) : panel}
    </div>}
    {props.inline && panel}
    <Modal open={Boolean(retryConfirmation)} title="重新提交失败图片" okText="确认重新提交" cancelText="取消"
      confirmLoading={props.busy} onCancel={() => setRetryConfirmation(undefined)} onOk={async () => {
        const confirmed = retryConfirmation;
        const result = await props.execute(confirmed.stage, { retryTasks: confirmed.tasks.map(({ nodeId, taskId }) => ({ nodeId, taskId })) });
        if (result !== false) setRetryConfirmation(undefined);
      }} destroyOnHidden>
      <p>以下图片的原提交结果无法确认，重新提交可能再次计费。只重试失败图片，已成功的图片保留。</p>
      <ul>{retryConfirmation?.tasks.map(item => <li key={item.nodeId}>{item.title}</li>)}</ul>
    </Modal>
    {config && <DirectorySettings canvas={canvas} settings={settings} Modal={Modal} busy={props.busy}
      configure={props.configure} chooseDirectory={props.chooseDirectory} close={() => setConfig(undefined)} defaultCompletedAction={props.inline ? 'keep' : 'move'}/>}
    {videoOpen && binding?.stages.video && <VideoSettings node={binding.stages.video} initialMode={videoOpen.mode || props.videoRoute?.mode} Modal={Modal} busy={props.settingsBusy ?? props.busy}
      videoOptions={props.videoOptions} h3Options={props.h3Options} save={value => props.configure('video', value)}
      releaseMemory={model => props.configure('release-video-memory', { model })}
      close={() => setVideoOpen(false)} focus={props.focus}/>}
  </>;
}

return RedrawFlowView;
}
