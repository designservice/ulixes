import { createDetachedEl } from '../windows';
import { setIcon } from 'obsidian';

/** A dialog launcher, independent of the editor's document-search state. */
export function syncQuickSearchButton(
  container: HTMLElement,
  enabled: boolean,
  label: string,
  open: () => void,
): void {
  const header = container.querySelector<HTMLElement>('.view-header');
  if (!header) return;
  let button = header.querySelector<HTMLButtonElement>('.ms-quick-search-button');
  if (!enabled) {
    button?.remove();
    return;
  }

  if (!button) {
    button = createDetachedEl(header.ownerDocument, 'button');
    button.type = 'button';
    button.className = 'clickable-icon ms-quick-search-button';
    button.setAttribute('aria-haspopup', 'dialog');
    setIcon(button, 'f7-search');
    button.addEventListener('click', open);
  }
  if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);

  // Some versions of the host wrap history in .view-header-left.
  const history = header.querySelector<HTMLElement>('.view-header-nav-buttons');
  if (history) {
    if (history.nextElementSibling !== button) history.after(button);
  } else {
    const left = header.querySelector<HTMLElement>('.view-header-left') ?? header;
    if (button.parentElement !== left) left.prepend(button);
  }
}
