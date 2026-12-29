import { domType } from '../windows';
import { setIcon } from 'obsidian';

type RowAction = { holdOnly?: boolean; icon: string; title: string; run: (anchor: HTMLElement) => void };
const actions = new WeakMap<HTMLElement, RowAction[]>();

export function phoneActions(row: HTMLElement, more: RowAction, secondary?: RowAction): void {
  actions.set(row, secondary ? [more,secondary] : [more]);
  row.addClass('ms-touch-row');
  row.draggable = false;
  // External keyboards can reach the same menu without a swipe.
  row.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    more.run(row);
  });
}

type Press = {
  id: number; x: number; y: number; row: HTMLElement;
  offset: number; width: number; dragging: boolean;
};

const EDGE = 24;
// 78pt per action, with 10pt gaps and margins.
const trayWidth = (count: number, sheet: boolean) => count * (sheet ? 60 : 88) + 10;
const HOLD_MS = 480;

// Never delay a menu on the native bridge. The host may not expose haptics.
function feedbackOnHold(): void {
  type Haptics = { impact(options: {style: 'LIGHT'}): Promise<void> };
  try {
    const host = (window as Window & {Capacitor?: {
      isPluginAvailable?(name: string): boolean; Plugins?: {Haptics?: Haptics}
    }}).Capacitor;
    const haptics = host?.isPluginAvailable?.('Haptics') !== false && host?.Plugins?.Haptics;
    if (haptics) void haptics.impact({style:'LIGHT'}).catch(() => {});
    else window.navigator?.vibrate?.(10);
  } catch { /* Selection remains visible without a vibration motor. */ }
}

export function attachPhoneLibraryActions(section: HTMLElement, atHome: () => boolean) {
  const controller = new AbortController();
  const {signal} = controller;
  let press: Press | null = null;
  let highlighted: HTMLElement | null = null;
  let highlightTimer: number | undefined;
  const clearHighlight = () => {
    if (highlightTimer !== undefined) window.clearTimeout(highlightTimer);
    highlightTimer = undefined;
    highlighted?.removeClass('ms-phone-pressed');
    highlighted = null;
  };
  const light = (row: HTMLElement) => {
    if (highlighted === row || row.isConnected === false) return;
    clearHighlight();
    highlighted = row;
    row.removeClass('ms-phone-returned');
    row.addClass('ms-phone-pressed');
  };
  const destination = (target: Element) => target.closest('button.ms-group-main')
    ?.closest<HTMLElement>('.ms-group-row') ?? target.closest<HTMLElement>('button.ms-search-group')
    ?? target.closest('button.ms-sheet-main')?.closest<HTMLElement>('.ms-sheet-row');
  let hold: number | undefined;
  const clearHold = () => {
    if (hold !== undefined) window.clearTimeout(hold);
    hold = undefined;
  };
  let shown: { row: HTMLElement; tray: HTMLElement; offset: number } | null = null;
  let closing: number | undefined;
  let blocked: HTMLElement | null = null;
  let blockedUntil = 0;
  const blockTap = (row: HTMLElement) => {
    blocked = row;
    blockedUntil = Date.now() + 800;
  };
  const close = () => {
    if (!shown) return;
    if (closing !== undefined) {
      window.clearTimeout(closing);
      closing = undefined;
    }
    shown.tray.remove();
    shown.row.removeClass('is-sliding', 'is-settled', 'is-returning');
    shown.row.style.removeProperty('--ms-swipe-start');
    shown.row.style.removeProperty('--ms-swipe-offset');
    shown = null;
  };
  const settleClosed = () => {
    if (!shown || !window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
      close();
      return;
    }
    // A second tap can reverse the opening animation before it has finished.
    // Read the actual translation only then, never during pointer moves.
    let start = -shown.offset;
    const view = shown.tray.ownerDocument?.defaultView;
    if (view && shown.row.hasClass('is-settled')) {
      const transform = view.getComputedStyle(shown.tray).transform;
      if (transform && transform !== 'none') start = new view.DOMMatrixReadOnly(transform).m41;
    }
    shown.row.setCssProps({ '--ms-swipe-start': start + 'px' });
    shown.row.addClass('is-settled', 'is-returning');
    shown.row.setCssProps({ '--ms-swipe-offset': '0px' });
    // Remove the temporary tray after the transition, even on an interrupted
    // animation. A new touch or scroll cancels this cleanup synchronously.
    closing = window.setTimeout(close,190);
  };
  const cancel = () => {
    clearHighlight();
    clearHold();
    press = null;
    close();
  };
  const reveal = (start: Press, x: number) => {
    const {row} = start;
    if (x <= 0) { close(); return; }
    if (!shown || shown.row !== row) {
      close();
      const items = actions.get(row)!;
      const tray = row.createDiv({cls:'ms-swipe-tray'});
      for (const action of items) {
        const button = tray.createEl('button', {
          cls:'ms-swipe-action', attr:{type:'button','aria-label':action.title},
        });
        if (action.icon === 'folder-search') button.addClass('ms-reveal-folder');
        setIcon(button.createSpan({cls:'ms-swipe-symbol'}),action.icon);
        button.createSpan({text:action.title});
        button.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          if (shown?.tray !== tray || closing !== undefined) return;
          try { action.run(button); } finally { cancel(); }
        });
      }
      shown = {row,tray,offset:0};
      row.addClass('is-sliding');
    }
    shown.offset = Math.min(x,start.width);
    row.style.setProperty('--ms-swipe-offset',-shown.offset + 'px');
  };
  const rowOf = (event: Event) => domType(event.target, Element)
    ? event.target.closest<HTMLElement>('.ms-touch-row') : null;

  const openHeldRow = (start: Press) => {
    const row = start.row;
    if (press !== start || start.dragging || !actions.has(row)) return;
    if (row.isConnected === false) { cancel(); return; }
    cancel();
    blockTap(row);
    feedbackOnHold();
    actions.get(row)?.[0]?.run(row);
  };
  // The Library fills Obsidian's drawer. Don't start a second, competing
  // drawer drag on its ancestors. Leave native scrolling and clicks intact.
  // In a Project the screen-edge Back gesture still belongs to the host.
  section.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' && event.isPrimary && (atHome() || event.clientX > EDGE)) event.stopPropagation();
  }, {signal, passive:true});
  section.addEventListener('touchstart', event => {
    if (event.touches.length === 1 && (atHome() || event.touches[0]!.clientX > EDGE)) event.stopPropagation();
  }, {signal, passive:true});
  section.addEventListener('touchstart', event => {
    clearHighlight();
    clearHold();
    press = null;
    blocked = null;
    if (closing !== undefined) close();
    const target = event.target;
    const touch = event.touches[0];
    if (!touch || event.touches.length !== 1 || !(domType(target, Element))) { close(); return; }
    if (target.closest('.ms-swipe-action')) return;
    if (target.closest('.ms-phone-bottom-bar, input, textarea, select, [contenteditable=true]')) {
      close();
      return;
    }
    const row = rowOf(event);
    const items = row && touch.clientX > EDGE && !target.closest('.ms-more-button')
      ? actions.get(row) : undefined;
    if (shown && (!items || shown.row !== row)) close();
    // Briefly defer touch-down paint so a flick does not light every row
    // it starts on. Fixed rows (All, Trash) have no long-press actions.
    if (!atHome() && touch.clientX <= EDGE) return;
    const hit = !shown && destination(target);
    if (hit) highlightTimer = window.setTimeout(() => light(hit), hit.hasClass('ms-sheet-row') ? 30 : 45);
    // Also track drags over headings, fixed links and gaps. They must not
    // dismiss the drawer or generate a click, and never get a tray.
    const start: Press = {id:touch.identifier, x:touch.clientX, y:touch.clientY, row:row ?? section,
      width:items && !items[0]?.holdOnly ? trayWidth(items.length, row!.hasClass('ms-sheet-row')) : 0,
      dragging:false, offset:shown?.offset ?? 0};
    press = start;
    if (items && !start.offset && !target.closest('.ms-group-disclosure,.ms-structure-section-toggle')) {
      hold = window.setTimeout(() => openHeldRow(start), HOLD_MS);
    }
  }, {signal, passive:true, capture:true});

  section.addEventListener('touchmove', event => {
    if (!press) return;
    const touch = event.touches[0];
    if (press.row.isConnected === false || event.touches.length !== 1 || !touch || touch.identifier !== press.id) { cancel(); return; }
    const dx = touch.clientX - press.x;
    const dy = touch.clientY - press.y;
    if (!press.dragging) {
      if (Math.hypot(dx,dy) < 9) return;
      if (Math.abs(dx) < Math.abs(dy) * 1.35) { cancel(); return; }
      clearHold();
      clearHighlight();
      // Only leftward travel reveals the actions on the right.
      if (dx > 0 && !press.offset) press.width = 0;
      press.dragging = true;
      if (press.width) press.row.removeClass('is-settled');
    }
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
    if (press.width) reveal(press,press.offset - dx);
  }, {signal, passive:false, capture:true});

  section.addEventListener('touchend', event => {
    clearHold();
    const start = press;
    press = null;
    if (!start) {
      if (blocked && event.cancelable) event.preventDefault();
      return;
    }
    if (start.row.isConnected === false) { cancel(); return; }
    if (!start.dragging && !start.offset) {
      // If the system suppresses the click, never leave a pressed row behind.
      if (highlightTimer !== undefined) window.clearTimeout(highlightTimer);
      if (highlighted) highlightTimer = window.setTimeout(clearHighlight, 320);
      return;
    }
    blockTap(start.row);
    if (event.cancelable) event.preventDefault();
    if (start.dragging && shown) {
      if (shown.offset >= start.width * (start.offset ? 0.62 : 0.30)) {
        start.row.setCssProps({ '--ms-swipe-start': -shown.offset + 'px' });
        start.row.addClass('is-settled');
        reveal(start,start.width);
        return;
      }
    }
    settleClosed();
  }, {signal, passive:false, capture:true});
  section.addEventListener('touchcancel', cancel, {signal, passive:true});
  section.addEventListener('scroll', () => {
    // Momentum may deliver a final scroll after a new finger is down.
    // Cancel row actions, but keep tracking direction until the first move
    // so a horizontal swipe cannot be handed to the underlying drawer.
    clearHold();
    clearHighlight();
    close();
    if (press) {
      press.width = 0;
      press.offset = 0;
    }
  }, {signal, passive:true, capture:true});
  section.addEventListener('click', event => {
    if (blocked && (rowOf(event) ?? section) === blocked && Date.now() < blockedUntil
      && !(domType(event.target, Element) && event.target.closest('.ms-swipe-action'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!(domType(event.target, Element)) || event.defaultPrevented) return;
    const hit = destination(event.target);
    if (hit && !shown) {
      light(hit);
      if (highlightTimer !== undefined) window.clearTimeout(highlightTimer);
      highlightTimer = window.setTimeout(clearHighlight, hit.hasClass('ms-sheet-row') ? 160 : 480);
    }
  }, {signal, capture:true});
  section.addEventListener('contextmenu', event => {
    const row = rowOf(event);
    if (!row || !actions.has(row)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (press && hold !== undefined) openHeldRow(press);
    else if (!press && (blocked !== row || Date.now() >= blockedUntil)) actions.get(row)?.[0]?.run(row);
  }, {signal, capture:true});
  return {
    resetPage: () => {
      // A departing page may remain connected during its slide. Stop pending
      // gestures but let a completed tap fade out on the departing row.
      if (press) cancel();
      else close();
      blocked = null;
    },
    dispose: () => {
      controller.abort();
      cancel();
      blocked = null;
    },
  };
}
