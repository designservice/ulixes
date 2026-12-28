import { createDetachedEl } from '../windows';
import { Notice, type App } from 'obsidian';

// The settings window can have a different owner document from the library.
// Only decorate the host's actual switch. Never write the vault preference.
type Definition = { control?: { key?: string }; items?: Definition[] };
type InterfaceTab = {
  id: string;
  containerEl: HTMLElement;
  settingItems?: Definition[];
  getElementForDefinition?(definition: Definition): HTMLElement | undefined;
};
type Settings = {
  isOpen?: boolean;
  activeTab?: InterfaceTab;
  open(): void;
  openTabById?(id: string): InterfaceTab | undefined;
};
type Translate = (zh: string, en: string) => string;

export function nativeSwitchRow(tab: InterfaceTab): HTMLElement | undefined {
  const entries = tab.settingItems?.flatMap(item => item.items ?? [item]);
  const definition = entries?.find(item => item.control?.key === 'mobileNativeInterface');
  const row = definition && tab.getElementForDefinition?.(definition);
  if (row && tab.containerEl.contains(row)) return row;
  // Older hosts can expose only labels. Never guess from the row's position.
  const rows = Array.from(tab.containerEl.querySelectorAll<HTMLElement>('.setting-item'));
  const matches = rows.filter(item => {
    const label = item.querySelector('.setting-item-name')?.textContent?.trim();
    return label === '原生界面' || label === 'Native interface' || label === '原生介面';
  });
  return matches.length === 1 ? matches[0] : undefined;
}

// Obsidian ToggleComponent updates is-enabled on the label. The nested
// checkbox is an event target and its checked flag can be stale.
export function nativeToggleOn(toggle: HTMLElement): boolean {
  return toggle.classList.contains('checkbox-container')
    ? toggle.classList.contains('is-enabled')
    : toggle.getAttribute('aria-checked') === 'true';
}

function highlight(row: HTMLElement, toggle: HTMLElement, t: Translate): () => void {
  const tip = createDetachedEl(row.ownerDocument, 'div');
  tip.className = 'ms-native-tip';
  tip.setAttribute('role', 'status');
  tip.createDiv({text: t('为使 Ulixes 正常显示，', 'For Ulixes to display correctly,')});
  tip.createEl('strong', {text: t('请关闭「原生界面」', 'turn off Native interface.')});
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
    const offset = Math.max(0, Math.min(bounds.width - tip.offsetWidth, x - tip.offsetWidth + 31));
    tip.style.setProperty('--ms-tip-left', offset + 'px');
    tip.style.setProperty('--ms-tip-anchor', x - offset + 'px');
    tip.style.setProperty('--ms-tip-stem', Math.max(0, bounds.bottom - control.bottom - 2) + 'px');
    row.style.setProperty('--ms-tip-space', (tip.offsetHeight + 20) + 'px');
  };
  const resize = new ResizeObserver(measure);
  const firstGroup = row.classList.contains('mod-first') ? row.parentElement : null;
  firstGroup?.classList.add('ms-native-first');
  row.classList.add('ms-native-target');
  toggle.classList.add('ms-native-toggle');
  row.appendChild(tip);
  const clear = () => {
    win.cancelAnimationFrame(frame);
    resize.disconnect();
    tip.remove();
    row.style.removeProperty('--ms-tip-space');
    toggle.classList.remove('ms-native-toggle');
    row.classList.remove('ms-native-target');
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

export function guideNativeInterface(app: App, t: Translate, cancelled: () => boolean): () => void {
  const host = (app as App & { setting?: Settings }).setting;
  let notice: Notice | undefined;
  let timer: number | undefined;
  let remove: (() => void) | undefined;
  let stopped = false;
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
    if (!cancelled()) notice = new Notice(t(
      '为使 Ulixes 正常显示，请在 Obsidian 的「设置」→「界面」中关闭「原生界面」。',
      'For Ulixes to display correctly, turn off Native interface in Obsidian Settings → Interface.'
    ), 10000);
  };
  if (!host?.openTabById) {
    fallback();
    return stop;
  }

  try {
    if (!host.isOpen) host.open();
    const opened = host.activeTab?.id === 'interface' ? host.activeTab : host.openTabById('interface');
    // Opening a separate native sheet and laying out its controls can be asynchronous.
    // Retry the lookup only. Never reopen a page the user just left.
    let attempts = 0;
    let entered = false;
    let target: HTMLElement | undefined;
    const check = () => {
      if (stopped) return;
      try {
        if (cancelled()) return stop();
        const tab = host.activeTab ?? opened;
        if (entered && (host.isOpen === false || tab?.id !== 'interface')) return stop();
        if (tab?.id === 'interface' && host.isOpen !== false) {
          entered = true;
          if (!target?.isConnected || !tab.containerEl.contains(target)) {
            remove?.();
            remove = undefined;
            target = undefined;
            const row = nativeSwitchRow(tab);
            const toggle = row?.querySelector<HTMLElement>('.checkbox-container, [role="switch"]');
            if (row?.isConnected && toggle && toggle.getBoundingClientRect().width > 0) {
              if (!nativeToggleOn(toggle)) return stop();
              remove = highlight(row, toggle, t);
              target = toggle;
              attempts = 0;
            }
          }
          if (target && !nativeToggleOn(target)) return stop();
        }
        if (!target && ++attempts >= 20) return fallback();
        timer = window.setTimeout(check, target ? 250 : 100);
      } catch { fallback(); }
    };
    check();
  } catch { fallback(); }
  return stop;
}
