import { getActiveViewOfType } from './mocks/obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockElement, Platform, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { WriterSheetListView } from '../src/views/sheet-list-view';
import { WriterLibraryView } from '../src/views/library-view';
import { VIEW_TYPE_WRITER_DASHBOARD } from '../src/views/dashboard-view';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Platform, 'isPhone');
});

function workspaceHarness() {
  const store = new Map();
  const editor = {};
  const leaf = { setViewState: vi.fn(async () => {}) };
  const workspace = {
    getActiveViewOfType, activeLeaf: editor,
    rightSplit: { expand: vi.fn(), collapse: vi.fn(), collapsed: true },
    getLeavesOfType: vi.fn(() => [] as unknown[]),
    getRightLeaf: vi.fn(() => leaf),
    onLayoutReady: (fn: () => void) => fn(),
    revealLeaf: vi.fn(async () => { workspace.activeLeaf = leaf; }),
    setActiveLeaf: vi.fn((other) => { workspace.activeLeaf = other; }),
  };
  const plugin = new Plugin({ workspace, loadLocalStorage: store.get.bind(store),
    saveLocalStorage: store.set.bind(store) } as never, {} as never) as any;
  const view = { fitInitialSplit: vi.fn(), containerEl: { isConnected: true } };
  Object.assign(plugin, { sheetListView: view, syncDashboardSource: vi.fn(),
    syncWritingLeafClasses: vi.fn(), refreshDashboards: vi.fn(), refreshLibraryViews: vi.fn() });
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout, requestAnimationFrame: (fn: Function) => fn() });
  return { plugin, workspace, leaf, view, editor, store };
}

describe('desktop workbench', () => {
  it('opens the right Inspector once without taking editor focus, even on simultaneous mounts', async () => {
    const { plugin, workspace, view, leaf, editor } = workspaceHarness();
    plugin.attachSheetListView(view);
    await plugin.openInitialInspector(view);
    await vi.runAllTimersAsync();
    expect(view.fitInitialSplit).toHaveBeenCalledOnce();
    expect(leaf.setViewState).toHaveBeenCalledWith({ type: VIEW_TYPE_WRITER_DASHBOARD, active: false });
    expect(workspace.activeLeaf).toBe(editor);
    plugin.closeDashboard();
    await plugin.openInitialInspector(view);
    expect(workspace.rightSplit.expand).toHaveBeenCalledOnce();
    expect(workspace.revealLeaf).toHaveBeenCalledOnce();
  });

  it('reuses an existing inspector and never toggles it shut on launch', async () => {
    const { plugin, workspace, view, leaf } = workspaceHarness();
    workspace.getLeavesOfType.mockReturnValue([leaf]);
    await plugin.openInitialInspector(view);
    expect(workspace.getRightLeaf).not.toHaveBeenCalled();
    expect(workspace.revealLeaf).toHaveBeenCalledWith(leaf);
    expect(workspace.rightSplit.collapse).not.toHaveBeenCalled();
  });

  it('leaves phone layout alone', () => {
    const { plugin, workspace, view } = workspaceHarness();
    Object.assign(Platform, { isPhone: true });
    plugin.attachSheetListView(view);
    expect(view.fitInitialSplit).not.toHaveBeenCalled();
    expect(workspace.getRightLeaf).not.toHaveBeenCalled();
  });

  it('only adjusts an even two-pane split and keeps the splitter adjustable', () => {
    const view = new WriterSheetListView(new WorkspaceLeaf(), {} as never);
    class Pane {
      style = { flexGrow: '' };
      constructor(public width: number) {}
      getBoundingClientRect() { return { width: this.width }; }
      matches() { return true; }
      closest() { return null; }
      parentElement: any;
    }
    const list = new Pane(600);
    const editor = new Pane(600);
    list.parentElement = { children: [list, editor], matches: () => true };
    Object.assign(view.containerEl, { closest: () => list });
    vi.stubGlobal('HTMLElement', Pane);
    vi.stubGlobal('getComputedStyle', () => ({ flexGrow: '1' }));
    view.fitInitialSplit();
    expect(Number(list.style.flexGrow)).toBeCloseTo(288 / 912);
    list.width = 350;
    list.style.flexGrow = '0.6';
    view.fitInitialSplit();
    expect(list.style.flexGrow).toBe('0.6');
    list.width = 600;
    list.parentElement.children.push(new Pane(600));
    view.fitInitialSplit();
    expect(list.style.flexGrow).toBe('0.6');
  });
});

it('coalesces sync refreshes without jumping to an unrelated active sheet', () => {
  const { plugin, workspace, leaf } = workspaceHarness();
  workspace.getLeavesOfType.mockReturnValue([leaf]);
  for (let i = 0; i < 400; i++) {
    plugin.scheduleInspectorRefresh();
    plugin.scheduleLibraryRefresh();
  }
  vi.advanceTimersByTime(180);
  expect(plugin.refreshDashboards).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1200);
  expect(plugin.refreshLibraryViews).toHaveBeenCalledExactlyOnceWith();
});

it('reuses normalized content across queries and invalidates it on source or scope change', () => {
  const view = new WriterLibraryView(new WorkspaceLeaf(), { settings: {} } as never) as any;
  const sheet = { sourceMarkdown: 'Hello **Ulixes**', keywords: ['Test'] };
  const row = { file: { path: 'a.md' }, title: 'Book', excerpt: 'Excerpt', documentType: 'markdown', sheet };
  const matches = (text: string) => {
    view.searchTerm = text;
    return view.filteredDocuments([row]).length;
  };
  expect(matches('book')).toBe(1);
  expect(view.searchBodies.has(sheet)).toBe(false);
  expect(matches('ulix')).toBe(1);
  const first = view.searchBodies.get(sheet);
  expect(matches('ulixes')).toBe(1);
  expect(view.searchBodies.get(sheet)).toBe(first);
  view.searchScope = 'strong';
  expect(matches('hello')).toBe(0);
  sheet.sourceMarkdown = '**Hello**';
  expect(matches('hello')).toBe(1);
  view.searchScope = 'keywords';
  expect(matches('test')).toBe(1);
  expect(matches('book')).toBe(0);
});

it('does not remember iOS overscroll outside the real Library bounds', () => {
  const view = new WriterLibraryView(new WorkspaceLeaf(), {} as never) as any;
  const shell = new MockElement();
  shell.dataset.scrollScope = '';
  const groups = Object.assign(shell.createDiv({ cls: 'ms-groups' }), { scrollHeight: 1400, clientHeight: 800, scrollTop: -30 });
  view.rememberPhoneScroll(shell);
  expect(view.phoneScroll.get('groups:')).toBe(0);
  groups.scrollTop = 720;
  view.rememberPhoneScroll(shell);
  expect(view.phoneScroll.get('groups:')).toBe(600);
});

describe('Inspector ordering', () => {
  function dock() {
    const { plugin, workspace, leaf } = workspaceHarness();
    const frames: Array<() => void> = [];
    window.requestAnimationFrame = (fn) => frames.push(() => fn(10));
    const split = workspace.rightSplit;
    split.collapse.mockImplementation(() => { split.collapsed = true; });
    split.expand.mockImplementation(() => { split.collapsed = false; });
    workspace.getLeavesOfType.mockReturnValue([leaf]);
    split.collapsed = false;
    return { plugin, workspace, leaf, split, settle: () => frames.splice(0).forEach(fn => fn()) };
  }
  it('honours the latest open in the same frame, including a native expand', async () => {
    const {plugin, split, settle} = dock();
    plugin.closeDashboard();
    await plugin.toggleDashboard();
    settle();
    expect(split.collapsed).toBe(false);
    plugin.closeDashboard();
    split.expand();
    settle();
    expect(split.collapsed).toBe(false);
    expect(split.collapse).toHaveBeenCalledTimes(2);
  });
  it('retries a failed host collapse once and skips redundant full layout passes', () => {
    const { plugin, split, settle } = dock();
    split.collapse.mockImplementationOnce(() => {});
    plugin.closeDashboard();
    settle();
    expect(split.collapsed).toBe(true);
    expect(split.collapse).toHaveBeenCalledTimes(2);
    plugin.syncWritingLeafClasses.mockClear();
    plugin.closeDashboard();
    settle();
    expect(plugin.syncWritingLeafClasses).toHaveBeenCalledTimes(1);
  });
  it('does not finish opening a new leaf after a more recent close', async () => {
    const { plugin, workspace, split, settle } = dock();
    workspace.getLeavesOfType.mockReturnValue([]);
    const opening = plugin.toggleDashboard();
    plugin.closeDashboard();
    await opening;
    settle();
    expect(workspace.revealLeaf).not.toHaveBeenCalled();
    expect(split.collapsed).toBe(true);
  });
  it('never touches a replacement split or an unloaded workspace', () => {
    const {plugin, workspace, split, settle} = dock();
    split.collapse.mockImplementation(() => {});
    plugin.closeDashboard();
    plugin.unloading = true;
    settle();
    expect(split.collapse).toHaveBeenCalledOnce();
    plugin.unloading = false;
    plugin.closeDashboard();
    workspace.rightSplit = { ...split, collapse: vi.fn() };
    settle();
    expect(workspace.rightSplit.collapse).not.toHaveBeenCalled();
  });
});
