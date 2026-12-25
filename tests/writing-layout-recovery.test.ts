import { getActiveViewOfType } from './mocks/obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownView, Platform, TFile } from 'obsidian';
import Plugin from '../src/main';
import { ManuscriptStudioSettingTab } from '../src/settings';
import { VIEW_TYPE_WRITER_LIBRARY, VIEW_TYPE_WRITER_SHEET_LIST } from '../src/constants';
import { VIEW_TYPE_WRITER_DASHBOARD } from '../src/views/dashboard-view';
import { WriterLibraryView } from '../src/views/library-view';
import { WriterSheetListView } from '../src/views/sheet-list-view';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function setup() {
  vi.stubGlobal('window', { requestAnimationFrame: (fn: Function) => fn() });
  vi.stubGlobal('document', {});
  vi.stubGlobal('Node', { DOCUMENT_POSITION_PRECEDING: 2 });
  const leaves: any[] = [];
  function editor(path: string, parent = {}, pinned = false) {
    const view = new MarkdownView();
    view.file = new TFile(path);
    Object.assign(view,{getViewData:()=> 'saved'});
    Object.assign(view.containerEl, { ownerDocument: document, closest: () => null, compareDocumentPosition: () => 2 });
    const leaf = { view, parent, getViewState: () => ({ pinned }), openFile: vi.fn(), detach: vi.fn() };
    leaves.push(leaf);
    return leaf;
  }
  const workspace = {
    getActiveViewOfType,
    activeLeaf: null as any, getActiveFile: () => workspace.activeLeaf.view.file,
    getLeavesOfType: (type: string) => leaves.filter(l => (l.view.getViewType?.() ?? 'markdown') === type),
    iterateAllLeaves: (fn: Function) => leaves.forEach(l => fn(l)),
    revealLeaf: vi.fn(async (leaf: any) => { workspace.activeLeaf = leaf; }),
    createLeafBySplit: vi.fn(() => editor('Notes/New.md')),
    leftSplit: { expand: vi.fn() }, rightSplit: { expand: vi.fn() },
  };
  const vault = {getAbstractFileByPath:(path:string)=>leaves.find(l=>l.view.file?.path===path)?.view.file,read:async()=> 'saved'};
  const plugin = new Plugin({ workspace,vault } as never, {} as never) as any;
  plugin.settings.notesFolder='Notes';
  const list = { parent: {}, view: new WriterSheetListView({} as never, plugin), detach: vi.fn() };
  const library = { view: new WriterLibraryView({} as never, plugin) };
  const inspector = { view: { getViewType: () => VIEW_TYPE_WRITER_DASHBOARD } };
  Object.assign(list.view.containerEl, { ownerDocument: document });
  Object.assign(list.view, { fitInitialSplit: vi.fn() });
  Object.assign(library.view, { refresh: vi.fn() });
  leaves.push(list, library, inspector);
  const behind = editor('Notes/Hidden.md', list.parent);
  const current = editor('Notes/Current.md');
  workspace.activeLeaf = list;
  Object.assign(plugin, {
    projectMode: { getProjectRoot: () => null },
    exitFocusMode: vi.fn(), syncDashboardSource: vi.fn(), updateStatusBar: vi.fn(),
    syncWritingLeafClasses: vi.fn(), scheduleWritingLeafClassSync: vi.fn(),
    syncVisibleLibrarySelection: vi.fn(), isOdysseyWritingFile: (f: TFile) => f.path.startsWith('Notes/'),
  });
  return { workspace, plugin, list, library, current, behind, editor, inspector, leaves };
}

describe('desktop writing layout recovery', () => {
  it('keeps targeting the independent editor after Sheets regains focus', async () => {
    const { plugin, workspace, list, current, behind } = setup();
    for (const name of ['A', 'B']) {
      workspace.activeLeaf = list;
      await plugin.openFile(new TFile('Notes/' + name + '.md'));
      expect(workspace.activeLeaf).toBe(current);
    }
    expect(current.openFile).toHaveBeenCalledTimes(2);
    expect(behind.openFile).not.toHaveBeenCalled();
    expect(workspace.createLeafBySplit).not.toHaveBeenCalled();
  });

  it('creates one editor on the right if only the list tab group remains', async () => {
    const { plugin, workspace, list, current, leaves } = setup();
    leaves.splice(leaves.indexOf(current), 1);
    await plugin.openFile(new TFile('Notes/A.md'));
    workspace.activeLeaf = list;
    await plugin.openFile(new TFile('Notes/B.md'));
    expect(workspace.createLeafBySplit).toHaveBeenCalledExactlyOnceWith(list, 'vertical', false);
  });

  it('recovers all four columns and only closes extra visible unpinned sheet panes', async () => {
    const { plugin, workspace, list, current, editor, inspector, behind, library } = setup();
    const extra = editor('Notes/Extra.md');
    const dirty = editor('Notes/Dirty.md');
    Object.assign(dirty.view,{getViewData:()=> 'unsaved'});
    const pinned = editor('Notes/Pinned.md', {}, true);
    const separate = editor('Notes/Window.md');
    Object.assign(separate.view.containerEl, { ownerDocument: {} });
    const other = editor('Outside/Other.md');
    const hidden = editor('Notes/Tab.md', current.parent);
    workspace.activeLeaf = current;
    await plugin.restoreWritingLayout();
    for (const leaf of [list, library, inspector, current]) expect(workspace.revealLeaf).toHaveBeenCalledWith(leaf);
    expect(workspace.activeLeaf).toBe(current);
    expect(library.view.refresh).toHaveBeenCalledWith(undefined, current.view.file!.path);
    expect(list.view.fitInitialSplit).toHaveBeenCalledWith(true, true);
    expect(extra.detach).toHaveBeenCalledOnce();
    for (const leaf of [dirty, pinned, separate, other, hidden, behind, current, list]) expect(leaf.detach).not.toHaveBeenCalled();
    expect(workspace.createLeafBySplit).not.toHaveBeenCalled();
    expect(plugin.syncDashboardSource).toHaveBeenCalledWith(current.view.file);
  });

  it('ignores markdown behind the list when checking the layout on startup', async () => {
    const { workspace, plugin } = setup();
    expect(await plugin.ensureEditorAfterSheetList()).toBe(false);
    expect(workspace.createLeafBySplit).not.toHaveBeenCalled();
  });

  it('moves only the list when the focused sheet shares its tab group', async () => {
    const { workspace, plugin, list, behind, leaves } = setup();
    workspace.activeLeaf = behind;
    const fresh = { view: list.view, parent: {}, setViewState: vi.fn() };
    workspace.createLeafBySplit.mockReturnValue(fresh as never);
    list.detach.mockImplementation(() => leaves.splice(leaves.indexOf(list), 1, fresh));
    await plugin.restoreWritingLayout();
    expect(workspace.createLeafBySplit).toHaveBeenCalledExactlyOnceWith(behind, 'vertical', true);
    expect(fresh.setViewState).toHaveBeenCalledWith({ type: VIEW_TYPE_WRITER_SHEET_LIST, active: false });
    expect(workspace.activeLeaf).toBe(behind);
    expect(behind.detach).not.toHaveBeenCalled();
  });

  it('refreshes an existing but unpainted sheet list in place', async () => {
    const { plugin, library, workspace } = setup();
    await plugin.restoreSheetList();
    expect(library.view.refresh).toHaveBeenCalledOnce();
    expect(workspace.createLeafBySplit).not.toHaveBeenCalled();
    expect(workspace.getLeavesOfType(VIEW_TYPE_WRITER_LIBRARY)).toHaveLength(1);
    expect(workspace.getLeavesOfType(VIEW_TYPE_WRITER_SHEET_LIST)).toHaveLength(1);
  });

  it('does not change a mobile workspace or a locked one', async () => {
    const { workspace, plugin } = setup();
    const previous = Platform.isMobile;
    try { Platform.isMobile = true; await plugin.restoreWritingLayout(); }
    finally { Platform.isMobile = previous; }
    plugin.lock = { isLocked: () => true };
    await plugin.restoreWritingLayout();
    expect(workspace.revealLeaf).not.toHaveBeenCalled();
  });
});

it('runs the desktop Settings action once and closes Settings after recovery', async () => {
  const obsidian = await import('obsidian');
  let click: () => Promise<void>;
  const disabled = vi.fn();
  class Row {
    settingEl = new obsidian.MockElement();
    nameEl = new obsidian.MockElement();
    descEl = new obsidian.MockElement();
    name = '';
    setName(name: string) { this.name = name; return this; }
    setDesc() { return this; }
    setHeading() { return this; }
    addText() { return this; }
    addToggle() { return this; }
    addDropdown() { return this; }
    addSlider() { return this; }
    addButton(fn: Function) {
      if (this.name === 'Restore default layout') fn({
        setButtonText(label: string) { expect(label).toBe('Restore'); return this; },
        setDisabled: disabled,
        onClick(handler: typeof click) { click = handler; },
      });
      return this;
    }
  }
  vi.spyOn(obsidian, 'Setting').mockImplementation(() => new Row() as never);
  vi.stubGlobal('document', { createElement: () => new obsidian.MockElement() });
  const setting = { close: vi.fn() };
  const plugin = { register: vi.fn(), settings: { importedThemes: [] }, lock: { hasPassword: () => false },
    t: (_: string, english: string) => english, restoreWritingLayout: vi.fn() };
  const tab = new ManuscriptStudioSettingTab({ setting } as never, plugin as never);
  Object.assign(tab.containerEl, {ownerDocument: document});
  Object.assign(tab, { displayHistory: vi.fn() });
  tab.renderOverview();
  await click!();
  expect(plugin.restoreWritingLayout).toHaveBeenCalledOnce();
  expect(setting.close).toHaveBeenCalledOnce();
  expect(disabled.mock.calls).toEqual([[true], [false]]);
});

describe('re-enabling Ulixes', () => {
  it('rebuilds missing panes without closing any editor or expanding a hidden dashboard',async()=>{
    const {workspace,plugin,leaves,current,behind}=setup();
    const old=Platform.isDesktopApp;
    try {
      Platform.isDesktopApp=true;
      leaves.splice(0,3);
      workspace.activeLeaf=current;
      plugin.activateLibrary=vi.fn();
      plugin.toggleDashboard=vi.fn();
      Object.assign(workspace.rightSplit,{collapsed:true});
      await plugin.resumeDesktopLibrary();
      expect(plugin.activateLibrary).toHaveBeenCalledOnce();
      expect(plugin.toggleDashboard).not.toHaveBeenCalled();
      expect(behind.detach).not.toHaveBeenCalled();
      expect(current.detach).not.toHaveBeenCalled();
    } finally {Platform.isDesktopApp=old;}
  });
  it('leaves unrelated notes and intact layouts alone',async()=>{
    const {workspace,plugin,leaves,current,editor}=setup();
    const old=Platform.isDesktopApp;
    try {
      Platform.isDesktopApp=true;
      plugin.activateLibrary=vi.fn();
      workspace.activeLeaf=current;
      await plugin.resumeDesktopLibrary();
      leaves.splice(0,3);
      workspace.activeLeaf=editor('Outside/Notes.md');
      await plugin.resumeDesktopLibrary();
      expect(plugin.activateLibrary).not.toHaveBeenCalled();
    } finally {Platform.isDesktopApp=old;}
  });
});

it('recovers from focus falling into Bookmarks only when the central active file is an Ulixes sheet',async()=>{
  const {workspace,plugin,leaves,current,editor}=setup();
  const old=Platform.isDesktopApp;
  try {
    Platform.isDesktopApp=true;
    leaves.splice(0,3);
    workspace.activeLeaf={view:{containerEl:{closest:()=>({}),ownerDocument:document},getViewType:()=>'bookmarks'}};
    plugin.activateLibrary=vi.fn();
    Object.assign(workspace.rightSplit,{collapsed:true});
    let central=current;
    Object.assign(workspace,{getMostRecentLeaf:()=>central,getActiveFile:()=>central.view.file});
    await plugin.resumeDesktopLibrary();
    expect(plugin.activateLibrary).toHaveBeenCalledOnce();
    central=editor('Outside/Notes.md');
    await plugin.resumeDesktopLibrary();
    expect(plugin.activateLibrary).toHaveBeenCalledOnce();
  } finally {Platform.isDesktopApp=old;}
});

describe('desktop entry from an ordinary note', () => {
  function desk() {
    const env = setup();
    const {workspace,plugin,library,list,current,editor} = env;
    const other = editor('Reference.md');
    const group = {children:[other]};
    other.parent = group;
    Object.assign(other.view, {getViewType:()=> 'markdown'});
    Object.assign(current.view, {getViewType:()=> 'markdown'});
    const prefs = new Map<string,boolean>();
    Object.assign(plugin.app, {
      loadLocalStorage:(key:string)=>prefs.get(key),
      saveLocalStorage:(key:string,value:boolean)=>prefs.set(key,value),
    });
    Object.assign(workspace, {
      activeLeaf:other, getLastOpenFiles:()=>[other.view.file!.path,current.view.file!.path],
      createLeafInParent:vi.fn(()=>editor('New.md',group)), requestSaveLayout:vi.fn(),
      setActiveLeaf:(leaf:any)=>workspace.activeLeaf=leaf,
    });
    Object.assign(workspace.rightSplit,{collapsed:false});
    Object.assign(library.view, {app:plugin.app,currentVisibleDocuments:[{file:current.view.file}]});
    const open = vi.fn(async(file:TFile,_search:unknown,_how:unknown,leaf:any)=>{
      plugin.navigationRequest++;
      leaf.view.file=file;
      leaf.view.containerEl.isConnected=true;
      workspace.activeLeaf=leaf;
    });
    Object.assign(plugin, {
      sheetListView:list.view, notesRepository:{trashPath:'Notes/Trash'}, openFile:open,
      revealLibrary:vi.fn(async()=>{workspace.activeLeaf=library;}),
      isOdysseyFile:plugin.isOdysseyWritingFile, lock:{isLocked:()=>false},
      pendingFirstEntry:{firstLibrary:false}, inspectorInitialized:true,
    });
    return {...env,other,group,open};
  }

  it('waits for unlock, restores the inspector behind Properties and keeps the original tab',async()=>{
    const {workspace,plugin,other,open,inspector,current}=desk();
    plugin.lock.isLocked=()=>true;
    await plugin.finishFirstEntry();
    expect(open).not.toHaveBeenCalled();
    plugin.lock.isLocked=()=>false;
    await plugin.finishFirstEntry();
    expect(open).toHaveBeenCalledWith(current.view.file,undefined,'preview',expect.anything());
    expect(workspace.revealLeaf).toHaveBeenCalledWith(inspector);
    expect(other.view.file!.path).toBe('Reference.md');
    expect(other.detach).not.toHaveBeenCalled();
    expect(other.openFile).not.toHaveBeenCalled();
    expect(plugin.entryReady).toBe(true);
  });
  it('reuses the sibling sheet for repeated icon clicks and respects a collapsed inspector',async()=>{
    const {plugin,workspace,group,current,open,inspector}=desk();
    current.parent=group;
    Object.assign(workspace.rightSplit,{collapsed:true});
    await Promise.all([plugin.activateLibrary(),plugin.activateLibrary()]);
    expect(open).toHaveBeenCalledExactlyOnceWith(current.view.file,undefined,'preview',current);
    expect(workspace.revealLeaf).not.toHaveBeenCalledWith(inspector);
  });
  it('keeps a native launch when disabled, while the explicit icon still works',async()=>{
    const {plugin,open}=desk();
    plugin.setRestoreDesktopWriting(false);
    await plugin.finishFirstEntry();
    expect(open).not.toHaveBeenCalled();
    await plugin.activateLibrary();
    expect(open).toHaveBeenCalledOnce();
  });
  it('does not steal focus after intervening user input during library loading',async()=>{
    const {plugin,open}=desk();
    plugin.revealLibrary.mockImplementation(async()=>{plugin.lastDockInput++;});
    await plugin.activateLibrary();
    expect(open).not.toHaveBeenCalled();
  });
  it('never uses recent paths to reopen missing, trashed or other-project files',()=>{
    const {library,editor,current}=desk();
    const rows=['Notes/Trash/Gone.md','Notes/Project.md','Notes/Fresh.md'].map(path=>({file:editor(path).view.file!}));
    const v=library.view as any;
    v.currentVisibleDocuments=[...rows,{file:current.view.file}];
    v.noteProjectOwners.set(rows[1].file.path,{});
    expect(v.desktopEntrySheet(['Notes/Deleted.md',rows[0].file.path,rows[1].file.path,current.view.file!.path])).toBe(current.view.file);
    expect(v.desktopEntrySheet([])).toBe(rows[2].file);
    v.currentVisibleDocuments=[];
    expect(v.desktopEntrySheet([])).toBeUndefined();
  });
});
