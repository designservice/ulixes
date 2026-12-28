import { Menu, Platform, requireApiVersion, setIcon } from 'obsidian';

// Keep desktop, Android and older iOS hosts on their established paths.
// Obsidian itself decides whether to render Menu with native controls.
export function iosPhoneInterface(): boolean {
  return !!Platform.isPhone && !!Platform.isIosApp && requireApiVersion('1.16.0');
}

// An iPhone capable of native UI may still be running the classic layout.
// Drawers and Settings can each have a different owning document.
export function nativePhoneUI(doc: Document): boolean {
  if (!iosPhoneInterface()) return false;
  const classes = doc.body.classList;
  return classes.contains('has-native-chrome') || classes.contains('is-sidebar-web-view')
    || classes.contains('is-native-sheet');
}

// Accept the same commands as the Library's desktop menu builders. Keep
// the callbacks that own validation, confirmation, and the destination.
class Choice {
  title = '';
  icon = '';
  detail = '';
  setDetail(value: string) { this.detail = value; return this; }
  label = false;
  setIsLabel(value: boolean) { this.label = value; return this; }
  warning = false;
  setWarning(value: boolean) { this.warning = value; return this; }
  disabled = false;
  checked?: boolean;
  child?: PhoneMenu;
  clickHandler?: () => void;
  setTitle(value: string) { this.title = value; return this; }
  setIcon(value: string) { this.icon = value; return this; }
  setDisabled(value: boolean) { this.disabled = value; return this; }
  setChecked(value: boolean | null) { this.checked = value ?? undefined; return this; }
  onClick(run: () => void) { this.clickHandler = run; return this; }
  setSubmenu() { return this.child = new PhoneMenu(); }
}

const activeMenus = new Map<Document, () => void>();

export class PhoneMenu {
  constructor(private readonly classic: 'panel' | 'menu' = 'panel') {}
  static dismiss(doc: Document) { activeMenus.get(doc)?.(); }
  static dismissAll(): void {
    for (const dismiss of Array.from(activeMenus.values())) {
      try { dismiss(); } catch { /* Another document may already be gone. */ }
    }
  }

  // Public Menu has no equivalent for a held row preview or a detail
  // stack. Preserve those as a unit, including Back and selected values.
  private hostMenu(doc: Document, rect: DOMRect, current: () => boolean): (() => void) | undefined {
    if (!this.items.length || this.items.some(i => i !== 'separator' && (i.child || i.detail))) return;
    const menu = new Menu();
    if (!nativePhoneUI(doc)) menu.setUseNativeMenu(false);
    let live = true;
    const finish = () => {
      live = false;
      if (activeMenus.get(doc) === dismiss) activeMenus.delete(doc);
    };
    const dismiss = () => {
      if (!live) return;
      finish();
      menu.hide();
    };
    try {
      for (const entry of this.items) {
        if (entry === 'separator') { menu.addSeparator(); continue; }
        menu.addItem(item => {
          item.setTitle(entry.title).setDisabled(entry.disabled);
          if (entry.label) item.setIsLabel(true);
          if (entry.icon) item.setIcon(entry.icon);
          if (entry.checked !== undefined) item.setChecked(entry.checked);
          if (entry.warning || /^(f7-)?trash(-2)?$/.test(entry.icon)) item.setWarning(true);
          item.onClick(() => {
            if (!live || entry.label || entry.disabled || activeMenus.get(doc) !== dismiss) return;
            finish();
            if (current()) entry.clickHandler?.();
          });
        });
      }
      // Hosts may hide and dispatch the selection in the same turn.
      menu.onHide(() => { queueMicrotask(finish); });
      activeMenus.set(doc,dismiss);
      menu.showAtPosition({x:rect.right,y:rect.bottom,left:true},doc);
      return dismiss;
    } catch {
      try { dismiss(); } catch { /* The host declined this menu. */ }
      return;
    }
  }

  readonly items: Array<Choice | 'separator'> = [];
  addItem(build: (item: Choice) => void) {
    const item = new Choice();
    build(item);
    this.items.push(item);
    return this;
  }
  addSeparator() { this.items.push('separator'); return this; }

  show(target: HTMLElement, back: string, current: () => boolean = () => true): () => void {
    const doc = target.ownerDocument;
    const win = doc.defaultView!;
    activeMenus.get(doc)?.();
    // A swipe button is removed immediately after it dispatches its command.
    const toolbar = target.closest('.ms-phone-library-tools');
    const anchor = (toolbar ?? target).getBoundingClientRect();
    const preview = target.matches('.ms-touch-row');
    const restore = target.closest('.ms-touch-row')?.querySelector<HTMLElement>('.ms-group-main,.ms-sheet-main,[role=button][aria-haspopup=menu]') ?? target;
    const modern = nativePhoneUI(doc);
    if ((modern || this.classic === 'menu') && !preview) {
      const native = this.hostMenu(doc, anchor, current);
      if (native) return native;
    }
    const layer = doc.body.createDiv({cls:'ms-phone-menu-layer'});
    if (preview) {
      const frame = layer.createDiv({cls:'ms-pm-preview'});
      Object.assign(frame.style, {top:anchor.top+'px',left:anchor.left+'px',
        width:anchor.width+'px',height:anchor.height+'px'});
    }
    const panel = layer.createDiv({cls:'ms-phone-menu-panel',attr:{role:'menu',tabindex:'-1'}});
    if (modern) {
      panel.addClass('ms-ios-plain-menu');
      layer.addClass('ms-ios-menu-layer');
    }
    if (toolbar) {
      panel.addClass('ms-toolbar-options');
      doc.body.addClass('ms-toolbar-menu-open');
    }
    const listName = target.closest('.ms-section-heading')?.querySelector<HTMLElement>('[data-ms-sheet-name]')?.dataset.msSheetName;
    if (listName) panel.addClass('ms-list-options');
    const stack: PhoneMenu[] = [this];
    let dismissed = false;
    const close = () => {
      if (dismissed) return;
      dismissed = true;
      layer.remove();
      if (toolbar) doc.body.removeClass('ms-toolbar-menu-open');
      activeMenus.delete(doc);
      win.removeEventListener('resize',close);
      doc.removeEventListener('keydown',key,true);
      if (restore.isConnected) restore.focus({preventScroll:true});
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (stack.length > 1) { stack.pop(); draw(); } else close();
      } else if (['ArrowDown','ArrowUp','Tab'].includes(event.key)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const rows = Array.from(panel.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const index = rows.findIndex(button => button === doc.activeElement);
        const up = event.key === 'ArrowUp' || event.shiftKey;
        rows[(index < 0 ? (up ? rows.length-1 : 0) : (index + (up ? -1 : 1) + rows.length) % rows.length)]?.focus();
      }
    };
    const draw = () => {
      panel.style.removeProperty('max-height');
      panel.empty();
      const menu = stack[stack.length-1]!;
      if (listName && stack.length === 1) panel.createDiv({cls:'ms-pm-caption', text:listName});
      const entries = menu.items.filter((entry,i,items) =>
        entry !== 'separator' || (i > 0 && i < items.length-1 && items[i-1] !== 'separator'));
      if (stack.length > 1) entries.unshift(new Choice().setTitle(back).setIcon('f7-chevron-left'),'separator');
      for (const item of entries) {
        if (item === 'separator') {
          panel.createDiv({cls:'ms-pm-separator',attr:{role:'separator'}});
          continue;
        }
        if (item.label) {
          panel.createDiv({cls:'ms-pm-caption',text:item.title});
          continue;
        }
        const button = panel.createEl('button', {cls:'ms-pm-row',attr:{type:'button',role:'menuitem'}});
        button.disabled = item.disabled;
        if (item.warning || /^(f7-)?trash(-2)?$/.test(item.icon)) button.addClass('is-destructive');
        const glyph = button.createSpan({cls:'ms-pm-icon'});
        if (item.icon) setIcon(glyph,item.icon);
        else if (item.checked) setIcon(glyph,'f7-check');
        const caption = button.createSpan({cls:'ms-pm-title',text:item.title});
        if (item.detail) caption.createSpan({cls:'ms-pm-detail',text:item.detail});
        if (item.checked !== undefined) {
          button.setAttribute('role','menuitemcheckbox');
          button.setAttribute('aria-checked',String(item.checked));
          if (item.checked && item.icon) setIcon(button.createSpan({cls:'ms-pm-icon'}),'f7-check');
        }
        if (item.child) {
          button.setAttribute('aria-haspopup','menu');
          setIcon(button.createSpan({cls:'ms-pm-icon'}),'f7-chevron-right');
        }
        button.addEventListener('click',event => {
          event.stopPropagation();
          if (dismissed || !button.isConnected || button.disabled || activeMenus.get(doc) !== close) return;
          if (item.child) { stack.push(item.child); draw(); return; }
          if (!item.clickHandler && stack.length > 1) { stack.pop(); draw(); return; }
          close();
          if (current()) item.clickHandler?.();
        });
      }
      panel.scrollTop = 0;
      const bounds = layer.getBoundingClientRect();
      const inset = parseFloat(win.getComputedStyle(layer).paddingTop) || 12;
      const left = anchor.left + anchor.width / 2 < bounds.width / 2;
      const bottom = parseFloat(win.getComputedStyle(layer).paddingBottom) || 20;
      const gap = preview ? 12 : 4;
      const roomAbove = anchor.top - inset - gap;
      const roomBelow = bounds.height - bottom - anchor.bottom - gap;
      const above = panel.offsetHeight > roomBelow && roomAbove > roomBelow;
      if (preview) panel.style.maxHeight = Math.min(bounds.height - inset - bottom,
        Math.max(100, above ? roomAbove : roomBelow)) + 'px';
      const x = preview ? anchor.left + (anchor.width-panel.offsetWidth)/2
        : left ? anchor.left : anchor.right-panel.offsetWidth;
      panel.style.left = Math.max(12,Math.min(x,bounds.width-panel.offsetWidth-12))+'px';
      const top = toolbar ? anchor.top : above ? anchor.top-panel.offsetHeight-gap : anchor.bottom+gap;
      panel.style.top = Math.max(inset,Math.min(top,
        bounds.height-panel.offsetHeight-bottom))+'px';
      panel.style.transformOrigin = (preview ? 'center' : left ? 'left' : 'right') + (above && !toolbar ? ' bottom' : ' top');
      panel.focus({preventScroll:true});
    };
    // A floating menu sits outside the drawer. Keep its drags local.
    layer.addEventListener('touchstart',event => event.stopPropagation(), {passive:true});
    layer.addEventListener('touchmove',event => {
      if (event.target === layer && event.cancelable) event.preventDefault();
    }, {passive:false});
    layer.addEventListener('click',event => {
      event.stopPropagation();
      if (event.target === layer) close();
    });
    activeMenus.set(doc,close);
    win.addEventListener('resize',close);
    doc.addEventListener('keydown',key,true);
    draw();
    return close;
  }
}
