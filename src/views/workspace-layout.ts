// Project native pane membership onto the chrome that actually owns it.
// Observe only the workspace frame, down to the content boundary. Typing,
// scrolling, moving a caret and rendering rows must never rescan the layout.
const key = 'data-ms-layout';
const members = ['ms-writing-leaf', 'ms-native-document-leaf', 'ms-library-tabs',
  'ms-sheet-list-tabs', 'manuscript-studio-document-tabs', 'view-content',
  'manuscript-studio-library', 'manuscript-studio-sheet-list', 'ms-dashboard-view', 'ms-reveal-library'];

const frame = '.workspace-split, .workspace-tabs, .workspace-tab-container, .workspace-leaf-container, '
  + '.workspace-leaf, .workspace-leaf-content, .workspace-drawer, .workspace-drawer-inner, '
  + '.workspace-drawer-tab-container, .workspace-drawer-active-tab-container, .workspace-drawer-active-tab-content';
const structural = frame + ', .workspace-leaf-resize-handle, .view-content';
const owners = new WeakMap<Element, Document>();
const layouts = new WeakMap<Document, () => void>();

export function syncWorkspaceLayout(doc: Document): void {
  layouts.get(doc)?.();
}

export function observeWorkspaceLayout(doc: Document): () => void {
  const Observer = doc?.defaultView?.MutationObserver;
  if (!Observer || !doc.body) return () => {};
  const marked = new Set<Element>();
  const observer = new Observer(records => {
    if (records.some(record => {
      if (record.type === 'childList') {
        const relevant = (node: Node) => node.nodeType === 1 && (node as Element).matches(structural);
        return Array.from(record.addedNodes).some(relevant) || Array.from(record.removedNodes).some(relevant);
      }
      const before = record.oldValue?.split(/\s+/) ?? [];
      const current = (record.target as Element).classList;
      return members.some(name => current.contains(name) !== before.includes(name));
    })) sync();
  });
  const children = {childList: true};
  const classes = {attributeFilter:['class'], attributeOldValue:true};
  function clear(node: Element) {
    // The new pop-out may already have taken ownership of a moved tab.
    if (owners.get(node) !== doc) return;
    owners.delete(node);
    node.removeAttribute(key);
  }
  function sync() {
    observer.disconnect();
    const state = new Map<Element, Set<string>>();
    function tag(node: Element | null, ...roles: string[]) {
      if (!node) return;
      const flags = state.get(node) ?? new Set<string>();
      for (const role of roles) flags.add(role);
      state.set(node, flags);
    }
    function pane(node: Element) {
      const tabs = node.closest('.workspace-tabs');
      const leaf = node.closest('.workspace-leaf');
      const writing = node.classList.contains('ms-writing-leaf');
      const native = node.classList.contains('ms-native-document-leaf');
      if (native) {
        tag(tabs, 'native');
        if (node.parentElement === leaf && leaf?.parentElement?.matches('.workspace-tab-container')
          && leaf.parentElement.parentElement === tabs) tag(tabs, 'tab-container', 'direct');
      }
      if (writing) {
        tag(tabs, 'writing');
        if (tabs && node.closest('.workspace-leaf-container')?.parentElement === tabs) tag(tabs, 'leaf-container');
      }
      let themed = writing;
      for (const view of Array.from(node.children)) {
        if (!view.matches('.view-content, .manuscript-studio-library, .ms-dashboard-view')) continue;
        observer.observe(view, classes);
        const library = view.classList.contains('manuscript-studio-library');
        const sheets = view.classList.contains('manuscript-studio-sheet-list');
        const dashboard = view.classList.contains('ms-dashboard-view');
        if (library || sheets) tag(tabs, 'collection');
        if (library && !sheets) {
          tag(doc.body, 'collection', 'library');
          tag(tabs, 'library');
        }
        if (sheets) tag(tabs, 'sheets');
        if (dashboard) {
          tag(tabs, 'dashboard');
          for (let p = node.parentElement; p; p = p.parentElement) {
            if (p.classList.contains('workspace-split')) tag(p, 'dashboard');
          }
        }
        if (!view.classList.contains('view-content')) continue;
        if (library || dashboard) tag(tabs, 'auxiliary', 'view');
        if (library) tag(leaf, 'auxiliary', 'view', 'collection');
        if (dashboard) tag(node, 'view', 'dashboard');
        if (sheets) {
          tag(leaf, 'view', 'sheets');
          tag(node, 'view', 'sheets');
          if (view.classList.contains('ms-reveal-library')) tag(tabs, 'reveal');
        }
        themed ||= library || dashboard;
      }
      if (themed) {
        for (let p = node.parentElement; p; p = p.parentElement) {
          if (p.matches('.workspace-split, .workspace-tabs, .workspace-tab-container')) tag(p, 'themed');
        }
      }
    }
    function visit(node: Element) {
      const tabs = node.classList.contains('workspace-tabs');
      const host = node.classList.contains('workspace-leaf-content');
      observer.observe(node, (tabs || host) ? {...classes, ...children} : children);
      if (host) return pane(node);
      if (tabs) {
        const library = node.classList.contains('ms-library-tabs');
        const sheets = node.classList.contains('ms-sheet-list-tabs');
        if (library) tag(doc.body, 'library-tabs');
        if (library || sheets) {
          const role = library ? 'library-tabs' : 'sheet-tabs';
          tag(node.parentElement, 'pane-parent', role);
          if (library && sheets) tag(node.parentElement, 'sheet-tabs');
          if (node.previousElementSibling?.matches('.workspace-leaf-resize-handle')) {
            tag(node.previousElementSibling, 'before-pane', role);
            if (library && sheets) tag(node.previousElementSibling, 'sheet-tabs');
          }
        }
      }
      let documentAfter = false;
      for (const child of Array.from(node.children).reverse()) {
        if (!child.matches(frame)) continue;
        visit(child);
        if (documentAfter && state.get(child)?.has('sheets')) tag(child, 'before-document');
        documentAfter ||= child.classList.contains('manuscript-studio-document-tabs');
      }
    }
    for (const root of Array.from(doc.getElementsByClassName('workspace'))) visit(root);
    for (const node of marked) if (!state.has(node)) clear(node);
    marked.clear();
    for (const [node, flags] of state) {
      const value = Array.from(flags).join(' ');
      if (node.getAttribute(key) !== value) node.setAttribute(key, value);
      owners.set(node, doc);
      marked.add(node);
    }
  }
  layouts.set(doc, sync);
  sync();
  return () => {
    observer.disconnect();
    layouts.delete(doc);
    marked.forEach(clear);
    marked.clear();
  };
}

// Obsidian can hide its find bar without removing it. The existing search
// listener already detects insertions and removals, so only track bar classes.
export function markFindState(host: Element, bar: Element | null) {
  host.classList?.toggle('ms-find-mounted', !!bar);
  host.classList?.toggle('ms-find-visible', !!bar && !bar.classList?.contains('is-hidden'));
}

export function observeFindState(doc: Document) {
  const hosts = new Set<Element>();
  const observer = new MutationObserver(records => {
    if (records.some(record => {
      const before = record.oldValue?.split(/\s+/) ?? [];
      const classes = (record.target as Element).classList;
      return ['is-hidden', 'document-search-container'].some(name => classes.contains(name) !== before.includes(name));
    })) sync();
  });
  function dispose() {
    observer.disconnect();
    for (const host of hosts) if (host.ownerDocument === doc) markFindState(host, null);
    hosts.clear();
  }
  function sync() {
    observer.disconnect();
    const next = new Map<Element, Element>();
    for (const bar of Array.from(doc.getElementsByClassName('document-search-container'))) {
      const host = bar.closest('.workspace-leaf-content');
      if (!host) continue;
      if (!next.has(host) || !bar.classList.contains('is-hidden')) next.set(host, bar);
      observer.observe(bar, {attributeFilter:['class'], attributeOldValue:true});
    }
    for (const host of hosts) if (!next.has(host) && host.ownerDocument === doc) markFindState(host, null);
    hosts.clear();
    for (const [host, bar] of next) {
      markFindState(host, bar);
      hosts.add(host);
    }
  }
  sync();
  return {sync,dispose};
}
