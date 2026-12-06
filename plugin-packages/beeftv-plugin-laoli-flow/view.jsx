/** @jsxRuntime classic */

import { modes, laoliMode } from './modes.mjs';
import { hasOpenFlowDialog, useFlowDialogOpen } from '../beeftv-plugin-redraw-flow/panel-behavior.mjs';

export function createLaoliEntryView(React, { Popover }) {
  const { useEffect, useRef, useState } = React;
  return function LaoliEntryView({ canvasId, storage, open, onOpenChange, mode, busy, onChoose, onRestore, renderMode }) {
    const [selected, setSelected] = useState();
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [picking, setPicking] = useState(false);
    const panel = useRef(null), trigger = useRef(null);
    const version = useRef(0), locked = useRef(false), dismissed = useRef(false);
    const key = `entry:${canvasId}`;
    const dialogOpen = useFlowDialogOpen(React, open);
    const change = next => {
      if (next && dismissed.current) return;
      if (hasOpenFlowDialog() || (!next && busy)) return;
      if (!next) setPicking(false);
      onOpenChange(next);
    };

    useEffect(() => {
      if (!open) return;
      const closeOnEscape = event => {
        if (event.key === 'Escape' && !hasOpenFlowDialog() && !busy) { event.stopPropagation(); dismissed.current = true; setPicking(false); onOpenChange(false); trigger.current?.focus(); }
      };
      document.addEventListener('keydown', closeOnEscape);
      return () => document.removeEventListener('keydown', closeOnEscape);
    }, [open, onOpenChange, busy]);

    useEffect(() => {
      const current = ++version.current;
      setSelected(undefined); setLoading(true); setSaving(false); setPicking(false); locked.current = false; setError('');
      void storage.get(key).then(value => {
        if (version.current === current) {
          const restored = laoliMode(value)?.key;
          setSelected(restored); onRestore(restored);
        }
      }).catch(cause => {
        if (version.current === current) setError(`读取入口选择失败：${cause.message}`);
      }).finally(() => {
        if (version.current === current) setLoading(false);
      });
      return () => { version.current++; };
    }, [key, storage, onRestore]);

    const choose = async value => {
      if (locked.current || busy || !laoliMode(value)) return;
      setPicking(false);
      onChoose(value);
      if (value === selected) return;
      const current = version.current;
      locked.current = true; setSaving(true); setError('');
      try {
        await storage.set(key, value);
        if (version.current === current) setSelected(value);
      } catch (cause) {
        if (version.current === current) setError(`入口选择未保存：${cause.message}`);
      } finally {
        if (version.current === current) { locked.current = false; setSaving(false); }
      }
    };
    const label = laoliMode(mode || selected)?.label;
    const choices = <div className="laoli-entry-modes" role="group" aria-label="创作方向">
      {modes.map(item => <button key={item.key} type="button" aria-pressed={(mode || selected) === item.key}
        disabled={loading || saving || busy} onClick={() => void choose(item.key)}>{item.label}</button>)}
    </div>;
    const notices = error && <p className="laoli-entry-error" role="alert">{error}</p>;
    const showingMode = Boolean(mode && !picking);

    return <div className="laoli-entry" data-canvas-no-zoom>
      <Popover open={open} trigger={['hover']} mouseLeaveDelay={0.3} placement="top" onOpenChange={change}
        styles={{ root: { zIndex: 'var(--z-canvas-overlay-active)', visibility: dialogOpen ? 'hidden' : undefined } }}
        arrow={!showingMode} classNames={showingMode ? { root: 'laoli-mode-popover' } : undefined}
        afterOpenChange={next => { if (next && document.activeElement === trigger.current) (panel.current?.querySelector('[aria-pressed="true"]') || panel.current?.querySelector('button'))?.focus(); }}
        content={showingMode ? renderMode(mode, notices) : <section ref={panel} className="laoli-entry-panel" aria-label="老李模式"
          data-canvas-keyboard-scope data-canvas-no-zoom data-canvas-wheel-scroll onWheel={event => event.stopPropagation()}>
          <header><strong>老李模式</strong></header>
          {choices}{notices}
        </section>}>
        <button ref={trigger} type="button" className="laoli-entry-trigger canvas-floating-dock libtv-main-dock" aria-label="老李模式入口"
          onPointerEnter={() => { dismissed.current = false; }} onClick={() => {
            if (busy || hasOpenFlowDialog()) return;
            dismissed.current = false; setPicking(true); onOpenChange(true);
          }}
          title={label ? `Jcw · 老李模式：${label}` : 'Jcw · 老李模式入口'}
          aria-expanded={open && !dialogOpen} aria-busy={loading || saving || busy} disabled={loading || busy}>
          <span>Jcw</span>
        </button>
      </Popover>
    </div>;
  };
}
