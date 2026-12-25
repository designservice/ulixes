import { afterEach, expect, it, vi } from 'vitest';
import { Menu, MockElement, WorkspaceLeaf, TFile } from 'obsidian';
import { WriterLibraryView } from '../src/views/library-view';
import { WriterSheetListView } from '../src/views/sheet-list-view';

afterEach(() => vi.unstubAllGlobals());

function library() {
  const plugin = {
    settings: { notesFolder: 'Notes' }, notesRepository: { trashPath: 'Trash' },
    saveSettings: vi.fn(), t: (_zh: string, en: string) => en,
  };
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin as never) as any;
  view.refresh = vi.fn();
  return { plugin, view };
}

it('ignores a queued folder reveal after a new selection or list replacement', () => {
  const { view } = library();
  let frame!: () => void;
  vi.stubGlobal('window', { requestAnimationFrame: (cb: () => void) => { frame = cb; return 1; } });
  const row = { scrollIntoView: vi.fn() };
  const list = { isConnected: true, contains: () => true, querySelector: () => row };
  view.activeSheetPath = 'A';
  view.revealActiveRow(list);
  view.activeSheetPath = 'B';
  frame();
  view.revealActiveRow(list);
  list.isConnected = false;
  frame();
  expect(row.scrollIntoView).not.toHaveBeenCalled();
  list.isConnected = true;
  view.revealActiveRow(list);
  frame();
  expect(row.scrollIntoView).toHaveBeenCalledOnce();
});

it('closing the filter removes the old keyword before group navigation', () => {
  const { view } = library();
  Object.assign(view, { searchVisible: true, keywordStripVisible: true, keywordFilter: 'A', searchTerm: 'title' });
  view.toggleSheetSearch();
  expect(view).toMatchObject({ searchVisible: false, keywordFilter: null, keywordStripVisible: false, searchTerm: '' });
  expect(view.refresh).toHaveBeenCalledOnce();
});

it('disables both drag and persistence in All even with siblings from a manual group', async () => {
  const { plugin, view } = library();
  const docs = ['a', 'b'].map(name => ({ groupPath: 'Notes/A', file: new TFile('Notes/A/' + name + '.md') }));
  view.selectedGroupPath = 'Notes';
  view.currentVisibleDocuments = docs;
  expect(view.canReorderNoteDocument(docs[0], docs)).toBe(false);
  await view.moveNotesDocument(docs[0]!.file.path, docs[1]!.file.path, true);
  expect(plugin.saveSettings).not.toHaveBeenCalled();
  view.selectedGroupPath = 'Notes/A';
  expect(view.canReorderNoteDocument(docs[0], docs)).toBe(true);
  view.keywordFilter = 'example';
  expect(view.canReorderNoteDocument(docs[0], docs)).toBe(false);
});

it.each([[0, 1, 39, 1], [0, 2, 39, 2], [2, 0, 1, 0], [2, 0, 39, 1]])(
  'uses the indicated gap when moving %i onto %i at y=%i', (from, to, clientY, destination) => {
    const { view } = library();
    view.moveSheet = vi.fn();
    const sheets = ['a', 'b', 'c'].map(id => ({ id }));
    const row = Object.assign(new MockElement(), { getBoundingClientRect: () => ({ top: 0, height: 40 }) });
    const handle = new MockElement();
    view.bindDrag(row, handle, sheets, sheets[to]);
    view.draggedId = sheets[from]!.id;
    row.listeners.get('drop')![0]!({ preventDefault: vi.fn(), clientY });
    expect(view.moveSheet).toHaveBeenCalledWith(sheets, sheets[from], destination);
  },
);

it('restores the inner list scroll only for the same query and same owner', () => {
  const view = new WriterSheetListView(new WorkspaceLeaf(), {} as never) as any;
  const root = view.contentEl;
  Object.assign(root, {
    ownerDocument: { activeElement: null, createElement: () => new MockElement() },
    replaceChildren: (host: MockElement) => { root.children = [host]; },
  });
  view.promoteHeadingActionsToToolbar = vi.fn();
  const owner = {};
  function render(query: string) {
    view.renderFrom(owner, 'Notes', (host: MockElement) => {
      const section = host.createDiv({ cls: 'ms-sheets' });
      section.dataset.msListKey = query;
      Object.assign(section.createDiv({ cls: 'ms-sheet-list' }), { scrollTop: 0 });
    }, { navigationCollapsed: false, revealNavigation: vi.fn() });
    return root.querySelector('.ms-sheet-list');
  }
  render('a').scrollTop = 1540;
  expect(render('a').scrollTop).toBe(1540);
  expect(render('b').scrollTop).toBe(0);
  render('b').scrollTop = 45;
  expect(render('a').scrollTop).toBe(1540);
  expect(render('b').scrollTop).toBe(45);
});

it('does not filter on incomplete IME input', () => {
  const { view } = library();
  const root = new MockElement();
  const timers = vi.fn();
  vi.stubGlobal('window', { setTimeout: timers, clearTimeout: vi.fn() });
  view.renderSearchAndFilters(root, vi.fn(), []);
  const input = root.querySelector('.ms-library-search')!.children.find(el => el.tagName === 'input')!;
  input.trigger('compositionstart');
  Object.assign(input, { value: 'yu' });
  input.trigger('input');
  expect(timers).not.toHaveBeenCalled();
  Object.assign(input, { value: '雨' });
  input.trigger('compositionend');
  expect(view.searchTerm).toBe('雨');
  expect(timers).toHaveBeenCalledOnce();
});

it('updates just the previous and next selection, and never reuses rows across list replacement', () => {
  const {view} = library();
  const makeList = () => {
    const rows = ['a','b','c'].map(sheetPath => ({
      dataset:{sheetPath}, toggleClass:vi.fn(), setAttribute:vi.fn(), removeAttribute:vi.fn(),
      scrollIntoView:vi.fn(),
    }));
    return {rows, querySelectorAll:vi.fn(()=>rows), contains:(row:typeof rows[number])=>rows.includes(row)};
  };
  let list = makeList();
  view.sheetContentRoot = () => ({querySelector:()=>list, querySelectorAll:vi.fn()});
  view.moveVisibleSelection('a');
  view.moveVisibleSelection('b');
  view.moveVisibleSelection('b');
  expect(list.querySelectorAll).toHaveBeenCalledOnce();
  expect(list.rows[1]!.scrollIntoView).not.toHaveBeenCalled();
  view.activateVisibleDocument('b');
  expect(list.rows[1]!.scrollIntoView).not.toHaveBeenCalled();
  expect(list.rows[0]!.toggleClass).toHaveBeenLastCalledWith('is-active',false);
  expect(list.rows[2]!.toggleClass).toHaveBeenCalledOnce();
  list.rows.pop();
  expect(view.moveVisibleSelection('c')).toBe(false);
  list = makeList();
  expect(view.moveVisibleSelection('c')).toBe(true);
  expect(list.rows[2]!.toggleClass).toHaveBeenCalledWith('is-active',true);
});

it('keeps an empty folder distinct from an empty query on either side of the library', () => {
  const {view} = library();
  expect(view.emptyListMessage()).toBe('No Sheets');
  view.searchTerm = 'absent';
  expect(view.emptyListMessage()).toBe('No Matches Found');
  view.renderedProjectRoot = 'Projects/Book';
  expect(view.emptyListMessage()).toBe('No Matches Found');
  view.searchTerm = '';
  expect(view.emptyListMessage()).toBe('No Sheets');
});

it('retains the desktop excerpt even when a mixed-script title exceeds 44 units', () => {
  const { view } = library();
  const host = new MockElement();
  view.renderSheetLead(host, {
    file: new TFile('Notes/A.md'), documentType: 'markdown', title: '很长的标题'.repeat(9),
    excerpt: 'Full preview', sheet: {hasExplicitTitle: true},
  });
  const space = host.querySelector('.ms-sheet-preview-space');
  expect(space?.querySelector('.ms-sheet-preview')?.textContent).toBe('Full preview');
});

it('gives All a date and project context without taking lines from ordinary groups', () => {
  const { view } = library();
  const file = new TFile('Projects/Book/A.md');
  file.stat.mtime = Date.UTC(2026, 11, 18);
  view.selectedGroupPath = 'Notes';
  view.noteProjectOwners.set(file.path, {name: 'Book'});
  const host = new MockElement();
  view.renderSheetStamp(host, file);
  expect(host.children).toHaveLength(0);
  view.renderSheetStamp(host, file, true);
  expect(host.children[0]?.textContent).toMatch(/ · Book$/);
});

it('changes the desktop date through the toolbar without changing sort or project context', () => {
  const {view, plugin} = library();
  const file = new TFile('Projects/Book/A.md');
  view.selectedGroupPath = 'Projects/Book';
  view.noteProjectOwners.set(file.path, {name:'Book'});
  view.currentSheetRerender = vi.fn();
  let menu: Menu;
  view.showMenu = (shown: Menu) => { menu = shown; };
  const select = (label:string) => {
    const item = menu.items.find(entry => entry !== 'separator' && entry.title === label);
    if (!item || item === 'separator') throw new Error(label);
    item.clickHandler?.();
  };
  const stamp = () => {
    const host = new MockElement();
    view.renderSheetStamp(host, file);
    return host.children[0]?.textContent;
  };
  const apply = (label:string) => {
    view.showNotesSortMenu(new MockElement());
    select('Show Dates');
    select(label);
  };
  apply('Created');
  expect(stamp()).toMatch(/^Created: .* · Book$/);
  apply('Modified');
  expect(stamp()).toBe(view.stampFormatter.format(file.stat.mtime) + ' · Book');
  apply('Hidden');
  expect(stamp()).toBeUndefined();
  apply('Default (All only)');
  expect(stamp()).toBeUndefined();
  expect(view.currentSheetRerender).toHaveBeenCalledTimes(4);
  expect(plugin.saveSettings).not.toHaveBeenCalled();
});

it('holds the inspector position and jump during a refresh but not on another sheet', async () => {
  const { WriterDashboardView } = await import('../src/views/dashboard-view');
  const plugin = {
    t: (_zh: string, en: string) => en, revealWritingHeading: vi.fn(),
    app: { vault: {cachedRead: async () => '# Title'}, metadataCache: {
      getFileCache: () => ({headings: [{heading: 'Title', level: 1, position: {start: {line: 0}}}]}),
    } },
  };
  const inspector = new WriterDashboardView(new WorkspaceLeaf(), plugin as never);
  inspector.showTab('outline');
  await inspector.setSource(new TFile('Notes/A.md'));
  const panel = () => inspector.contentEl.querySelector('.ms-dashboard-panel')!;
  panel().scrollTop = 325;
  panel().querySelector('.ms-dashboard-outline-jump')!.trigger('click');
  await inspector.refresh();
  expect(panel().scrollTop).toBe(325);
  expect(panel().querySelector('.ms-last-jump')).toBeTruthy();
  await inspector.setSource(new TFile('Notes/B.md'));
  expect(panel().scrollTop ?? 0).toBe(0);
  expect(panel().querySelector('.ms-last-jump')).toBeNull();
});

it.each(['Notes/Inbox','Projects/Book/Chapters','External/Folder','Notes'])(
  'keeps both languages and sort choices in sync on phones and desktops for %s', path => {
    vi.stubGlobal('document', {createElement: () => new MockElement('button')});
    const {view, plugin} = library();
    view.selectedGroupPath = path;
    for (const chinese of [true, false]) {
      plugin.t = (zh,en) => chinese ? zh : en;
      for (const mode of ['manual','modified','created','title']) {
        Object.assign(plugin.settings,{notesSorts:{[path]:{mode,reverse:mode !== 'manual'}}});
        const choices = (phone: boolean) => {
          view.isPhoneLayout = () => phone;
          const menu = new Menu();
          view.appendNotesSortItems(menu,path);
          return menu.items.flatMap(i=>i === 'separator' ? [] : [[i.title,i.checked,i.disabled]]);
        };
        const desktop = choices(false);
        expect(view.sheetSortButton(path).hasClass('is-active')).toBe(false);
        expect(view.sheetSortButton(path,true).hasClass('is-active')).toBe(false);
        expect(desktop).toEqual(choices(true));
        expect(desktop.slice(0,4).map(i=>i[0])).toEqual(chinese
          ? ['手动','按修改日期','按创建日期','按标题']
          : ['Manually','By Modification Date','By Creation Date','By Title']);
        expect(desktop[0]?.[2]).toBe(path === 'Notes');
        expect(desktop.slice(0,4).filter(i=>i[1])).toHaveLength(1);
      }
    }
  });

it('distinguishes a filter toggle from the action menu beside it, including keyword-only searches', () => {
  vi.stubGlobal('document',{createElement:()=>new MockElement('button')});
  const {view} = library();
  view.keywordFilter = 'fiction';
  expect(view.sheetFilterButton().hasClass('is-active')).toBe(true);
  expect(view.sheetSortButton().hasClass('is-active')).toBe(false);
  view.keywordFilter = null;
  expect(view.sheetFilterButton().hasClass('is-active')).toBe(false);
});

it.each(['Canvas', 'Base'])('keeps %s accessible without adding a type word to the title', type => {
  const { view } = library();
  const title = 'Story 标题'.repeat(12);
  for (const phone of [true, false]) {
    view.isPhoneLayout = () => phone;
    const host = new MockElement();
    view.renderSheetLead(host, { file: new TFile('Notes/A.' + type.toLowerCase()),
      documentType: type.toLowerCase(), title, excerpt: '' });
    const badge = host.querySelector('.ms-document-type-badge')!;
    expect(host.querySelector('.ms-native-name')?.textContent).toBe(title);
    expect(host.attributes.get('title')).toBe(title);
    expect(badge.attributes.get('aria-label')).toBe(type);
    expect(badge.attributes.get('title')).toBe(type);
    expect(badge.children).toEqual([badge.querySelector('.ms-document-type-icon')]);
  }
});

it.each([true, false])('expands the library just once with an active owner %s', active => {
  const view = new WriterSheetListView(new WorkspaceLeaf(), {t: (_:string,en:string)=>en} as never) as any;
  const button = Object.assign(new MockElement(),{setAttrs:vi.fn()});
  const host = {ownerDocument: {createElement: () => button},querySelector: () => null, insertBefore: vi.fn()};
  const split = {collapsed:true,expand:vi.fn(()=>{split.collapsed=false;})};
  Object.defineProperty(view, 'app', {value:{workspace:{leftSplit:split}}});
  view.navigationCollapsed=true;
  view.revealNavigation=()=>{ if(active) split.expand(); };
  view.renderNavigationReveal(host);
  button.listeners.get('click')![0]!({ preventDefault:vi.fn(),stopPropagation:vi.fn() });
  expect(split.expand).toHaveBeenCalledOnce();
  expect(view.navigationCollapsed).toBe(false);
});
