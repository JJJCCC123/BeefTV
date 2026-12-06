// Runs in the browser against rendered geometry and actual pointer hit testing.
export function checkFlowLayout(root: HTMLElement) {
    const buttons = Array.from(root.querySelectorAll('button')).map(node => ({
        node, name: node.getAttribute('aria-label') || node.textContent, box: node.getBoundingClientRect(),
    }));
    const bounds = root.getBoundingClientRect(), panel = root.closest('.redraw-flow-panel')!.getBoundingClientRect(), errors: string[] = [];
    for (const [i, a] of buttons.entries()) {
        if (a.box.left < bounds.left - 1 || a.box.right > bounds.right + 1) errors.push('overflow:' + a.name);
        if (a.box.height < 40) errors.push('short-target:' + a.name);
        if (a.box.width < 40) errors.push('narrow-target:' + a.name);
        if (a.node.classList.contains('redraw-flow-node') && parseFloat(getComputedStyle(a.node).fontSize) < 14) errors.push('small-label:' + a.name);
        for (const b of buttons.slice(i + 1)) if (Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 1) errors.push('overlap:' + a.name + ':' + b.name);
        if (!a.node.disabled && a.box.top >= panel.top && a.box.bottom <= panel.bottom) {
            for (const x of [a.box.left + 3, a.box.right - 3]) {
                if (!a.node.contains(document.elementFromPoint(x, a.box.top + a.box.height / 2))) errors.push('blocked-target:' + a.name);
            }
        }
    }
    return errors;
}
