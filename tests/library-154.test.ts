import { expect, it, vi } from 'vitest';
import { Menu, MockElement, TFile, WorkspaceLeaf } from 'obsidian';
import { PROP_ID, PROP_PINNED } from '../src/constants';
import { LibraryShortcuts } from '../src/library-shortcuts';
import { WriterLibraryView } from '../src/views/library-view';

function session() {
  const pins = new Map<string | TFile, boolean>();
  const files = new Map<string, TFile>();
  const identities = new Map<TFile, string>();
  const blocked = new Set<TFile>();
  const pending = new Set<TFile>();
  const indexed = vi.fn(() => [...files.values()]);
  let disk: unknown;
  const app = {
    loadLocalStorage: () => structuredClone(disk),
    saveLocalStorage: vi.fn((key: string, data: unknown) => { disk = structuredClone(data); }),
    vault: { getAbstractFileByPath: (name: string) => files.get(name), getMarkdownFiles: indexed },
    metadataCache: { getFileCache: (file: TFile) => pending.has(file) ? null :
      { frontmatter: { [PROP_ID]: identities.get(file), [PROP_PINNED]: pins.get(identities.get(file) ?? file) } } },
  };
  const make = () => new LibraryShortcuts(app as never, f => !blocked.has(f), vi.fn());
  const store = make();
  const togglePin = (file: TFile) => pins.set(identities.get(file) ?? file, !store.isPinned(file));
  const plugin = {
    shortcuts: store, settings: { notesFolder: 'Notes', showMaterialsInLibrary: true },
    t: (zh: string) => zh, repository: { findProjectRoot: () => null },
    notesRepository: { trashPath: 'Notes/Trash', getDocument: async (file: TFile) =>
      ({ file, documentType: 'markdown', id: file.path }) },
  };
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin as never) as any;
  Object.assign(view, { app, selectedGroupPath: 'Notes/A', refresh: vi.fn(), searchVisible: true });
  const add = (name: string, id?: string) => {
    const file = new TFile('Notes/A/' + name + '.md');
    file.stat.ctime = 1;
    files.set(file.path, file);
    if (id) identities.set(file, id);
    return file;
  };
  return { togglePin, store, make, files, indexed, pending, blocked, add, view };
}

it('recovers pins and recent records after an offline rename by unique ID, preserving order and time', () => {
  const { togglePin, store, make, files, add, indexed } = session();
  const a = add('标题', 'abc'), b = add('其他', 'xyz');
  togglePin(a); store.remember(a); store.remember(b);
  const time = store.opened()[1]!.time;
  expect(store.recoverMoved()).toBe(false);
  expect(indexed).not.toHaveBeenCalled();
  files.delete(a.path);
  const renamed = add('新标题', 'abc');
  const replacement = add('标题', 'another');
  const restarted = make();
  expect(restarted.recoverMoved()).toBe(true);
  expect(make().isPinned(replacement)).toBe(false);
  expect(make().isPinned(renamed)).toBe(true);
  expect(make().opened()[1]).toEqual({ file: renamed, time });
  expect(make().recoverMoved()).toBe(false);
  expect(indexed).toHaveBeenCalledTimes(1);
});

it('waits for indexing, never picks between duplicate ids or enters a blocked folder', () => {
  const { togglePin, store, files, pending, blocked, add } = session();
  const old = add('Original', 'abc');
  store.remember(old); togglePin(old);
  files.delete(old.path); store.removed(old.path);
  const next = add('Next', 'abc');
  const twin = add('Twin', 'abc');
  pending.add(twin);
  expect(store.recoverMoved()).toBe(false);
  pending.clear();
  expect(store.recoverMoved()).toBe(false);
  expect(store.opened()).toHaveLength(0);
  files.delete(twin.path); blocked.add(next);
  expect(store.recoverMoved()).toBe(false);
  blocked.clear();
  expect(store.recoverMoved()).toBe(true);
  expect(store.isPinned(next)).toBe(true);
  expect(store.opened()[0]!.file).toBe(next);
});

it.each(['indexed','deleted','duplicate'])('rechecks a cold index blocker by path until it is %s', outcome => {
  const { store, files, add, pending, indexed } = session();
  const old = add('A','alpha');
  store.remember(old);
  files.delete(old.path);
  store.removed(old.path);
  const moved = add('B','alpha');
  const cold = add('C',outcome === 'duplicate' ? 'alpha' : 'beta');
  pending.add(cold);
  for (let i=0; i<20; i++) expect(store.recoverIfNeeded()).toBe(false);
  expect(indexed).toHaveBeenCalledTimes(1);
  if (outcome === 'deleted') files.delete(cold.path);
  else pending.clear();
  expect(store.recoverIfNeeded()).toBe(outcome !== 'duplicate');
  expect(indexed).toHaveBeenCalledTimes(2);
  expect(store.opened().map(r => r.file)).toEqual(outcome === 'duplicate' ? [] : [moved]);
});

it('does not relink by title, creation date or path without the original id', () => {
  const { togglePin, store, files, add } = session();
  const a = add('Original'), b = add('Second', 'book');
  togglePin(a); store.remember(b);
  files.delete(a.path); store.removed(a.path);
  const same = add('Original'), missing = add('Second');
  expect(store.recoverMoved()).toBe(false);
  expect(store.isPinned(same)).toBe(false);
  expect(store.opened().some(r => r.file === missing)).toBe(false);
});

it('does not oscillate between A and B after a refresh and reorders only on reentry', async () => {
  const { add, store, view } = session();
  const a = add('A'), b = add('B'), c = add('C');
  for (const file of [c,b,a]) store.remember(file);
  const read = async () => {
    view.notesRecentOnly = 'opened';
    const docs = await view.openedDocuments([], new Map(), view.browseRequest(view.renderToken));
    view.currentVisibleDocuments = view.sortNotesDocuments(docs);
    return docs.map((doc: any) => doc.file);
  };
  view.openVisibleDocument = (file: TFile) => store.remember(file);
  expect(await read()).toEqual([a,b,c]);
  expect(view.stepSheet(a, 1, false)).toBe(true);
  expect(await read()).toEqual([a,b,c]);
  expect(view.stepSheet(b, 1, false)).toBe(true);
  expect(await read()).toEqual([a,b,c]);
  expect(view.stepSheet(c, 1, false)).toBe(false);
  view.resetShortcut();
  expect(await read()).toEqual([c,b,a]);
  store.clearRecent();
  expect(await read()).toEqual([]);
});

it('uses the first real line for pins, including empty, material and starred sheets', () => {
  const { togglePin, view, store, add } = session();
  const file = add('Do not display');
  togglePin(file);
  for (const hasExplicitTitle of [true,false]) {
    const root = new MockElement();
    const doc = { title:'November', excerpt:'内容', file, documentType:'markdown',
      sheet:{ hasExplicitTitle, favorite:true, kind:'material', hasPreviewText:true } };
    view.renderSheetLead(root,doc);
    const line = root.children[0]!;
    const host = hasExplicitTitle ? line : line.children[0]!;
    expect(host.children[0]!.hasClass('is-pinned')).toBe(true);
    expect(host.children[1]!.hasClass('is-favorite')).toBe(true);
    expect(host.children[2]!.hasClass('is-material')).toBe(true);
    if (!hasExplicitTitle) {
      expect(line.children.length).toBe(1);
      expect(host.hasClass('ms-sheet-body-preview')).toBe(true);
      expect(host.children[3]).toBe('November\n内容');
      doc.sheet.hasPreviewText=false;
      const empty = new MockElement();
      view.renderSheetLead(empty,doc);
      expect(empty.children[0]!.children[0]!.children[3]).toBe('空白文稿');
    }
  }
});

it('derives tags before pagination and temporary chip selection, after the query and saved rule', () => {
  const { add, view } = session();
  view.keywordStripVisible = true;
  const row = (title:string, tags:string[], favorite=false) => ({
    title, file:add(title), excerpt:'', documentType:'markdown', id:title,
    sheet:{keywords:tags, sourceMarkdown:title, favorite},
  });
  const rows = [row('北京',['采访','Art'],true),row('北京二',['电影','art']),row('桥',['出行'])];
  const render = () => {
    const candidates:any[]=[];
    const results = view.filteredDocuments(rows,candidates);
    const root = new MockElement();
    view.renderSearchAndFilters(root,vi.fn(),candidates);
    const chips = root.querySelector('.ms-keyword-strip')!.children;
    return { results, tags: chips.map(c=>c.textContent), chips };
  };
  view.searchTerm='北京'; view.keywordFilter='采访';
  const visible=render();
  expect(visible.results).toEqual([rows[0]]);
  expect(visible.tags.sort()).toEqual(['#采访','#电影','#Art'].sort());
  view.searchTerm='桥';
  const empty=render();
  expect(empty.results).toEqual([]);
  expect(empty.tags).toEqual(['#采访 ×','#出行']);
  empty.chips[0]!.click();
  expect(render().results).toEqual([rows[2]]);
  view.searchTerm=''; view.filter='favorite';
  expect(render().tags.sort()).toEqual(['#采访','#Art'].sort());
  view.filter='all'; view.smart={query:'#电影',scope:'anywhere'};
  expect(render().tags.sort()).toEqual(['#电影','#art'].sort());
});

it.each([null,'Projects/Book'])('uses the same search box when switching location in %s', project => {
  const {view}=session();
  const group=(project ?? 'Notes')+'/A';
  Object.assign(view,{selectedGroupPath:group, renderedProjectRoot:project, searchTerm:'北京',searchScope:'title', keywordFilter:'电影'});
  const menu = new Menu();
  view.addSearchLocations(menu);
  expect(menu.items[1].title).toBe(project?'整个项目':'整个文库');
  menu.items[1].clickHandler();
  expect(view.expandedSearchFrom).toBe(group);
  expect(view.selectedGroupPath).toBe(project ? group : 'Notes');
  expect(view.keywordFilter).toBeNull();
  expect(view.searchTerm).toBe('北京');
  expect(view.searchScope).toBe('title');
  view.toggleSheetSearch();
  expect(view.selectedGroupPath).toBe(group);
  expect(view.expandedSearchFrom).toBeUndefined();
});

it('waits through staggered indexing and verifies new copies before relinking', () => {
  const { store, files, add, pending, indexed } = session();
  const old = add('A','alpha');
  store.remember(old);
  files.delete(old.path);
  store.removed(old.path);
  const moved = add('B','alpha');
  const cold = Array.from({ length: 60 }, (_, i) => add(String(i)));
  for (const file of cold) pending.add(file);
  for (const file of cold) {
    expect(store.recoverIfNeeded()).toBe(false);
    pending.delete(file);
  }
  expect(indexed).toHaveBeenCalledOnce();
  const twin = add('Twin','alpha');
  expect(store.recoverIfNeeded()).toBe(false);
  expect(store.opened()).toHaveLength(0);
  expect(indexed).toHaveBeenCalledTimes(2);
  files.delete(twin.path);
  store.removed(twin.path);
  expect(store.recoverIfNeeded()).toBe(true);
  expect(store.opened()[0]?.file).toBe(moved);
});

it('avoids repeated scans for permanently missing ids and retries on a matching metadata update', () => {
  const { togglePin, files, store, add, indexed } = session();
  const old = add('A','alpha');
  togglePin(old); store.remember(old);
  files.delete(old.path);
  store.removed(old.path);
  expect(store.recoverIfNeeded()).toBe(false);
  store.indexChanged(add('B','beta'));
  expect(store.recoverIfNeeded()).toBe(false);
  expect(indexed).toHaveBeenCalledTimes(1);
  const moved = add('C','alpha');
  store.indexChanged(moved);
  expect(store.recoverIfNeeded()).toBe(true);
  expect(store.isPinned(moved)).toBe(true);
});

it('keeps recent, trash, smart and favorite searches inside their own collections', () => {
  const { view } = session();
  for (const state of [{ notesRecentOnly: 'opened' },{ selectedGroupPath:'Notes/Trash' },
    { smart:{query:'test'} },{filter:'favorite'}]) {
    Object.assign(view,{ notesRecentOnly:false, selectedGroupPath:'Notes/A', smart:null, filter:'all' },state);
    view.switchSearchLocation(true);
    expect(view.expandedSearchFrom).toBeUndefined();
  }
});
