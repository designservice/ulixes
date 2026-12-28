import { createDetachedEl } from '../windows';
import { Notice, type App } from 'obsidian';

// The settings window can have a different owner document from the library.
// Only decorate the host's own controls. Never write the vault preference.
type Definition = { control?: { key?: string }; items?: Definition[] };
export type GuideTab = {
  id: string;
  containerEl: HTMLElement;
  settingItems?: Definition[];
  getElementForDefinition?(definition: Definition): HTMLElement | undefined;
};
type Settings = {
  isOpen?: boolean;
  activeTab?: GuideTab;
  open(): void;
  openTabById?(id: string): GuideTab | undefined;
};
export type Translate = (zh: string, en: string) => string;

export function settingsHost(app: App): Settings | undefined {
  return (app as App & { setting?: Settings }).setting;
}

type Guide = {
  page: 'interface' | 'appearance';
  find(tab: GuideTab): {row: HTMLElement; control: HTMLElement} | undefined;
  done(control: HTMLElement): boolean;
  action: string;
  fallback: string;
  onComplete?: () => void;
  onPresented?: () => void;
};

function highlight(row: HTMLElement, toggle: HTMLElement, t: Translate, guide: Guide): () => void {
  const tip = createDetachedEl(row.ownerDocument, 'div');
  tip.className = 'ms-native-tip';
  tip.setAttribute('role', 'status');
  tip.createDiv({text: t('为使 Ulixes 正常显示，', 'For Ulixes to display correctly,')});
  tip.createEl('strong', {text: guide.action});
  const theme = guide.page === 'appearance';
  const win = row.ownerDocument.defaultView!;
  let frame = 0;
  // A settings tab can slide in from beyond the right edge. A transform
  // does not trigger ResizeObserver. Keep space for the tip during entry.
  const start = win.performance.now();
  const measure = () => {
    const bounds = row.getBoundingClientRect();
    const entering = (bounds.right > win.innerWidth + 1 || bounds.left < -1)
      && win.performance.now() - start < 800;
    tip.classList.toggle('is-entering', entering);
    if (entering && !frame) frame = win.requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
    const control = toggle.getBoundingClientRect();
    const x = control.left + control.width / 2 - bounds.left;
    const offset = theme
      ? Math.max(0, Math.min(bounds.width - tip.offsetWidth - 14, x - tip.offsetWidth / 2))
      : Math.max(0, Math.min(bounds.width - tip.offsetWidth, x - tip.offsetWidth + 31));
    tip.style.setProperty('--ms-tip-left', offset + 'px');
    tip.style.setProperty('--ms-tip-anchor', x - offset + 'px');
    tip.style.setProperty('--ms-tip-stem', Math.max(0, bounds.bottom - control.bottom + (theme ? 2 : -2)) + 'px');
    row.style.setProperty('--ms-tip-space', (tip.offsetHeight + 20) + 'px');
  };
  const resize = new (win.ResizeObserver ?? ResizeObserver)(measure);
  const firstGroup = row.classList.contains('mod-first') ? row.parentElement : null;
  firstGroup?.classList.add('ms-native-first');
  row.classList.add('ms-native-target');
  if (theme) row.classList.add('ms-theme-target');
  toggle.classList.add('ms-native-toggle');
  row.appendChild(tip);
  const clear = () => {
    win.cancelAnimationFrame(frame);
    resize.disconnect();
    tip.remove();
    row.style.removeProperty('--ms-tip-space');
    toggle.classList.remove('ms-native-toggle');
    row.classList.remove('ms-native-target');
    if (theme) row.classList.remove('ms-theme-target');
    firstGroup?.classList.remove('ms-native-first');
  };
  try {
    measure();
    for (const element of [row, toggle, tip]) resize.observe(element);
    row.scrollIntoView({block:'nearest'});
    tip.scrollIntoView({block:'nearest'});
    return clear;
  } catch (error) {
    clear();
    throw error;
  }
}

// Both guides use the host's own settings. Open once, then wait for its
// controls to mount. A closed page or navigation away always ends the guide.
export function guideSetting(app: App, t: Translate, cancelled: () => boolean, guide: Guide): () => void {
  const host = settingsHost(app);
  let notice: Notice | undefined;
  let timer: number | undefined;
  let remove: (() => void) | undefined;
  let stopped = false;
  let presented = false;
  const shown = () => {
    if (!presented) guide.onPresented?.();
    presented = true;
  };
  const stop = () => {
    stopped = true;
    if (timer !== undefined) window.clearTimeout(timer);
    remove?.();
    remove = undefined;
    notice?.hide();
    notice = undefined;
  };
  const fallback = () => {
    stop();
    if (!cancelled() && !presented) {
      notice = new Notice(guide.fallback, 10000);
      shown();
    }
  };
  if (!host?.openTabById) {
    fallback();
    return stop;
  }

  try {
    if (!host.isOpen) host.open();
    if (cancelled()) return stop;
    const opened = host.activeTab?.id === guide.page ? host.activeTab : host.openTabById(guide.page);
    let attempts = 0;
    let entered = false;
    let target: HTMLElement | undefined;
    const check = () => {
      if (stopped) return;
      try {
        if (cancelled()) return stop();
        const tab = host.activeTab ?? opened;
        if (entered && (host.isOpen === false || tab?.id !== guide.page)) return stop();
        if (tab?.id === guide.page && host.isOpen !== false) {
          entered = true;
          if (!target?.isConnected || !tab.containerEl.contains(target)) {
            remove?.();
            remove = undefined;
            target = undefined;
            const match = guide.find(tab);
            if (match?.row.isConnected && match.control.getBoundingClientRect().width > 0) {
              target = match.control;
              if (!guide.done(target)) remove = highlight(match.row, target, t, guide);
              shown();
              attempts = 0;
            }
          }
          if (target && guide.done(target)) {
            stop();
            guide.onComplete?.();
            return;
          }
        }
        if (!target && ++attempts >= 20) return fallback();
        timer = window.setTimeout(check, target ? 250 : 100);
      } catch { fallback(); }
    };
    check();
  } catch { fallback(); }
  return stop;
}
