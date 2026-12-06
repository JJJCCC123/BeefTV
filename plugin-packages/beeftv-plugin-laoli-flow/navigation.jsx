/** @jsxRuntime classic */

const stateLabels = { pending: '待执行', running: '执行中', retrying: '重试中', succeeded: '已完成', failed: '失败', waiting: '待确认', stopped: '已停止', missing: '待接入', preview: '未加载' };
const kindLabels = { text: '文本节点', 'source-video': '原视频节点', recognition: '切分与识别', images: '图片节点', matching: '素材挂载', video: '视频节点', delivery: '剪辑台' };

// Navigation projects the active profile and live bindings; it owns no execution rules.
export function createLaoliNavigation(React) {
  return function LaoliNavigation({ stages, binding, run, selected, onSelect }) {
    const writing = stages.filter(item => ['text', 'source-video', 'recognition'].includes(item.kind) && !['assets', 'decision', 'storyboard', 'feed', 'qc'].includes(item.key));
    const keys = list => list.map(key => stages.find(item => item.key === key)).filter(Boolean);
    const status = key => stages.find(item => item.key === key)?.planned ? 'missing'
      : !binding ? 'preview' : !binding.stages[key] ? 'missing' : run?.steps?.[key]?.status || 'pending';
    const steps = items => <ol className="laoli-navigation-steps">{items.map(item => {
      const node = binding?.stages[item.key], state = status(item.key), retry = run?.steps?.[item.key]?.retryCount;
      return <li key={item.key}><button type="button" className="laoli-navigation-step" aria-label={item.label}
        aria-pressed={selected === item.key} data-state={state}
        title={[node?.title || item.label, kindLabels[item.kind], stateLabels[state] || state,
          node?.metadata?.model && `模型：${node.metadata.model}`,
          node?.metadata?.composerContent || node?.metadata?.prompt].filter(Boolean).join('\n')}
        onClick={() => onSelect(item.key)}>
        <i aria-hidden="true"/><span>{item.label}</span>{retry > 0 && <small>重试{retry}/3</small>}
      </button></li>;
    })}</ol>;
    return <div className="laoli-navigation" aria-label="当前模式步骤">
      <div className="laoli-navigation-row" aria-label="剧本流程"><span className="laoli-navigation-label">创作</span>{steps(writing)}</div>
      <div className="laoli-navigation-production" aria-label="制作流程">
        <div className="laoli-navigation-branches">
          <div className="laoli-navigation-row" aria-label="资产线路"><span className="laoli-navigation-label">资产</span>{steps(keys(['assets', 'assetImages']))}</div>
          <div className="laoli-navigation-row" aria-label="分镜线路"><span className="laoli-navigation-label">分镜</span>{steps(keys(['decision', 'storyboard', 'feed', 'qc']))}</div>
        </div>
        <div className="laoli-navigation-join" aria-label="汇合制作与导出">{steps(keys(['matching', 'video', 'delivery']))}</div>
      </div>
      <div className="laoli-navigation-status" role="status">{!binding ? '流程预览 · 尚未加载画布' : run?.sourceName || (run?.status ? stateLabels[run.status] || '待执行' : '当前画布')}
        {selected && <span>{stages.find(item => item.key === selected)?.label} · {kindLabels[stages.find(item => item.key === selected)?.kind]} · {stateLabels[status(selected)] || status(selected)}</span>}
      </div>
    </div>;
  };
}
