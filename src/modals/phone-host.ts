// Obsidian can leave a form mounted during its exit animation, and another
// form can open before it finishes. Track the actual nodes in each WebView.
const forms = new WeakMap<Document, Set<HTMLElement>>();

export function watchPhoneForm(form: HTMLElement): void {
  const doc = form.ownerDocument;
  const Observer = doc?.defaultView?.MutationObserver;
  if (!Observer || !form.isConnected || !form.matches('.modal.ms-phone-form')) return;
  const mounted = forms.get(doc) ?? new Set<HTMLElement>();
  if (mounted.has(form)) return;
  forms.set(doc, mounted);
  mounted.add(form);
  doc.body.setAttribute('data-ms-phone-form', '');
  // Observe direct removals only. The editor and the fields inside this
  // form can change on every keystroke without waking this observer.
  const observer = new Observer(sync);
  function sync() {
    observer.disconnect();
    if (form.ownerDocument !== doc || !doc.body.contains(form) || !form.matches('.modal.ms-phone-form')) {
      mounted.delete(form);
      if (!mounted.size) doc.body.removeAttribute('data-ms-phone-form');
      if (form.ownerDocument !== doc) watchPhoneForm(form);
      return;
    }
    observer.observe(form, {attributes:true, attributeFilter:['class']});
    for (let parent = form.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, {childList:true});
      if (parent === doc.body) break;
    }
  }
  sync();
}

// The raised X is also present on the Settings index. On an Ulixes page
// the Back and Close buttons additionally lose their raised masks. Watch
// the host's header and the panel boundary, never the individual fields.
export function watchSettingsHeader(panel: HTMLElement): (() => void) | undefined {
  const win = panel.ownerDocument?.defaultView;
  if (!win?.MutationObserver) return;
  const observer = new win.MutationObserver(sync);
  let modal: Element | null = null;
  let frame = 0;
  const marked = new Set<Element>();
  const clear = () => {
    observer.disconnect();
    modal?.removeAttribute('data-ms-settings-panel');
    modal?.removeAttribute('data-ms-settings-page');
    for (const button of marked) button.removeAttribute('data-ms-settings-x');
    marked.clear();
  };
  function sync() {
    const next = panel.closest('.modal.mod-settings');
    if (next !== modal) clear();
    modal = next;
    if (!modal) return;
    observer.disconnect();
    // Obsidian can rebuild the header or replace the X icon in place.
    const classes = {attributes:true, attributeFilter:['class']};
    observer.observe(panel, {...classes, childList:true});
    for (let parent = panel.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, {childList:true});
      if (parent === modal) break;
    }
    const active = panel.classList.contains('manuscript-studio-settings');
    modal.toggleAttribute('data-ms-settings-panel', active);
    modal.toggleAttribute('data-ms-settings-page', active &&
      !!panel.querySelector(':scope > :is(.setting-group,.ms-file-header)'));
    const stale = new Set(marked);
    for (const button of Array.from(modal.children)) {
      observer.observe(button, {...classes, childList:true});
      if (!active || !button.matches('.modal-header-button.mod-raised')) continue;
      for (const svg of Array.from(button.querySelectorAll(':scope > svg'))) {
        observer.observe(svg, classes);
        if (!svg.classList.contains('lucide-x')) continue;
        if (!marked.has(button)) button.setAttribute('data-ms-settings-x', '');
        marked.add(button);
        stale.delete(button);
      }
    }
    for (const button of stale) {
      button.removeAttribute('data-ms-settings-x');
      marked.delete(button);
    }
  }
  sync();
  if (!modal && !panel.isConnected) frame = win.requestAnimationFrame(sync);
  return () => {
    if (frame) win.cancelAnimationFrame(frame);
    clear();
  };
}
