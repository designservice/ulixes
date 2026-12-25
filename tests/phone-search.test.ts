import { afterEach, expect, it, vi } from 'vitest';
import { MockElement, Platform, TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import { WriterLibraryView } from '../src/views/library-view';

function harness() {
  Object.assign(Platform, { isPhone: true });
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('document', { createElement: (tag: string) => new MockElement(tag) });
  const view = new WriterLibraryView(new WorkspaceLeaf(), { t: (zh: string) => zh } as never) as any;
  view.refresh = vi.fn();
  view.rerenderCurrentSheets = vi.fn();
  return view;
}

afterEach(() => {
  Reflect.deleteProperty(Platform, 'isPhone');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('enters the results pane from Project structure and returns there on close', () => {
  const view = harness();
  view.renderedProjectRoot = 'Projects/Book';
  view.projectFavoritesOnly = true;
  view.filter = 'favorite';
  view.openPhoneSearch();
  expect(view.showsPhoneSheets()).toBe(true);
  expect(view.phoneSearchOrigin).toBe('project');
  expect(view.filter).toBe('all');
  expect(view.projectFavoritesOnly).toBe(false);
  view.closePhoneSearch();
  expect(view.mobilePane).toBe('groups');
  expect(view.phoneSearchOrigin).toBeNull();
  expect(view.projectFavoritesOnly).toBe(true);
  expect(view.filter).toBe('favorite');
});

it('searches the full library from a group and ignores uncommitted Chinese input', () => {
  const view = harness();
  view.mobilePane = 'sheets';
  view.selectedGroupPath = 'Notes/A';
  view.plugin.settings = {notesFolder:'Notes'};
  view.openPhoneSearch();
  expect(view.selectedGroupPath).toBe('Notes');
  expect(view.phoneSearchOrigin).toBe('notes');
  const bar = new MockElement();
  view.renderPhoneSearchField(bar);
  const input = bar.querySelector('.ms-phone-bar-search-input')!;
  input.trigger('compositionstart');
  Object.assign(input, { value: 'yu' });
  input.trigger('input');
  vi.advanceTimersByTime(300);
  expect(view.rerenderCurrentSheets).not.toHaveBeenCalled();
  Object.assign(input, { value: '雨' });
  input.trigger('compositionend');
  input.trigger('input');
  vi.advanceTimersByTime(300);
  expect(view.rerenderCurrentSheets).toHaveBeenCalledOnce();
  expect(view.searchTerm).toBe('雨');
  input.trigger('input');
  view.closePhoneSearch();
  vi.advanceTimersByTime(300);
  expect(view.rerenderCurrentSheets).toHaveBeenCalledOnce();
  expect(view.mobilePane).toBe('sheets');
  expect(view.selectedGroupPath).toBe('Notes/A');
});

it('remembers independent positions for Notes, Project and sheet lists', () => {
  const view = harness();
  for (const [scope, top] of [['', 600], ['Book', 180]]) {
    const shell = new MockElement();
    shell.dataset.scrollScope = String(scope);
    Object.assign(shell.createDiv({ cls: 'ms-groups' }), { scrollTop: top });
    view.rememberPhoneScroll(shell);
  }
  const shell = new MockElement();
  const sheets = shell.createDiv({ cls: 'ms-sheets' });
  sheets.dataset.msListKey = 'Notes:A';
  Object.assign(sheets.createDiv({ cls: 'ms-sheet-list' }), { scrollTop: 400 });
  view.rememberPhoneScroll(shell);
  expect([...view.phoneScroll.values()]).toEqual([600, 180, 400]);
});

it('keeps the iOS raised mask off the search button, field and action slots', () => {
  const view = harness();
  for (const searching of [false, true]) {
    const host = new MockElement();
    view.searchVisible = searching;
    view.renderPhoneBottomBar(host, { onSearch: vi.fn() });
    expect(host.querySelector('.ms-phone-bar-search')).toBeTruthy();
    expect(host.querySelector('.mod-raised')).toBeNull();
    expect(Boolean(host.querySelector('.ms-phone-bar-search-input'))).toBe(searching);
  }
});

it('does not open a late statistics popover after its project has closed', async () => {
  const view = harness();
  view.plugin.repository = { projectStatistics: vi.fn(async () => ({count: 1})) };
  view.app = { vault: { cachedRead: vi.fn() } };
  const anchor = { isConnected: true };
  const createDiv = vi.fn();
  vi.stubGlobal('document', { body: { createDiv } });
  const pending = view.showProjectStatistics(anchor, { rootPath: 'Book' });
  anchor.isConnected = false;
  await pending;
  expect(view.plugin.repository.projectStatistics).toHaveBeenCalledWith('Book', expect.any(Function));
  expect(view.plugin.repository.projectStatistics.mock.calls[0][1]()).toBe(false);
  expect(view.app.vault.cachedRead).not.toHaveBeenCalled();
  expect(createDiv).not.toHaveBeenCalled();
});

it('opens the top-level Library even if the phone was displaying a filtered sheet list', async () => {
  const view = harness();
  view.plugin.settings = { notesFolder: 'Notes' };
  view.plugin.notesRepository = { listExternalRoots: () => [] };
  vi.stubGlobal('document', { body: { addClass: vi.fn() } });
  view.mobilePane = 'sheets';
  view.searchVisible = true;
  view.searchTerm = 'old';
  view.activeSheetPath = 'Notes/Previous.md';
  await view.showHome();
  expect(view.mobilePane).toBe('groups');
  expect(view.searchVisible).toBe(false);
  expect(view.activeSheetPath).toBeNull();
});

it('updates groups even when the sheet matches stay identical, including folder-only results', () => {
  const view = harness();
  view.searchVisible = true;
  view.phoneSearchOrigin = 'notes';
  view.plugin.getFolderAppearance = () => ({});
  view.phoneFolders = ['2023','2020','2021','2022'].map(name => ({group:{name,path:'Notes/'+name}}));
  const doc = {};
  view.pendingListCrossfade = 'search';
  for (const term of ['2','20','202','2023']) {
    view.searchTerm = term;
    expect(view.updateVisibleDocuments([doc], true)).toBe(false);
    const list = new MockElement();
    const card = view.renderPhoneSearchResults(list, 1);
    expect(list.children[1]!.children.map(b => b.attributes.get('title'))).toEqual(
      term === '2023' ? ['2023'] : ['2020','2021','2022','2023']);
    expect(list.children[3]).toBe(card);
  }
  const list = new MockElement();
  view.renderPhoneSearchResults(list, 0);
  expect(list.children).toHaveLength(2);
  for (const term of ['#2023','-2023','202 -202','body:202','']) {
    view.searchTerm = term;
    expect(view.matchingPhoneFolders()).toEqual([]);
  }
});

it('orders numbered groups naturally and keeps exclusions and paths distinct', () => {
  const view = harness();
  view.phoneFolders = ['Scene 10','Scene 2','Scene １２','Scene 1'].map(name => ({
    group: {name, path: 'Notes/' + (name === 'Scene 1' ? 'Old/' : 'Drafts/') + name},
  }));
  view.searchTerm = 'scene path:drafts -12';
  expect(view.matchingPhoneFolders().map(({group}: any) => group.name)).toEqual(['Scene 2','Scene 10']);
  view.searchTerm = 'scene -path:old';
  expect(view.matchingPhoneFolders().map(({group}: any) => group.name)).toEqual(['Scene 2','Scene 10','Scene １２']);
  view.phoneFolders = [];
  expect(view.matchingPhoneFolders()).toEqual([]);
});

it('shows Reveal in All and search, keeps Move in a folder and navigates without opening the file', async () => {
  const view = harness();
  view.closed = false;
  view.plugin.settings = {notesFolder:'Notes'};
  view.plugin.notesRepository = {trashPath:'Notes/Trash'};
  const folder = new TFolder('Notes/2023');
  const file = new TFile('Notes/2023/April.md');
  view.app = {vault:{getAbstractFileByPath:(p:string) => p === file.path ? file : folder}};
  view.selectedGroupPath = 'Notes';
  expect(view.shouldReveal(file)).toBe(true);
  expect(view.shouldReveal(new TFile('Notes/Trash/April.md'))).toBe(false);
  view.selectedGroupPath = folder.path;
  expect(view.shouldReveal(file)).toBe(false);
  view.searchVisible = true;
  view.searchTerm = '202';
  expect(view.shouldReveal(file)).toBe(true);
  await view.openPhoneFolder(folder.path);
  expect(view.searchVisible).toBe(false);
  expect(view.searchTerm).toBe('');
  expect(view.selectedGroupPath).toBe(folder.path);
  expect(view.mobilePane).toBe('sheets');
  expect(view.refresh).toHaveBeenCalledOnce();
});

it('reserves the blank line before a second heading only while browsing or viewing recents', () => {
  const view = harness();
  view.searchVisible = true;
  const doc = { documentType: 'markdown', file: new TFile('Notes/A.md'), title: 'April',
    excerpt: '2023\nFirst days', sheet: { hasExplicitTitle: true, sourceMarkdown: '# April\r\n\r\n## 2023\r\nFirst days' } };
  for (const query of ['', '202']) {
    view.searchTerm = query;
    const host = new MockElement('div');
    view.renderSheetLead(host, doc);
    const parts = host.querySelector('.ms-sheet-preview')!.children;
    if (!query) expect(parts[0]).toBe('\n');
    expect(parts).toHaveLength(query ? 2 : 3);
    expect(parts.at(-2)?.textContent).toBe('2023');
    expect(parts.at(-1)?.textContent).toBe('\nFirst days');
  }
});
