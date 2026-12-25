import { Component, View, type Plugin, type Workspace, type WorkspaceLeaf } from 'obsidian';

// Layout, lifecycle and the primary privacy shield belong to the workspace
// root even while the user works in a popout. Embedded previews may omit it.
export function workspaceDocument(workspace?: Workspace): Document {
  return workspace?.rootSplit?.doc ?? document;
}

// The most recent editor can be a different tab when the library has focus.
export function focusedLeaf(workspace: Workspace): WorkspaceLeaf | null {
  if (typeof workspace.getActiveViewOfType === 'function') {
    return workspace.getActiveViewOfType(View)?.leaf ?? null;
  }
  // Older embedders may not expose the view query.
  return workspace.activeLeaf;
}

// Obsidian patches nodes in each realm. Standalone previews can lack that extension.
export function domType<T extends Node>(target: unknown, type: new () => T): target is T {
  if (!target) return false;
  const node = target as Node;
  return typeof node.instanceOf === 'function' ? node.instanceOf(type) : target instanceof type;
}

export function elementTarget(target: EventTarget | null): target is Element {
  return domType(target, Element);
}

// Cover restored windows and windows created later. Several leaves can share
// the same document. Detach as soon as that window goes away.
export function watchPopouts(plugin: Plugin, attach: (doc: Document, scope: Component) => void): void {
  const workspace = plugin.app.workspace;
  const attached = new Map<Document, () => void>();
  const add = (doc?: Document) => {
    if (!doc?.defaultView || doc === workspaceDocument(workspace) || attached.has(doc)) return;
    const scope = new Component();
    scope.load();
    attached.set(doc, () => scope.unload());
    try { attach(doc, scope); }
    catch { remove(doc); }
  };
  const remove = (doc: Document) => {
    const stop = attached.get(doc);
    attached.delete(doc);
    stop?.();
  };
  // A closing window can detach during layout enumeration. Keep listening
  // for the other windows even when a stale leaf or its realm is unusable.
  const safe = (run: () => void) => {
    try { run(); } catch { /* Detached window. */ }
  };
  safe(() => workspace.iterateAllLeaves?.(leaf => safe(() => add(leaf.view?.containerEl?.ownerDocument))));
  plugin.registerEvent(workspace.on('window-open', (_, win) => safe(() => add(win.document))));
  plugin.registerEvent(workspace.on('window-close', (_, win) => safe(() => remove(win.document))));
  plugin.register?.(() => { for (const doc of attached.keys()) safe(() => remove(doc)); });
}

// Staging containers and file pickers must stay detached until their caller
// inserts them. Use the originating window's helper so popouts keep their own
// node prototypes. A detached document may have no window or Obsidian helpers.
export function createDetachedEl<K extends keyof HTMLElementTagNameMap>(
  owner: Document,
  tag: K,
): HTMLElementTagNameMap[K] {
  const view = owner.defaultView;
  if (view && view.document === owner && typeof view.createEl === 'function') {
    const node = view.createEl(tag);
    if (node.ownerDocument === owner) return node;
  }
  return owner.createElement(tag);
}
