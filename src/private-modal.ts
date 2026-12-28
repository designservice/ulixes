import { Modal, SuggestModal, type App } from 'obsidian';

// A native Obsidian dialog may have its own document, outside both
// workspace leaves and Settings. Track only dialogs created by Ulixes.
type Entry = { restore?: () => void };
type State = { locked: boolean; entries: Map<Modal,Entry> };
const states = new WeakMap<App, State>();
function state(app: App): State {
  let value = states.get(app);
  if (!value) {
    value = {locked:false, entries:new Map()};
    states.set(app,value);
  }
  return value;
}

function protect(modal: Modal, entry: Entry, locked: boolean): void {
  if (!locked) {
    entry.restore?.();
    entry.restore = undefined;
  } else if (!entry.restore) {
    const root = modal.modalEl;
    const inert = root.inert;
    const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const types = ['click','change','submit','keydown','drop'];
    entry.restore = () => {
      root.classList.remove('ms-private-modal-covered');
      root.inert = inert;
      for (const type of types) root.removeEventListener(type,stop,{capture:true});
    };
    root.classList.add('ms-private-modal-covered');
    root.inert = true;
    for (const type of types) root.addEventListener(type,stop,{capture:true});
  }
}

export function setModalPrivacy(app: App, locked: boolean): void {
  const s = state(app);
  s.locked = locked;
  for (const [modal,entry] of s.entries) {
    try { protect(modal,entry,locked); }
    catch {
      // A detached dialog must not prevent the next one being protected.
      if (locked) {
        try { modal.close(); } catch { /* Window already gone. */ }
      }
    }
  }
}

// A phone may keep the dialog connected during its exit animation.
const closing = new WeakMap<Modal, Entry>();
function show(modal: Modal, open: () => void): void {
  const s = state(modal.app);
  if (s.locked) {
    // Settle prompts opened by delayed callbacks without showing content.
    if (!s.entries.has(modal)) modal.onClose();
    return;
  }
  closing.get(modal)?.restore?.();
  closing.delete(modal);
  if (!s.entries.has(modal)) s.entries.set(modal,{});
  try { open(); }
  catch (error) { s.entries.delete(modal); throw error; }
}

function dismiss(modal: Modal, close: () => void): void {
  const s = states.get(modal.app);
  const entry = s?.entries.get(modal);
  close();
  if (entry && s?.entries.get(modal) === entry) {
    s.entries.delete(modal);
    if (!modal.modalEl.isConnected) entry.restore?.();
    else if (entry.restore) closing.set(modal,entry);
  }
}

export class PrivateModal extends Modal {
  // These flags belong to this modal for its entire lifetime, including the
  // host's exit animation. Never add them to the shared Settings container.
  setSheetClasses(...names: string[]): void {
    this.containerEl.setAttribute('data-ms-sheet', '');
    this.modalEl.addClass(...names);
  }

  protected setPromptContent(...names: string[]): void {
    this.modalEl.setAttribute('data-ms-prompt', '');
    this.contentEl.addClass('manuscript-studio-modal', ...names);
  }

  override open(): void { show(this, () => super.open()); }
  override close(): void { dismiss(this, () => super.close()); }
}

export abstract class PrivateSuggestModal<T> extends SuggestModal<T> {
  override open(): void { show(this, () => super.open()); }
  override close(): void { dismiss(this, () => super.close()); }
}
