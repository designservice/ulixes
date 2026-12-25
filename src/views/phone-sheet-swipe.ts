import { MarkdownView, type Workspace } from 'obsidian';

// Track one short swipe in the editor only. Don't take over the tap or
// touchstart, which the editor needs for placing the cursor and selection.
export function guardPhoneSheetSwipe(doc: Document, workspace: Workspace, back: () => void): () => void {
  const win = doc.defaultView;
  if (!win) return () => {};
  let swipe: { leaf: HTMLElement; id: number; x: number; y: number; start: number; direction: number } | undefined;
  let timer: number | undefined;
  const cancel = () => {
    swipe = undefined;
    win.clearTimeout(timer);
  };
  const start = (event: TouchEvent) => {
    cancel();
    const target = event.target as HTMLElement | null;
    const leaf = target?.closest?.<HTMLElement>('.ms-writing-leaf.ms-sheet-editor');
    if (!leaf || !target || event.touches.length !== 1 || doc.getSelection()?.isCollapsed === false
      || leaf !== workspace.getActiveViewOfType(MarkdownView)?.containerEl
      || target.closest('button, input, textarea, select, a, pre, table, img, .cm-hScroller, .cm-panels, .modal, .view-header, .cm-activeTable, .cm-codeBlock')
      || workspace.leftSplit?.collapsed === false || workspace.rightSplit?.collapsed === false) return;
    const t = event.touches[0]!;
    swipe = {leaf, id:t.identifier, x:t.clientX, y:t.clientY, start:event.timeStamp, direction:0};
  };
  const move = (event: TouchEvent) => {
    if (!swipe) return;
    const t = event.touches[0];
    if (!t || event.touches.length !== 1 || t.identifier !== swipe.id
      || swipe.leaf !== workspace.getActiveViewOfType(MarkdownView)?.containerEl) return cancel();
    if (!swipe.direction) {
      if (event.timeStamp - swipe.start > 300 || doc.getSelection()?.isCollapsed === false) return cancel();
      const dx = Math.abs(t.clientX - swipe.x), dy = Math.abs(t.clientY - swipe.y);
      if (Math.max(dx, dy) < 7) return;
      if (dx <= dy * 1.35) return cancel();
      swipe.direction = Math.sign(t.clientX - swipe.x);
    }
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
  };
  const end = (event: TouchEvent) => {
    const s = swipe;
    swipe = undefined;
    const t = event.changedTouches[0];
    if (!s?.direction || !t || t.identifier !== s.id || event.touches.length
      || s.leaf !== workspace.getActiveViewOfType(MarkdownView)?.containerEl) return;
    const dx = t.clientX - s.x;
    if (s.direction > 0 && dx >= 56 && Math.abs(t.clientY - s.y) <= dx * 0.7
      && event.timeStamp - s.start < 750 && doc.getSelection()?.isCollapsed !== false) {
      // Returning to the list deliberately opens the left split. Never queue
      // the drawer cleanup on this path or it closes the list again.
      back();
      return;
    }
    // A host handler registered before ours may already be animating a drawer.
    // Only undo that gesture, never a later tap or a panel that was open.
    const side = s.direction < 0 ? workspace.rightSplit : workspace.leftSplit;
    const close = () => {
      if (side?.collapsed === false && s.leaf === workspace.getActiveViewOfType(MarkdownView)?.containerEl) side.collapse();
    };
    close();
    timer = win.setTimeout(close, 260);
  };
  win.addEventListener('touchstart',start,{capture:true,passive:true});
  win.addEventListener('touchmove',move,{capture:true,passive:false});
  win.addEventListener('touchend',end,{capture:true,passive:true});
  win.addEventListener('touchcancel',cancel,true);
  return () => {
    cancel();
    win.removeEventListener('touchstart',start,true);
    win.removeEventListener('touchmove',move,true);
    win.removeEventListener('touchend',end,true);
    win.removeEventListener('touchcancel',cancel,true);
  };
}
