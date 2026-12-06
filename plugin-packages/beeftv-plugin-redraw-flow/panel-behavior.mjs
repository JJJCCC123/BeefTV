export function hasOpenFlowDialog() {
  return [...document.querySelectorAll('[aria-modal="true"]')].some(element => element.getClientRects().length);
}

// Suspend the surface without unmounting its portalled dialogs or workflow state.
export function useFlowDialogOpen(React, enabled) {
  const [open, setOpen] = React.useState(false);
  React.useLayoutEffect(() => {
    if (!enabled) { setOpen(false); return; }
    let frame;
    const update = () => setOpen(hasOpenFlowDialog());
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    });
    update();
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'aria-modal', 'aria-hidden', 'open'] });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [enabled]);
  return open;
}

// Dock and panel live in different DOM trees because the host portals the panel.
export function useFlowPanel(React, protectedOpen, dockHidden, initialOpen = false) {
  const { useState, useRef, useEffect, useLayoutEffect } = React;
  const [expanded, setOpen] = useState(initialOpen), [position, setPosition] = useState({});
  const open = expanded && !dockHidden;
  const dialogOpen = useFlowDialogOpen(React, open);
  const root = useRef(null), panel = useRef(null), timer = useRef(), hovering = useRef(new Set());
  const shown = useRef(initialOpen), openedByHover = useRef(false), protectedRef = useRef(protectedOpen);
  protectedRef.current = protectedOpen;
  const clear = () => { clearTimeout(timer.current); timer.current = undefined; };
  const show = value => { shown.current = value; setOpen(value); };
  const editing = () => {
    if (protectedRef.current || document.activeElement?.matches('input,textarea,select,[contenteditable="true"]')) return true;
    return hasOpenFlowDialog();
  };
  const schedule = () => {
    if (!shown.current || hovering.current.size || timer.current !== undefined) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (editing()) schedule();
      else show(false);
    }, 300);
  };
  const events = kind => ({
    onPointerEnter: event => {
      if (!event.currentTarget.contains(event.target)) return;
      clear(); hovering.current.add(kind);
      if (kind === 'dock' && !shown.current) { openedByHover.current = true; show(true); }
    },
    onPointerLeave: event => { if (event.currentTarget.contains(event.target)) { hovering.current.delete(kind); schedule(); } },
    onFocusCapture: clear,
    onBlurCapture: schedule,
    onKeyDownCapture: schedule,
  });
  useEffect(() => () => clear(), []);
  useEffect(() => {
    if (!dockHidden) return;
    clear(); hovering.current.clear(); openedByHover.current = false; show(false);
  }, [dockHidden]);
  useEffect(() => { if (!protectedOpen) schedule(); }, [protectedOpen]);
  useEffect(() => {
    if (!open) return;
    // React considers a portal a child of the dock. Track actual DOM hits so
    // moving dock -> portal -> canvas cannot leave a stale dock hover behind.
    const track = event => {
      for (const [kind, ref] of [['dock', root], ['panel', panel]]) {
        if (ref.current?.contains(event.target)) hovering.current.add(kind);
        else hovering.current.delete(kind);
      }
      if (hovering.current.size) clear(); else schedule();
    };
    document.addEventListener('pointermove', track);
    return () => document.removeEventListener('pointermove', track);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = root.current?.closest('.canvas-main-toolbar') || root.current;
    const measure = () => {
      if (!anchor) return;
      const bottom = Math.max(12, innerHeight - anchor.getBoundingClientRect().top + 12);
      setPosition({ '--redraw-panel-bottom': bottom + 'px', '--redraw-panel-max-height': Math.max(80, innerHeight - bottom - 16) + 'px' });
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (anchor) observer.observe(anchor);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [open]);
  return { open, root, panel, position: { ...position, visibility: dialogOpen ? 'hidden' : undefined }, dockEvents: dockHidden ? undefined : events('dock'), panelEvents: events('panel'),
    toggle: () => {
      clear();
      if (openedByHover.current) { openedByHover.current = false; show(true); }
      else show(!shown.current);
      schedule();
    } };
}
