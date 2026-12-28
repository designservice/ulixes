import { watchPhoneForm } from './phone-host';
import { workspaceDocument } from '../windows';

/** Obsidian can focus the first input after onOpen. Let the sheet mount
 * without an iOS keyboard, even when an input is already populated. */
export function startPhoneSheet(modal: HTMLElement, content: HTMLElement, scroller = content): void {
  modal.addClass('ms-phone-form');
  if (modal.isConnected) watchPhoneForm(modal);
  else queueMicrotask(() => watchPhoneForm(modal));
  const fields = Array.from(content.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'input:not([readonly]):not([type=checkbox]):not([type=radio]), textarea:not([readonly])',
  ));
  if (!fields.length) return;
  for (const field of fields) field.readOnly = true;
  const heading = modal.querySelector<HTMLElement>('.modal-title');
  if (heading) heading.tabIndex = -1;
  let touched = false;
  const unlock = () => {
    for (const field of fields) field.readOnly = false;
    modal.removeEventListener('pointerdown', interact, true);
    modal.removeEventListener('keydown', interact, true);
  };
  const interact = () => { touched = true; unlock(); };
  modal.addEventListener('pointerdown', interact, true);
  modal.addEventListener('keydown', interact, true);
  const owner = modal.ownerDocument ?? workspaceDocument();
  const win = owner.defaultView ?? window;
  const top = () => {
    if (touched || !modal.isConnected) return;
    if (fields.includes(owner.activeElement as HTMLInputElement)) {
      (owner.activeElement as HTMLInputElement).blur();
    }
    heading?.focus({preventScroll:true});
    modal.scrollTop = content.scrollTop = scroller.scrollTop = 0;
  };
  top();
  win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
    top();
    unlock();
  }));
}
