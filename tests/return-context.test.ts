import { afterEach, expect, it, vi } from 'vitest';
import { MockElement, Platform, TFile, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { ProjectModeController } from '../src/project-mode';
import { WriterLibraryView } from '../src/views/library-view';
import { rememberListTop } from '../src/views/sheet-list-view';
import { VIEW_TYPE_WRITER_LIBRARY } from '../src/constants';

afterEach(() => {
  Reflect.deleteProperty(Platform, 'isPhone');
  vi.unstubAllGlobals();
});

it.each([true, false])('returns to the same global result, filters and query after leaving its Project (phone %s)', async phone => {
  Object.assign(Platform, { isPhone: phone });
  vi.stubGlobal('document', { body: new MockElement() });
  const root = 'Writing/Book';
  const file = new TFile(root + '/Chapter/A.md');
  const workspace = {
    getActiveFile: () => file,
    getLeavesOfType: (type: string) => type === VIEW_TYPE_WRITER_LIBRARY ? [{ view }] : [],
  };
  const plugin = new Plugin({ workspace } as never) as any;
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin) as any;
  const mode = new ProjectModeController(plugin);
  Object.assign(plugin, {
    projectMode: mode, showManuscriptOnPhone: vi.fn(), exitFocusMode: vi.fn(),
    syncWritingLeafClasses: vi.fn(), activateProjectNavigator: vi.fn(async () => view),
    openFile: vi.fn(async () => {
      Object.assign(mode, { activeProjectRoot: root });
      view.syncProjectSession(root);
      Object.assign(view, { selectedGroupPath: root, searchTerm: '', searchVisible: false,
        filter: 'all', activeSheetPath: null, keywordFilter: null });
    }),
  });
  view.showNotes = vi.fn();
  view.activateVisibleDocument = (path: string) => { view.activeSheetPath = path; };
  view.noteProjectOwners.set(file.path, { rootPath: root });
  const original = { selectedGroupPath: 'Notes', searchTerm: '星际', searchVisible: true, filter: 'favorite',
    keywordFilter: '片段', mobilePane: 'sheets', phoneSearchOrigin: phone ? 'notes' : null };
  Object.assign(view, original);
  view.openVisibleDocument(file);
  expect(mode.isActive()).toBe(true);
  expect(view.selectedGroupPath).toBe(root);
  await mode.exit();
  expect(plugin.activateProjectNavigator).toHaveBeenCalledOnce();
  expect(view.showNotes).not.toHaveBeenCalled();
  expect(view).toMatchObject({ ...original, activeSheetPath: file.path, restoreSearchFocus: false });
  expect(view.resumeLibrary(root)).toBe(false);
});

it('does not replay a search from a different Project or after a fresh Library open', async () => {
  const view = new WriterLibraryView(new WorkspaceLeaf(), {
    settings: { notesFolder: 'Notes' }, notesRepository: { listExternalRoots: () => [] },
  } as never) as any;
  view.refresh = vi.fn();
  view.rememberLibrary('A');
  expect(view.resumeLibrary('B')).toBe(false);
  view.rememberLibrary('A');
  await view.showHome();
  expect(view.resumeLibrary('A')).toBe(false);
});

it.each([true, false])('restores local pre-search scroll and keeps result lists independent (phone %s)', phone => {
  Object.assign(Platform, { isPhone: phone });
  const view = new WriterLibraryView(new WorkspaceLeaf(), {} as never) as any;
  const host = new MockElement();
  const section = host.createDiv({ cls: 'ms-sheets' });
  section.dataset.msListKey = 'notes:A:browse';
  let current = Object.assign(section.createDiv({ cls: 'ms-sheet-list' }), { scrollTop: 655 });
  const render = (key: string) => {
    const staging = new MockElement();
    const next = staging.createDiv({ cls: 'ms-sheets' });
    next.dataset.msListKey = key;
    next.createDiv({ cls: 'ms-sheet-list' });
    Object.assign(current, { replaceWith: (fresh: typeof current) => {
      section.children = [fresh];
      current = fresh;
    } });
    view.commitLocalSheetRender(host, staging);
    return current.scrollTop;
  };
  expect(render('notes:A:search:星')).toBe(0);
  current.scrollTop = 170;
  expect(render('notes:A:search:星际')).toBe(0);
  expect(render('notes:A:search:星')).toBe(170);
  expect(render('notes:A:browse')).toBe(655);
});

it('bounds navigation history and discards invalid scroll measurements', () => {
  const positions = new Map<string, number>();
  for (let i = 0; i < 40; i++) rememberListTop(positions, String(i), { scrollTop: i } as never);
  expect(positions.size).toBe(32);
  expect(positions.has('0')).toBe(false);
  rememberListTop(positions, '39', { scrollTop: NaN } as never);
  expect(positions.get('39')).toBe(39);
});

it('does not re-close a phone drawer after Back interrupts a slow sheet open', async () => {
  Object.assign(Platform, { isPhone: true });
  const frames: Function[] = [];
  vi.stubGlobal('window', { requestAnimationFrame: (cb: Function) => frames.push(cb) });
  const split = { collapsed: false, collapse: vi.fn() };
  const plugin = new Plugin({ workspace: { leftSplit: split } } as never) as any;
  let finish!: () => void;
  plugin.openFile = () => new Promise<void>(resolve => { finish = resolve; });
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin) as any;
  view.activateVisibleDocument = vi.fn();
  view.openVisibleDocument(new TFile('Notes/A.md'));
  expect(split.collapse).toHaveBeenCalledOnce();
  plugin.phoneInteraction++;
  finish();
  await Promise.resolve();
  for (const cb of frames) cb();
  expect(split.collapse).toHaveBeenCalledOnce();
});

it('a hidden drawer refresh cannot erase the saved scroll or override a newer list', () => {
  const positions = new Map([['A', 520]]);
  const first = { clientHeight: 0, scrollHeight: 0, scrollTop: 0 };
  const second = { ...first };
  rememberListTop(positions, 'A', first as never);
  expect(positions.get('A')).toBe(520);
  const ready: Function[] = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: Function) { ready.push(cb); }
    disconnect() {}
    observe() {}
  });
  const view = new WriterLibraryView(new WorkspaceLeaf(), {} as never) as any;
  view.restorePhoneScroll(first, 520);
  view.restorePhoneScroll(second, 280);
  first.clientHeight = second.clientHeight = 560;
  for (const callback of ready) callback();
  expect(first.scrollTop).toBe(0);
  expect(second.scrollTop).toBe(280);
});

it('only briefly marks the same sheet after the phone list actually leaves and returns', () => {
  const callbacks: Function[] = [];
  vi.stubGlobal('IntersectionObserver',class {
    constructor(fn:Function) { callbacks.push(fn); }
    observe() {}
    disconnect() {}
  });
  let clear!: Function;
  vi.stubGlobal('window',{setTimeout:(fn:Function)=>{clear=fn;}});
  const view = new WriterLibraryView(new WorkspaceLeaf(), {} as never) as any;
  view.isPhoneLayout = () => true;
  view.closed = false;
  const row = new MockElement();
  row.dataset.sheetPath='Notes/A.md';
  const list = view.contentEl.createDiv({cls:'ms-sheet-list'});
  view.rowIndexes.set(list,{selected:row});
  view.watchPhoneReturn('Notes/A.md');
  callbacks[0]!([{isIntersecting:true}]);
  expect(row.hasClass('ms-phone-returned')).toBe(false);
  callbacks[0]!([{isIntersecting:false},{isIntersecting:true}]);
  expect(row.hasClass('ms-phone-returned')).toBe(true);
  clear();
  expect(row.hasClass('ms-phone-returned')).toBe(false);
  view.watchPhoneReturn('Notes/B.md');
  callbacks[1]!([{isIntersecting:false},{isIntersecting:true}]);
  expect(row.hasClass('ms-phone-returned')).toBe(false);
});
