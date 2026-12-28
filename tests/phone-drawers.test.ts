import { expect, it, vi } from 'vitest';
import { observePhoneDrawers, syncPhoneDrawers, phoneDashboardInner } from '../src/views/phone-drawers';

function host(names: string, ...children: ReturnType<typeof element>[]) {
  return Object.assign(element(names), { children });
}
function element(names: string) {
  const attrs = new Map<string, string>();
  const classes = new Set(names.split(' '));
  return {
    classes, classList: { contains: (name: string) => classes.has(name) },
    children: [] as ReturnType<typeof element>[],
    matches: (selector: string) => [...classes].some(name => selector.includes('.' + name)),
    querySelector: vi.fn((_selector: string) => false),
    getAttribute: (name: string) => attrs.get(name),
    setAttribute: (name: string, value: string) => attrs.set(name, value),
    removeAttribute: (name: string) => attrs.delete(name),
    flags: () => attrs.get('data-ms-drawer')?.split(' ') ?? [],
  };
}

function setup() {
  let notify: (records: {attributeName?: string}[]) => void;
  const observe = vi.fn();
  class Observer {
    constructor(cb: typeof notify) { notify = cb; }
    observe = observe;
    disconnect = vi.fn();
  }
  const workspace = host('workspace');
  const pane = host('view-content manuscript-studio-library ms-ios-library');
  const leaf = host('workspace-leaf-content', pane);
  leaf.setAttribute('data-type', 'manuscript-studio-library');
  const tab = host('workspace-drawer-active-tab-container', host('workspace-leaf', leaf));
  const header = host('workspace-drawer-header');
  header.querySelector.mockImplementation(selector => selector === '.mod-settings');
  const left = Object.assign(host('workspace-drawer mod-left', header, tab), { closest: () => workspace });
  const rightLeaf = host('workspace-leaf-content');
  const right = Object.assign(host('workspace-drawer mod-right', host('workspace-drawer-active-tab-container', rightLeaf)), { closest: () => workspace });
  const doc = {
    defaultView: { MutationObserver: Observer },
    getElementsByClassName: (name: string) => name === 'workspace' ? [workspace] : [left, right],
  } as unknown as Document;
  return { doc, workspace, left, right, header, tab, leaf, pane, rightLeaf, observe,
    change: (attributeName?: string) => notify([{ attributeName }]) };
}

it('tracks the live tab during Library, Explorer, empty and mixed handoffs', () => {
  const { doc, workspace, left, tab, leaf, pane, header, observe, change } = setup();
  const stop = observePhoneDrawers(doc);
  expect(left.flags()).toEqual(['library']);
  expect(header.flags()).toEqual(['settings']);
  expect(tab.flags()).toEqual(['library', 'ios']);
  expect(workspace.flags()).toEqual(['visible']);
  expect(observe.mock.calls.some(([target]) => target === pane)).toBe(false);
  pane.querySelector.mockReturnValue(true);
  syncPhoneDrawers(doc);
  expect(left.flags()).toContain('toolbar');
  leaf.setAttribute('data-type', 'file-explorer');
  change('data-type');
  expect(left.flags()).toContain('foreign');
  leaf.children = [host('view-content')];
  change();
  expect(left.flags()).toEqual(['foreign']);
  expect(tab.flags()).toEqual([]);
  expect(workspace.flags()).toEqual([]);
  tab.children = [];
  change();
  expect(left.flags()).toEqual([]);
  stop();
  expect(header.flags()).toEqual([]);
});

it('rechecks only the backdrop while panning and keeps the Inspector dimming independent', () => {
  const { doc, workspace, left, right, rightLeaf, pane, change } = setup();
  const stopMain = observePhoneDrawers(doc);
  const stopView = observePhoneDrawers(doc);
  pane.querySelector.mockClear();
  left.setAttribute('style', 'display: none');
  change('style');
  expect(workspace.flags()).toEqual([]);
  expect(pane.querySelector).not.toHaveBeenCalled();
  rightLeaf.children = [host('view-content ms-dashboard-view')];
  change();
  expect(right.flags()).toEqual(['dashboard']);
  stopView();
  expect(workspace.flags()).toEqual(['dashboard']);
  left.removeAttribute('style');
  change('style');
  expect(workspace.flags()).toEqual(['visible', 'dashboard']);
  stopMain();
  expect([workspace, left, right].every(node => !node.flags().length)).toBe(true);
});

it('resolves the active dashboard drawer without matching a modal or another tab', () => {
  const inner = {};
  const drawer = { querySelector: vi.fn(() => inner) };
  const pane = { closest: vi.fn(() => drawer) };
  const querySelector = vi.fn(() => pane as typeof pane | null);
  const doc = { querySelector } as unknown as Document;
  expect(phoneDashboardInner(doc)).toBe(inner);
  expect(querySelector).toHaveBeenCalledWith('.workspace-drawer.mod-right .workspace-drawer-active-tab-container .ms-dashboard-view');
  expect(pane.closest).toHaveBeenCalledWith('.workspace-drawer.mod-right');
  expect(drawer.querySelector).toHaveBeenCalledWith('.workspace-drawer-inner');
  querySelector.mockReturnValue(null);
  expect(phoneDashboardInner(doc)).toBeNull();
});
