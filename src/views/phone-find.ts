import { nativePhoneUI } from './phone-menu';

// On iOS the drawer may already end at the keyboard, or a fixed bar may
// still be pinned to the full window. Count only the actual overlap.
export function searchLift(barBottom: number, height: number, keyboard: number, viewportBottom?: number): number {
  const visible = viewportBottom ?? (height - keyboard);
  return Math.max(0, Math.round(barBottom - visible));
}

// The drawer can end above the native toolbar or extend behind it.
// Subtract only the clearance already supplied by the host. Never treat
// a keyboard lift as a permanent change of the bottom safe area.
export function drawerClearance(height: number, bottom: number, lift: number): number {
  return Math.max(0, Math.round(height - (bottom + lift)));
}

// The search bar is kept alive across renders. Read the connected bar, not
// the discarded staging copy, when its WebView or its search mode changes.
export function syncPhoneDock(pane: HTMLElement, bar: HTMLElement | null): void {
  pane.toggleClass('ms-pane-dock', !!bar);
  pane.toggleClass('ms-dock-native', !!bar?.hasClass('ms-ios-dock'));
  pane.toggleClass('ms-dock-search', !!bar?.hasClass('is-searching'));
}

export function observeDrawerClearance(container: HTMLElement): () => void {
  const win = container.ownerDocument.defaultView!;
  const measure = () => {
    const native = nativePhoneUI(container.ownerDocument);
    const bar = container.querySelector<HTMLElement>('.ms-phone-bottom-bar');
    bar?.classList.toggle('ms-ios-dock', native);
    bar?.classList.toggle('ms-classic-ios-bar', !native);
    syncPhoneDock(container, bar);
    if (!native) {
      container.style.removeProperty('--ms-ios-reserved');
      return;
    }
    if (!bar || !bar.offsetWidth || container.ownerDocument.body.classList.contains('ms-phone-keyboard-open')) return;
    // Native search sits at the top. Measure the drawer, not the field.
    const gap = drawerClearance(win.innerHeight, container.getBoundingClientRect().bottom, 0);
    const value = gap + 'px';
    if (container.style.getPropertyValue('--ms-ios-reserved') !== value) {
      container.style.setProperty('--ms-ios-reserved', value);
    }
  };
  // Obsidian measures the drawer before the first resize callback.
  measure();
  const resize = new ResizeObserver(measure);
  resize.observe(container);
  // The large first paint can complete after the initial resize callback.
  const observer = new MutationObserver(measure);
  observer.observe(container,{childList:true});
  const keyboard = new MutationObserver(measure);
  keyboard.observe(container.ownerDocument.body,{attributes:true,attributeFilter:['class']});
  win.addEventListener('resize', measure);
  return () => {
    resize.disconnect();
    observer.disconnect();
    keyboard.disconnect();
    win.removeEventListener('resize',measure);
    container.style.removeProperty('--ms-ios-reserved');
  };
}

/** Obsidian restores CodeMirror focus while removing Find. On a phone that
 * starts a second software keyboard session during the dismissal animation. */
export function observePhoneFind(doc: Document): () => void {
  const win = doc.defaultView!;
  const viewport = win.visualViewport;
  let frame = 0;
  let watched: HTMLElement | null = null;
  const resize = new ResizeObserver(() => sync());
  const measure = () => {
    frame = 0;
    const inset = parseFloat(win.getComputedStyle(doc.body).getPropertyValue('--keyboard-height'));
    const shrunk = viewport && viewport.scale === 1 && win.innerHeight - viewport.height > 100;
    doc.body.classList.toggle('ms-phone-keyboard-open', inset > 0 || !!shrunk);
    const bar = doc.querySelector<HTMLElement>('.ms-phone-bottom-bar.is-searching');
    const shell = bar?.closest<HTMLElement>('.ms-library-shell');
    // Drawer resizing can finish a frame after the keyboard reports its height.
    const next = shell && (inset > 0 || shrunk) ? shell : null;
    if (watched !== next) {
      resize.disconnect();
      watched = next;
      if (watched) resize.observe(watched);
    }
    if (!bar || !shell) return;
    const baseline = bar.getBoundingClientRect().bottom + (parseFloat(shell.style.getPropertyValue('--ms-search-lift')) || 0);
    const lift = searchLift(baseline, win.innerHeight, inset || 0,
      shrunk ? viewport.offsetTop + viewport.height : undefined);
    shell.style.setProperty('--ms-search-lift', lift + 'px');
  };
  const sync = () => {
    if (!frame) frame = win.requestAnimationFrame(measure);
  };
  const observer = new MutationObserver(sync);
  for (const node of [doc.documentElement, doc.body]) {
    observer.observe(node, { attributes: true, attributeFilter: ['style'] });
  }
  doc.addEventListener('focusin', sync);
  viewport?.addEventListener('scroll', sync);
  viewport?.addEventListener('resize', sync);
  win.addEventListener('resize', sync);
  sync();

  let pending: HTMLElement | null = null;
  let timer = 0;
  const finish = () => {
    win.clearTimeout(timer);
    pending?.classList.remove('ms-find-closing');
    pending = null;
  };
  const close = (event: MouseEvent) => {
    const target = event.target as Element | null;
    const bar = target?.closest?.('.document-search-close-button')?.closest('.document-search-container');
    const leaf = bar?.closest<HTMLElement>('.ms-writing-leaf');
    if (!bar || !leaf) return;
    finish();
    pending = leaf;
    leaf.classList.add('ms-find-closing');
    // Let the host handle the click and selection. Never blur a new tap.
    const release = () => {
      if (pending !== leaf || !leaf.isConnected || bar.getClientRects().length) return;
      const editor = leaf.querySelector<HTMLElement>('.cm-content');
      if (editor && doc.activeElement === editor) editor.blur();
    };
    queueMicrotask(release);
    win.requestAnimationFrame(release);
    timer = win.setTimeout(finish, 350);
  };
  doc.addEventListener('click', close, true);
  doc.addEventListener('pointerdown', finish, true);
  doc.addEventListener('keydown', finish, true);
  return () => {
    finish();
    doc.removeEventListener('click', close, true);
    doc.removeEventListener('pointerdown', finish, true);
    doc.removeEventListener('keydown', finish, true);
    viewport?.removeEventListener('resize', sync);
    win.removeEventListener('resize', sync);
    doc.removeEventListener('focusin', sync);
    viewport?.removeEventListener('scroll', sync);
    win.cancelAnimationFrame(frame);
    resize.disconnect();
    observer.disconnect();
    doc.body.classList.remove('ms-phone-keyboard-open');
  };
}
