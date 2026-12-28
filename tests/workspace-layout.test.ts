import { expect, it, vi } from 'vitest';
import { observeWorkspaceLayout, syncWorkspaceLayout } from '../src/views/workspace-layout';

function frame() {
  const watched = new Set<Node>();
  let notify: MutationCallback;
  class Observer {
    constructor(callback: MutationCallback) { notify = callback; }
    observe(node: Node, options: MutationObserverInit) {
      expect(options.subtree).toBeFalsy();
      watched.add(node);
    }
    disconnect() { watched.clear(); }
  }
  const roots: Element[] = [];
  const doc = {defaultView:{MutationObserver:Observer}, getElementsByClassName:vi.fn(() => roots)} as unknown as Document;
  function node(names: string, parent?: Element): Element {
    const props = new Map<string,string>();
    const classes = new Set(names.split(' '));
    const el = {
      nodeType: 1, parentElement:parent, ownerDocument:doc, children:[] as Element[],
      classList:{contains:(name:string)=>classes.has(name), add:(name:string)=>classes.add(name)},
      matches:(selector:string)=>selector.split(', ').some(s => classes.has(s.slice(1))),
      closest:(selector:string): Element | null => el.matches(selector) ? el : parent?.closest(selector) ?? null,
      getAttribute:(key:string)=>props.get(key) ?? null,
      setAttribute:(key:string,value:string)=>props.set(key,value),
      removeAttribute:(key:string)=>props.delete(key),
    } as unknown as Element;
    if (parent) (parent.children as unknown as Element[]).push(el);
    return el;
  }
  const body = node('body');
  Object.assign(doc,{body});
  const root=node('workspace',body);
  const split=node('workspace-split',root);
  const tabs=node('workspace-tabs ms-library-tabs',split);
  const leaf=node('workspace-leaf',node('workspace-tab-container',tabs));
  const host=node('workspace-leaf-content',leaf);
  const view=node('view-content manuscript-studio-library',host);
  const row=node('ms-sheet-row',view);
  const mount = () => roots.push(root);
  const unmount = () => roots.pop();
  const update = (records: unknown[]) => notify(records as MutationRecord[], {} as MutationObserver);
  return {doc,body,split,tabs,leaf,host,view,row,watched,mount,unmount,update};
}

const flags = (node:Element) => node.getAttribute('data-ms-layout')?.split(' ') ?? [];
it('owns only workspace chrome, even for a window created before its native layout', () => {
  const pane = frame();
  const stop = observeWorkspaceLayout(pane.doc);
  expect(flags(pane.body)).toEqual([]);
  pane.mount();
  syncWorkspaceLayout(pane.doc);
  expect(flags(pane.body)).toContain('library');
  expect(flags(pane.split)).toContain('library-tabs');
  expect(flags(pane.tabs)).toContain('collection');
  expect(pane.watched.has(pane.row)).toBe(false);
  const roots = vi.mocked(pane.doc.getElementsByClassName);
  roots.mockClear();
  pane.update([{type:'childList', target:pane.host, addedNodes:[pane.row], removedNodes:[]}]);
  expect(roots).not.toHaveBeenCalled();
  pane.view.classList.add('manuscript-studio-sheet-list');
  pane.update([{type:'attributes',target:pane.view,oldValue:'view-content manuscript-studio-library'}]);
  expect(flags(pane.body)).not.toContain('library');
  expect(flags(pane.tabs)).toContain('sheets');
  expect(flags(pane.host)).toContain('sheets');
  pane.unmount();
  syncWorkspaceLayout(pane.doc);
  expect(flags(pane.tabs)).toEqual([]);
  stop();
  expect(pane.watched.size).toBe(0);
  expect(flags(pane.body)).toEqual([]);
});
