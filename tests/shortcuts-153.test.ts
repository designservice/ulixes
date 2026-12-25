import { expect, it, vi } from 'vitest';
import { Menu, MenuItem, MockElement, TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import { PROP_ID, PROP_PINNED } from '../src/constants';
import { LibraryShortcuts } from '../src/library-shortcuts';
import { WriterLibraryView } from '../src/views/library-view';

function session() {
  const pins = new Map<string | TFile, boolean>();
  const files = new Map<string,TFile>();
  const ids = new Map<TFile,string>();
  const blocked = new Set<TFile>();
  let saved: unknown;
  const app = {
    vault: { getAbstractFileByPath: (p: string) => files.get(p) },
    metadataCache: { getFileCache: (file: TFile) => ({ frontmatter: { [PROP_ID]: ids.get(file), [PROP_PINNED]: pins.get(ids.get(file) ?? file) } }) },
    loadLocalStorage: () => structuredClone(saved),
    saveLocalStorage: vi.fn((key, data) => { saved = structuredClone(data); }),
  };
  const make = () => new LibraryShortcuts(app as never, file => !blocked.has(file), vi.fn());
  const store = make();
  const togglePin = (file: TFile) => pins.set(ids.get(file) ?? file, !store.isPinned(file));
  const plugin = {
    app, shortcuts: store, t: (z: string) => z, settings: { notesFolder: 'Notes', showMaterialsInLibrary: true },
    repository: { findProjectRoot: (file: TFile) => file.path.startsWith('Projects/') ? 'Projects/A' : null,
      getSheet: vi.fn(async file => ({ file, id: file.path })) },
    notesRepository: { getDocument: vi.fn(async file => ({ file, id: file.path })) },
    openFile: vi.fn(async () => {}), showManuscriptOnPhone: vi.fn(),
  };
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin as never) as any;
  view.app = app;
  const add = (path: string) => {
    const file = new TFile(path);
    file.stat.ctime = files.size + 1;
    file.stat.mtime = 500 - files.size;
    files.set(file.path, file);
    return file;
  };
  return { togglePin, view, app, files, add, ids, store, plugin, make, blocked };
}
const rule = { name: '采访', query: '#采访 状态:未完成', group: 'Notes', project: null, projectWide: false,
  keyword: null, scope: 'anywhere', filter: 'all' } as const;
it('records opens, independent of modification times, coalescing repeated opens', () => {
  const { app, store, make, add, blocked } = session();
  const a = add('Notes/a.md'), b = add('Notes/b.md');
  store.remember(a); store.remember(b); store.remember(b);
  expect(app.saveLocalStorage).toHaveBeenCalledTimes(2);
  expect(make().opened().map(r=>r.file)).toEqual([b,a]);
  store.remember(a);
  expect(make().opened().map(r=>r.file)).toEqual([a,b]);
  blocked.add(a);
  expect(make().opened().map(r=>r.file)).toEqual([b]);
  blocked.add(b);
  expect(make().opened()).toEqual([]);
});
it('keeps only 50 unique opens and clears them independently of pins and searches', () => {
  const { togglePin, make, store, add } = session();
  const first = add('Notes/old.md');
  togglePin(first); store.save(rule); store.remember(first);
  for (let i=0;i<55;i++) store.remember(add('Notes/'+i+'.md'));
  expect(make().opened()).toHaveLength(50);
  expect(make().opened().at(-1)?.file.basename).toBe('5');
  store.clearRecent();
  expect(make().opened()).toEqual([]);
  expect(make().isPinned(first)).toBe(true);
  expect(make().folders(null)).toHaveLength(1);
});
it('follows live moves and rejects a different sheet replacing the same path', () => {
  const { togglePin, store, files, make, add, ids } = session();
  const a = add('Notes/A/a.md');
  ids.set(a,'id-one');
  togglePin(a); store.remember(a); store.save({...rule,group:'Notes/A'});
  store.move('Notes/A','Notes/B');
  files.delete(a.path); a.path='Notes/B/a.md'; files.set(a.path,a);
  expect(make().folders(null)[0]?.group).toBe('Notes/B');
  expect(make().opened()[0]?.file).toBe(a);
  expect(make().isPinned(a)).toBe(true);
  ids.set(a,'id-two');
  expect(make().opened()).toEqual([]);
  expect(make().isPinned(a)).toBe(false);
  store.move(a.path); ids.set(a,'id-one');
  expect(make().opened()).toEqual([]);
});
it('remembers the project boundary across project renames and removes only the chosen rule', () => {
  const { store, make } = session();
  store.save(rule);
  const folder = store.save({...rule, group:'Projects/A/采访',project:'Projects/A'});
  store.move('Projects/A','Projects/B');
  store.rename(folder.id,'  人物  ');
  expect(make().folders('Projects/B')[0]).toMatchObject({group:'Projects/B/采访',name:'人物'});
  store.remove(folder.id);
  expect(make().folders('Projects/B')).toEqual([]);
  expect(make().folders(null)).toHaveLength(1);
});
it('uses only recently opened paths, preserves owners and ignores archived projects', async () => {
  const { view, store, add, plugin } = session();
  const a=add('Notes/a.md'), b=add('Projects/A/b.md');
  add('Notes/other.md'); store.remember(a); store.remember(b);
  const owners = new Map(), project={rootPath:'Projects/A'};
  const current = Object.assign(() => true, {unavailable:new Set()});
  const docs=await view.openedDocuments([project], owners, current);
  expect(docs.map((d:any)=>d.file)).toEqual([b,a]);
  expect(owners.get(b.path)).toBe(project);
  expect(plugin.notesRepository.getDocument).toHaveBeenCalledTimes(1);
  expect((await view.openedDocuments([{...project,archived:true}],new Map(),current))).toHaveLength(1);
});
it('pins within each section and never rewrites the manual order or recent chronology', () => {
  const { togglePin, view, store, add } = session();
  const docs=['a','b','c','d'].map((name,i)=>({file:add('Notes/'+name+'.md'),groupPath:i<2?'A':'B',documentType:'markdown'}));
  const [a,b,c,d]=docs;
  togglePin(d.file); togglePin(b.file);
  expect(view.prioritizePins([...docs],true)).toEqual([b,a,d,c]);
  expect(view.prioritizePins([...docs],false)).toEqual([b,d,a,c]);
  view.notesRecentOnly='opened';
  expect(view.prioritizePins([...docs],false)).toEqual([a,b,c,d]);
  view.notesRecentOnly=false;
  togglePin(d.file); togglePin(b.file);
  expect(view.prioritizePins([...docs],true)).toEqual([a,b,c,d]);
});
it('re-evaluates goal progress and retains saved criteria when a temporary search is cleared', () => {
  const { view, store, add } = session();
  const sheet={keywords:['采访','人物'],words:5,goalWords:10, favorite:true,sourceMarkdown:'生活'};
  const doc={file:add('Notes/a.md'),sheet,documentType:'markdown',title:'片段',excerpt:''};
  view.smart=store.save({...rule,keyword:'人物',filter:'favorite'});
  const count=()=>view.filteredDocuments([doc]).length;
  expect(count()).toBe(1);
  view.searchTerm='正文:故事'; expect(count()).toBe(0);
  view.searchTerm=''; view.clearKeywordFilter(); expect(count()).toBe(1);
  sheet.goalWords=0; expect(count()).toBe(0);
  sheet.goalWords=5; expect(count()).toBe(0);
  sheet.goalWords=12; sheet.favorite=false; expect(count()).toBe(0);
  sheet.favorite=true; sheet.keywords=['采访']; expect(count()).toBe(0);
});
it('collapses the phone drawer before opening both ordinary rows and scoped hits', async () => {
  const { view, add, plugin } = session();
  const file=add('Notes/采访.md');
  view.activateVisibleDocument=vi.fn();
  view.openVisibleDocument(file);
  expect(plugin.openFile).toHaveBeenCalledWith(file);
  expect(plugin.showManuscriptOnPhone).toHaveBeenCalledBefore(plugin.openFile);
  view.searchTerm='正文:记录'; view.searchScope='strong';
  view.openVisibleDocument(file);
  expect(plugin.openFile).toHaveBeenLastCalledWith(file,{query:'正文:记录',scope:'strong'});
  await Promise.resolve();
  expect(plugin.showManuscriptOnPhone).toHaveBeenCalledTimes(4);
});
it.each([0, 1, 6])('shows only recent matches among the scoped sheets with %i visits', count => {
  const {view,add,store,plugin}=session();
  const files=Array.from({length:7},(_,i)=>add('Notes/'+i+'.md'));
  for (const file of files.slice(0,count)) store.remember(file);
  store.remember(add('Projects/A/elsewhere.md'));
  const rows=files.map(file=>({file}));
  const recent=files.slice(0,count).reverse();
  expect(view.phoneSearchOrder(rows).map((row:any)=>row.file)).toEqual(recent);
  view.searchTerm='body';
  expect(view.phoneSearchOrder(rows).map((row:any)=>row.file)).toEqual([...recent,...files.slice(count)]);
  expect(rows.map(row=>row.file)).toEqual(files);
  expect(plugin.openFile).not.toHaveBeenCalled();
});
it('does not close a phone drawer reopened while the selected recent sheet loads', async () => {
  const { view, add, plugin, store } = session();
  const file = add('Notes/采访.md');
  store.remember(file);
  view.notesRecentOnly = 'opened';
  view.activateVisibleDocument = vi.fn();
  Object.assign(plugin, { phoneNavigationEpoch: 1 });
  view.openVisibleDocument(file);
  Object.assign(plugin, { phoneNavigationEpoch: 2 });
  await Promise.resolve();
  expect(plugin.openFile).toHaveBeenCalledWith(file);
  expect(plugin.showManuscriptOnPhone).toHaveBeenCalledTimes(1);
});
it('does not broaden a saved group after a move into trash', () => {
  const { store, plugin, view } = session();
  Object.assign(plugin.notesRepository,{trashPath:'Notes/Trash'});
  view.smart=store.save({...rule,group:'Notes/Group'});
  store.move('Notes/Group','Notes/Trash/Group');
  view.syncSmartFolder(null,[{path:'Notes/Trash/Group'}]);
  expect(view.smart).toBeUndefined();
  expect(view.mobilePane).toBe('groups');
});

it('uses only ordered sheet history for the desktop search preview without reading files', async () => {
  const {view,plugin,store,add}=session();
  const {QuickSearchModal}=await import('../src/modals/quick-search');
  const proto=QuickSearchModal.prototype as any;
  let modal:any;
  proto.open=function(){ modal=this; };
  try {
    Object.assign(plugin.notesRepository,{listExternalRoots:()=>[]});
    view.selectedGroupPath='Notes';
    const files=Array.from({length:6},(_,i)=>add('Notes/'+i+'.md'));
    for (const file of files) store.remember(file);
    view.currentVisibleDocuments=[{file:files[5], title:'SIM card. No sim.'}];
    view.openQuickSearch();
    expect(modal.recent.map((hit:any)=>hit.recentFile)).toEqual([...files].reverse());
    expect(modal.recent[0].preview).toBe('SIM card. No sim.');
    expect(modal.recent[1].preview).toBe('文稿 · ' + new Date(files[4]!.stat.mtime).toLocaleString());
    view.renderedProjectRoot='Projects/A';
    view.openQuickSearch();
    expect(modal.recent).toEqual([]);
    expect(plugin.notesRepository.getDocument).not.toHaveBeenCalled();
  } finally {delete proto.open;}
});

it('phone destinations use their list menu and keep Last 7 Days sorting separate from All', () => {
  const {view,plugin} = session();
  view.isPhoneLayout = () => true;
  Object.assign(plugin, {t: (_zh:string,en:string)=>en, clearRecent:vi.fn()});
  const row = new MockElement();
  view.bindRowMenu(row,vi.fn());
  expect(row.hasClass('ms-touch-row')).toBe(false);
  expect(row.listeners.has('contextmenu')).toBe(false);
  const menuItems: MenuItem[] = [];
  view.showMenu = (menu: Menu) => menuItems.splice(0,menuItems.length,
    ...menu.items.filter((item): item is MenuItem => item !== 'separator'));
  view.notesRecentOnly = 'opened';
  view.showPhoneListMenu(row,false);
  expect(menuItems.map(i=>i.title)).toEqual(['Clear Recents…','Customize Sheet List']);
  expect((plugin as any).clearRecent).not.toHaveBeenCalled();
  menuItems[0]!.clickHandler!();
  expect((plugin as any).clearRecent).toHaveBeenCalledOnce();
  view.notesRecentOnly = true;
  view.showPhoneListMenu(row,false);
  expect(menuItems.map(i=>i.title)).toEqual(['Newest First','Oldest First','Customize Sheet List']);
  const older = {file:{stat:{mtime:1}}}, newer = {file:{stat:{mtime:2}}};
  expect(view.sortNotesDocuments([older,newer])).toEqual([newer,older]);
  menuItems[1]!.clickHandler!();
  expect(view.sortNotesDocuments([newer,older])).toEqual([older,newer]);
  expect(plugin.settings).not.toHaveProperty('notesSorts');
  view.notesRecentOnly = false;
  view.notesTrashEntries = () => [];
  view.showPhoneListMenu(row,true);
  expect(menuItems.map(i=>[i.title,i.disabled])).toEqual([['Empty Trash…',true],['Customize Sheet List',false]]);
});

function phoneList(path: string) {
  const {view,plugin} = session();
  view.isPhoneLayout = () => true;
  view.selectedGroupPath = path;
  const openSettings = vi.fn();
  Object.assign(plugin, {t: (_zh:string,en:string)=>en, saveSettings:vi.fn(), openSettings});
  view.currentSheetRerender = vi.fn();
  let commands: any[] = [];
  const choices = (menu:any) => menu.items.filter((entry:any)=>entry !== 'separator');
  view.showMenu = (menu:any) => { commands = choices(menu); };
  function show(trash=false, project?:object) {
    view.showPhoneListMenu(new MockElement(),trash,project);
    return commands;
  }
  return {view,plugin,openSettings,choices,show};
}

it.each(['Notes/Inbox','Notes/DEMO01/Line','External/Work','Projects/A/Chapters'])(
  'the phone list menu sorts only its current folder %s', async path => {
    const {show, choices, plugin,view} = phoneList(path);
    const project = path.startsWith('Projects/') ? {rootPath:'Projects/A'} : undefined;
    const menu = () => show(false,project).find(item=>item.title==='Sort By');
    expect(menu().detail).toBe('Manually');
    choices(menu().child).find((item:any)=>item.title==='By Creation Date').clickHandler();
    await Promise.resolve();
    expect(plugin.settings).toMatchObject({notesSorts:{[path]:{mode:'created',reverse:false}}});
    expect(Object.keys((plugin.settings as any).notesSorts)).toEqual([path]);
    expect(view.currentSheetRerender).toHaveBeenCalledOnce();
    expect(menu().detail).toBe('By Creation Date');
  });

it('phone list preferences persist independently of search filters and link to General Settings', () => {
  const {show, choices, openSettings,view} = phoneList('Notes/Inbox');
  const panel = () => choices(show().find(item=>item.title==='Customize Sheet List').child);
  expect(panel().map((item:any)=>item.title)).toEqual(['Show Dates','Show Keywords','General Settings']);
  expect(panel()[1].checked).toBe(true);
  panel()[1].clickHandler();
  view.phoneListDisplay.keywords = true;
  view.restoreFolds();
  expect(panel()[1].checked).toBe(false);
  expect(panel()[0].detail).toBe('Modified');
  expect(view.keywordStripVisible).toBe(false);
  panel()[2].clickHandler();
  expect(openSettings).toHaveBeenCalledWith('general');
});

it('keeps a phone date choice across lists and reloads without sorting or changing a sheet', () => {
  const {show, choices, view, plugin} = phoneList('Notes/Inbox');
  const file = new TFile('Notes/Inbox/A.md');
  file.stat.ctime = Date.UTC(2019, 3, 5);
  file.stat.mtime = Date.UTC(2026, 11, 18);
  const stamp = () => {
    const host = new MockElement();
    view.renderSheetStamp(host, file);
    return host.children[0]?.textContent;
  };
  const dates = () => choices(choices(show().find(item=>item.title==='Customize Sheet List').child)[0].child);
  const choose = (label:string) => dates().find((item:any)=>item.title === label).clickHandler();
  view.app.saveLocalStorage(view.collapseKey, {listDates:false});
  view.restoreFolds();
  expect(stamp()).toBeUndefined();
  expect(dates().find((item:any)=>item.checked).title).toBe('Hidden');
  choose('Created');
  view.sheetDateDisplay = 'default';
  view.restoreFolds();
  expect(stamp()).toMatch(/^Created: /);
  expect(stamp()).toBe('Created: ' + view.stampFormatter.format(file.stat.ctime));
  view.selectedGroupPath = 'Notes/A';
  expect(dates().find((item:any)=>item.checked).title).toBe('Created');
  choose('Modified');
  expect(stamp()).toBe(view.stampFormatter.format(file.stat.mtime));
  choose('Hidden');
  expect(stamp()).toBeUndefined();
  expect(view.currentSheetRerender).toHaveBeenCalledTimes(3);
  expect(plugin.saveSettings).not.toHaveBeenCalled();
});

it('phone project trash respects read-only status and never empties Notes', () => {
  const {show,view} = phoneList('Projects/A/Extras/Trash');
  view.emptyTrash = vi.fn();
  view.emptyNotesTrash = vi.fn();
  const project = {rootPath:'Projects/A'};
  expect(show(true,project)[0].disabled).toBe(true);
  const folder = new TFolder('Projects/A/Extras/Trash');
  folder.children.push(new TFile(folder.path + '/hidden.pdf'));
  view.app.vault.getAbstractFileByPath = () => folder;
  view.currentVisibleDocuments = [];
  const menu = show(true,project);
  expect(menu.map(item=>item.title)).toEqual(['Empty Trash…','Customize Sheet List']);
  expect(menu[0].disabled).toBe(false);
  menu[0].clickHandler();
  expect(view.emptyTrash).toHaveBeenCalledWith(project);
  expect(view.emptyNotesTrash).not.toHaveBeenCalled();
  expect(show(true,{...project,archived:true}).map(item=>item.title)).toEqual(['Customize Sheet List']);
});

it('orders each phone section by the parent list choice without writing into child preferences', () => {
  const {view, plugin} = phoneList('Notes/DEMO01');
  const sorts = {'Notes/DEMO01': {mode:'created',reverse:false}, 'Notes/DEMO01/Line': {mode:'title',reverse:false}};
  Object.assign(plugin.settings,{notesSorts:sorts});
  const a={title:'A', groupPath:'Notes/DEMO01/Line',file:{stat:{ctime:1}}};
  const b={title:'B', groupPath:'Notes/DEMO01/Line',file:{stat:{ctime:2}}};
  expect(view.sortNotesDocuments([a,b])).toEqual([b,a]);
  view.selectedGroupPath = 'Notes/DEMO01/Line';
  expect(view.sortNotesDocuments([b,a])).toEqual([a,b]);
  view.selectedGroupPath = 'Notes/DEMO01';
  view.isPhoneLayout = () => false;
  expect(view.sortNotesDocuments([b,a])).toEqual([a,b]);
});

it('keeps pin order across unpinned, mixed and fully pinned sections', () => {
  const { togglePin, view, add } = session();
  const rows = Array.from({length:16}, (_,i) => ({
    file:add('Notes/'+i+'.md'), groupPath:'G'+Math.floor(i/4), documentType:'markdown',
  }));
  expect(view.prioritizePins(rows,true)).toBe(rows);
  for (const i of [5,7,12,13,14,15]) togglePin(rows[i]!.file);
  const order = (grouped:boolean) => view.prioritizePins([...rows],grouped).map((r:typeof rows[number])=>rows.indexOf(r));
  expect(order(true)).toEqual([0,1,2,3,5,7,4,6,8,9,10,11,12,13,14,15]);
  expect(order(false)).toEqual([5,7,12,13,14,15,0,1,2,3,4,6,8,9,10,11]);
  expect([...view.pinnedGroups]).toEqual(['G1','G3']);
});
