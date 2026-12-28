// A phone drawer may be mounted before its active content, and iOS can
// transfer it to a separate WebView. Only the active tab owns host chrome.
const drawerState = 'data-ms-drawer';
const activeTab = 'workspace-drawer-active-tab-container';
const library = 'manuscript-studio-library';
const dashboard = 'ms-dashboard-view';

export function phoneDashboardInner(doc: Document): HTMLElement | null {
  const view = doc.querySelector?.('.workspace-drawer.mod-right .' + activeTab + ' .' + dashboard);
  return view?.closest?.('.workspace-drawer.mod-right')?.querySelector<HTMLElement>('.workspace-drawer-inner') ?? null;
}

function trackDrawers(doc: Document, Observer: typeof MutationObserver) {
  const marked = new Set<Element>();
  const observer = new Observer(records => {
    // While panning Obsidian updates the transform on every frame. The
    // backdrop cares only about the inline display state, never geometry.
    if (records.every(record => record.attributeName === 'style')) backdrop();
    else sync();
  });
  const byWorkspace = new Map<Element, Element[]>();
  function mark(node: Element, states: string[]) {
    const value = states.join(' ');
    if (value) {
      if (node.getAttribute(drawerState) !== value) node.setAttribute(drawerState, value);
      marked.add(node);
    } else {
      marked.delete(node);
      // The new WebView may have marked this same node before the old
      // window receives its removal record.
      if (node.ownerDocument === doc || !windows.has(node.ownerDocument)) node.removeAttribute(drawerState);
    }
  }
  function backdrop() {
    for (const [workspace, drawers] of byWorkspace) {
      const libraryShown = drawers.some(drawer => drawer.getAttribute(drawerState)?.includes('library')
        && !drawer.getAttribute('style')?.includes('display: none'));
      const inspector = drawers.some(drawer => drawer.getAttribute(drawerState) === 'dashboard');
      const states = [];
      if (libraryShown) states.push('visible');
      if (inspector) states.push('dashboard');
      mark(workspace, states);
    }
  }
  function sync() {
    observer.disconnect();
    const stale = new Set(marked);
    byWorkspace.clear();
    for (const workspace of Array.from(doc.getElementsByClassName('workspace'))) {
      observer.observe(workspace, { childList: true });
    }
    for (const drawer of Array.from(doc.getElementsByClassName('workspace-drawer'))) {
      const left = drawer.classList.contains('mod-left');
      if (!left && !drawer.classList.contains('mod-right')) continue;
      const workspace = drawer.closest('.workspace');
      if (workspace) {
        const drawers = byWorkspace.get(workspace) ?? [];
        drawers.push(drawer);
        byWorkspace.set(workspace, drawers);
        stale.delete(workspace);
      }
      const flags = new Set<string>();
      // Stop at the leaf boundary. Neither editor text, a file explorer
      // tree, nor the Library's sheet rows are observation targets.
      function visit(node: Element, tab?: Set<string>): void {
        const classes = node.classList;
        if (classes.contains('workspace-drawer-header')) {
          if (left) {
            observer.observe(node, { childList: true, subtree: true, attributeFilter: ['class'] });
            mark(node, node.querySelector('.mod-settings') ? ['settings'] : []);
            stale.delete(node);
          }
          return;
        }
        if (classes.contains('workspace-leaf-content')) {
          observer.observe(node, { childList: true, attributeFilter: ['data-type'] });
          if (!tab) return;
          if (left && node.getAttribute('data-type') !== library) flags.add('foreign');
          for (const child of Array.from(node.children)) {
            if (left && child.classList.contains(library)) {
              tab.add('library');
              flags.add('library');
              if (child.classList.contains('ms-ios-library')) tab.add('ios');
              if (child.querySelector('.ms-phone-screen, .ms-library-shell.is-project, .ms-phone-library-tools, .ms-phone-list-more')) flags.add('toolbar');
            }
            if (!left && child.classList.contains(dashboard)) flags.add('dashboard');
          }
          return;
        }
        if (node !== drawer && !node.matches('.workspace-drawer-inner, .workspace-drawer-tab-container, .workspace-drawer-tab-container > *, .workspace-drawer-active-tab-container, .workspace-drawer-active-tab-content, .workspace-leaf')) return;
        observer.observe(node, { childList: true, attributeFilter: node === drawer && left ? ['class', 'style'] : ['class'] });
        const active = classes.contains(activeTab) ? new Set<string>() : undefined;
        for (const child of Array.from(node.children)) visit(child, active ?? tab);
        if (active) {
          mark(node, Array.from(active));
          stale.delete(node);
        }
      }
      visit(drawer);
      mark(drawer, Array.from(flags));
      stale.delete(drawer);
    }
    backdrop();
    for (const node of stale) mark(node, []);
  }
  return {
    users: 0,
    sync,
    stop() {
      observer.disconnect();
      for (const node of marked) mark(node, []);
    },
  };
}

const windows = new WeakMap<Document, ReturnType<typeof trackDrawers>>();

export function syncPhoneDrawers(doc: Document): void {
  windows.get(doc)?.sync();
}

export function observePhoneDrawers(doc: Document): () => void {
  const Observer = doc?.defaultView?.MutationObserver;
  if (!Observer) return () => {};
  const state = windows.get(doc) ?? trackDrawers(doc, Observer);
  windows.set(doc, state);
  state.users++;
  state.sync();
  return () => {
    if (--state.users) return;
    windows.delete(doc);
    state.stop();
  };
}
