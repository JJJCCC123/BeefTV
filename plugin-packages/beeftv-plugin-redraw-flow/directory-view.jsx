/** @jsxRuntime classic */

export function createDirectorySettingsView(React) {
  const { useState, useRef, useEffect } = React;
  return function DirectorySettings({ canvas, settings, Modal, busy, configure, chooseDirectory, close, defaultCompletedAction = 'move' }) {
    const [path, setPath] = useState(canvas.sourceDirectory || '');
    const [action, setAction] = useState(settings.completedAction || defaultCompletedAction);
    const [limit, setLimit] = useState(settings.videoLimit ?? '');
    const [archive, setArchive] = useState(settings.archiveDirectory || '');
    const [error, setError] = useState(''), [choosing, setChoosing] = useState(false), [saving, setSaving] = useState(false);
    const version = useRef(0), pending = useRef(false);
    useEffect(() => () => { version.current++; }, []);
    const locked = busy || saving;
    const save = async () => {
      if (locked || choosing || pending.current) return;
      const ticket = version.current; pending.current = true; setSaving(true); setError('');
      try { if (await configure('directory', { path, completedAction: action, videoLimit: limit, archiveDirectory: archive }) !== false && version.current === ticket) close(); }
      catch (cause) { if (version.current === ticket) setError(cause.message); }
      finally { pending.current = false; if (version.current === ticket) setSaving(false); }
    };
    const pick = async (kind, update) => {
      const ticket = version.current; setChoosing(kind); setError('');
      try { const directory = await chooseDirectory(); if (ticket === version.current && directory) update(directory); }
      catch (cause) { if (ticket === version.current) setError(cause.message); }
      finally { if (ticket === version.current) setChoosing(false); }
    };
    return <Modal open scrollBody width={480} title="导入目录" onCancel={() => { if (!locked && !choosing) close(); }}
      onOk={() => void save()} confirmLoading={locked} okButtonProps={{ disabled: choosing }} destroyOnHidden>
      {error && <p role="alert" className="redraw-flow-error">{error}</p>}
      <div className="redraw-flow-directory" data-canvas-keyboard-scope>
        <label>视频目录<div className="redraw-flow-directory-row"><input aria-label="本地视频目录" placeholder="选择或粘贴本地文件夹路径" value={path} disabled={locked || Boolean(choosing)} onChange={e => setPath(e.target.value)}/>
          <button type="button" disabled={locked || Boolean(choosing)} onClick={() => void pick('source', setPath)}>{choosing === 'source' ? '选择中…' : '选择目录'}</button></div></label>
        <label>处理数量<input aria-label="处理数量" type="number" min="1" step="1" placeholder="留空处理全部" value={limit} disabled={locked || Boolean(choosing)} onChange={e => setLimit(e.target.value)}/></label>
        <p>填 5 表示依次处理 5 个视频，完成一个再做下一个。中断后继续本批剩余视频。</p>
        <label className="redraw-flow-completed-action">处理完成后<select aria-label="原片处理方式" value={action} disabled={locked} onChange={e => setAction(e.target.value)}>
          <option value="move">移动原片到指定文件夹</option><option value="keep">保留原片，记录完成并跳过</option>
        </select></label>
        <label hidden={action !== 'move'}>完成后移至<div className="redraw-flow-directory-row"><input aria-label="完成后移至" placeholder="留空使用视频目录下的「已处理」" value={archive} disabled={locked || Boolean(choosing)} onChange={e => setArchive(e.target.value)}/>
          <button type="button" disabled={locked || Boolean(choosing)} onClick={() => void pick('archive', setArchive)}>{choosing === 'archive' ? '选择中…' : '选择移走目录'}</button></div></label>
        <p>每个画布单独保存。成片导出成功后才处理原片，失败保留；完成记录防止重复生成。</p>
      </div>
    </Modal>;
  };
}
