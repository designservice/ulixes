import { createDetachedEl } from '../windows';
import { setIcon } from 'obsidian';
import type { VisitDirection } from '../sheet-visits';

// Keep the native buttons intact so other views and plugin unload need no
// reconstruction of the host's listeners, menus or disabled state.
export function syncSheetNavigation(container: HTMLElement, enabled: boolean, canBack: boolean, canForward: boolean,
  t: (zh: string, en: string) => string, move: (direction: VisitDirection) => void): void {
  let nav = container.querySelector<HTMLElement>('.ms-visit-nav');
  const native = enabled && container.querySelector<HTMLElement>('.view-header .view-header-nav-buttons:not(.ms-visit-nav)');
  if (!native) { nav?.remove(); return; }
  if (!nav) {
    nav = createDetachedEl(native.ownerDocument, 'div');
    nav.className = 'view-header-nav-buttons ms-visit-nav';
    for (const direction of [-1, 1] as const) {
      const button = nav.createEl('button', {cls:'clickable-icon view-header-nav-button',type:'button'});
      setIcon(button, direction === -1 ? 'f7-chevron-left' : 'f7-chevron-right');
      button.addEventListener('click', event => {
        event.stopPropagation();
        move(direction);
      });
    }
  }
  if (nav.parentElement !== native.parentElement) native.before(nav);
  const update = (button: HTMLButtonElement, label: string, enabled: boolean) => {
    if (button.disabled !== !enabled) button.disabled = !enabled;
    button.classList.toggle('is-disabled', !enabled);
    if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
  };
  update(nav.firstElementChild as HTMLButtonElement, t('后退到上次打开的文稿','Back in sheet history'), canBack);
  update(nav.lastElementChild as HTMLButtonElement, t('前进到下一条访问记录','Forward in sheet history'), canForward);
}
