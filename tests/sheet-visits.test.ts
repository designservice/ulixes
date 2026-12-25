import { getActiveViewOfType } from './mocks/obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownView, Platform, TFile, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { VIEW_TYPE_WRITER_LIBRARY } from '../src/constants';
import { WriterLibraryView } from '../src/views/library-view';
import * as prompts from '../src/modals/prompts';
import { SheetVisits } from '../src/sheet-visits';
import { LibraryShortcuts } from '../src/library-shortcuts';

function session() {
  const a = new TFile('Notes/A.md'), b = new TFile('Projects/Book/B.md');
  const c = new TFile('External/C.md'), d = new TFile('Notes/D.md');
  const files = new Map([a,b,c,d].map(file => [file.path,file]));
  const view = new MarkdownView();
  const leaf = { view, openFile: vi.fn(async (file: TFile) => { view.file = file; }) };
  const app = {
    workspace: { revealLeaf: vi.fn(), getLeavesOfType: () => [], getActiveViewOfType, activeLeaf: leaf, getActiveFile: () => view.file },
    vault: { getAbstractFileByPath: (path: string) => files.get(path) },
    metadataCache: { getFileCache: () => ({}) },
    loadLocalStorage: () => null, saveLocalStorage: vi.fn(),
  };
  const plugin = new Plugin(app as never) as any;
  const shortcuts = new LibraryShortcuts(app as never, () => true, vi.fn());
  Object.assign(plugin, {
    shortcuts, canUseHistory: () => true, preferredWritingLeaf: () => leaf,
    syncVisibleLibrarySelection: vi.fn(), syncDashboardSource: vi.fn(),
    syncWritingLeafClasses: vi.fn(), scheduleWritingLeafClassSync: vi.fn(),
    updateStatusBar: vi.fn(), scheduleStatusUpdate: vi.fn(), refreshLibraryViews: vi.fn(),
  });
  vi.stubGlobal('window', { requestAnimationFrame: (cb: Function) => { cb(); return 1; } });
  const recent = () => shortcuts.opened().map(item => item.file);
  return { plugin, leaf, files, a,b,c,d, recent };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('native document navigation', () => {
  function nativeSession(extension: string) {
    const { plugin, leaf, recent } = session();
    const file = new TFile('Notes/Index.' + extension);
    const workspace = plugin.app.workspace;
    workspace.activeLeaf = { view: { getViewType: () => VIEW_TYPE_WRITER_LIBRARY } };
    workspace.setActiveLeaf = vi.fn();
    leaf.openFile.mockImplementation(async target => {
      Object.assign(leaf, { view: { file: target, getViewType: () => extension === 'base' ? 'bases' : 'canvas' } });
    });
    return { plugin, leaf, recent, file, workspace };
  }

  it.each(['base', 'canvas'])('activates a revealed %s without focusing a text editor or recording a sheet', async extension => {
    const { plugin, leaf, recent, file, workspace } = nativeSession(extension);
    await plugin.openFile(file);
    expect(workspace.setActiveLeaf).toHaveBeenCalledWith(leaf, { focus: false });
    expect(recent()).toEqual([]);
  });

  it('does not take focus back from another editor after reveal', async () => {
    const { plugin, file, workspace } = nativeSession('base');
    workspace.revealLeaf.mockImplementation(() => { workspace.activeLeaf = { view: new MarkdownView() }; });
    await plugin.openFile(file);
    expect(workspace.setActiveLeaf).not.toHaveBeenCalled();
  });

  it('respects phone Back while the native view is opening', async () => {
    const { plugin, file, workspace } = nativeSession('canvas');
    const previous = Platform.isPhone;
    try {
      Object.assign(Platform, { isPhone: true });
      workspace.revealLeaf.mockImplementation(() => { plugin.phoneInteraction += 1; });
      await plugin.openFile(file);
      expect(workspace.setActiveLeaf).not.toHaveBeenCalled();
    } finally {
      Object.assign(Platform, { isPhone: previous });
    }
  });

  it('does not activate a replaced Base in a reused pane', async () => {
    const { plugin, leaf, file, workspace } = nativeSession('base');
    workspace.revealLeaf.mockImplementation(() => { leaf.view.file = new TFile(file.path); });
    await plugin.openFile(file);
    expect(workspace.setActiveLeaf).not.toHaveBeenCalled();
  });
});

describe('active sheet visits', () => {
  it('keeps previews and edits out of both lists, and traverses without destroying Forward', async () => {
    const { plugin, leaf, a,b,c,d, recent } = session();
    await plugin.openFile(a);
    await plugin.openFile(b);
    await plugin.openFile(c, undefined, 'preview');
    plugin.recordEditorChange({}, c);
    expect(recent()).toEqual([b,a]);
    await plugin.moveVisit(leaf,-1);
    expect(leaf.view.file).toBe(b);
    expect(plugin.visitTarget(leaf,1)).toBeNull();
    await plugin.moveVisit(leaf,-1);
    expect(leaf.view.file).toBe(a);
    expect(recent()).toEqual([a,b]);
    await plugin.moveVisit(leaf,1);
    expect(leaf.view.file).toBe(b);
    expect(recent()).toEqual([b,a]);
    await plugin.moveVisit(leaf,-1);
    await plugin.openFile(d);
    expect(plugin.visitTarget(leaf,1)).toBeNull();
    expect(recent()).toEqual([d,a,b]);
    vi.spyOn(prompts, 'promptForConfirmation').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await plugin.clearRecent();
    expect(recent()).toEqual([d,a,b]);
    await plugin.clearRecent();
    expect(recent()).toEqual([]);
    expect(plugin.visitTarget(leaf,-1)).toBeUndefined();
  });

  it('counts a click on an already previewed file, and keeps revisits in order only in the trail', async () => {
    const { plugin, leaf, a,b, recent } = session();
    await plugin.openFile(a, undefined, 'preview');
    expect(recent()).toEqual([]);
    await plugin.openFile(a);
    expect(leaf.openFile).toHaveBeenCalledOnce();
    await plugin.openFile(b);
    await plugin.openFile(a);
    await plugin.openFile(a);
    expect(recent()).toEqual([a,b]);
    await plugin.moveVisit(leaf,-1);
    expect(leaf.view.file).toBe(b);
    expect(plugin.visitTarget(leaf,-1).file).toBe(a);
    expect(plugin.visitTarget(leaf,1).file).toBe(a);
  });

  it('restores the previous selection and Inspector if the editor rejects a click', async () => {
    const {plugin,leaf,a,b,recent} = session();
    await plugin.openFile(a);
    plugin.moveVisibleSheetSelection = vi.fn();
    leaf.openFile.mockRejectedValueOnce(new Error('unavailable'));
    await expect(plugin.openFile(b)).rejects.toThrow('unavailable');
    expect(plugin.moveVisibleSheetSelection).toHaveBeenLastCalledWith(a.path);
    expect(plugin.syncDashboardSource).toHaveBeenLastCalledWith(a);
    expect(recent()).toEqual([a]);
  });

  it('ignores failed, superseded and replaced files and follows original identities after renaming', async () => {
    const { plugin, leaf, a,b,c,d, files, recent } = session();
    leaf.openFile.mockRejectedValueOnce(new Error('open failed'));
    await expect(plugin.openFile(c)).rejects.toThrow('open failed');
    await Promise.all([plugin.openFile(d),plugin.openFile(a)]);
    expect(recent()).toEqual([a]);
    await plugin.openFile(b);
    await plugin.openFile(c);
    files.set(b.path,new TFile(b.path));
    files.delete(a.path);
    a.path = 'Notes/Renamed.md';
    files.set(a.path,a);
    expect(plugin.visitTarget(leaf,-1).file).toBe(a);
    plugin.canUseHistory = () => false;
    expect(plugin.visitTarget(leaf,-1)).toBeNull();
  });

  it('shares recents across editors while keeping independent cursors', async () => {
    const { plugin, leaf, a,b,c, recent } = session();
    const other = {view: Object.assign(new MarkdownView(),{file:c})};
    await plugin.openFile(a);
    await plugin.openFile(b);
    plugin.recordOpen(other,c,'open');
    expect(recent()).toEqual([c,b,a]);
    expect(plugin.visitTarget(other,-1)).toBeNull();
    expect(plugin.visitTarget(leaf,-1).file).toBe(a);
  });

  it('uses the same inclusion rule on mobile without replacing mobile navigation', async () => {
    const { plugin, leaf, a,b, recent } = session();
    const old = Platform.isMobile;
    try {
      Platform.isMobile = true;
      await plugin.openFile(a);
      await plugin.openFile(b, undefined, 'preview');
      plugin.recordEditorChange({}, b);
      expect(recent()).toEqual([a]);
      expect(plugin.visits.has(leaf)).toBe(false);
    } finally { Platform.isMobile = old; }
  });

  it('bounds each editor trail to the last hundred visits', () => {
    const trail = new SheetVisits();
    const files = Array.from({length:101},(_,i) => new TFile('Notes/'+i+'.md'));
    for (const file of files) trail.visit(file);
    expect(trail.destination(-1,null,file => file === files[0])).toBeNull();
    expect(trail.destination(-1,null,file => file === files[1])?.file).toBe(files[1]);
  });
});

function collectionSession() {
  const harness = session();
  const { plugin, leaf, a,b,c } = harness;
  const app = plugin.app;
  const library = new WriterLibraryView(new WorkspaceLeaf(),plugin) as any;
  const rows = [a,b,c].map(file => ({
    dataset:{sheetPath:file.path}, toggleClass:vi.fn(), setAttribute:vi.fn(),
    removeAttribute:vi.fn(), scrollIntoView:vi.fn(),
  }));
  library.app = app;
  library.selectedGroupPath = 'Notes';
  library.currentVisibleDocuments = [a,b,c].map(file => ({file}));
  library.noteProjectOwners.set(b.path,{rootPath:'Projects/Book'});
  library.contentEl.querySelectorAll = () => rows;
  const events = new Map<string,Function>();
  Object.assign(app.workspace,{
    getLeavesOfType: (type: string) => type === VIEW_TYPE_WRITER_LIBRARY ? [{view:library}] : [],
    on: (name:string, cb:Function) => events.set(name,cb),
  });
  app.vault.on = app.metadataCache.on = vi.fn();
  delete plugin.syncVisibleLibrarySelection;
  const enter = vi.fn(), reveal = vi.fn();
  Object.assign(plugin, {
    settings:{notesFolder:'Notes'}, registerEvent:vi.fn(), exitFocusModeOutsideWriting:vi.fn(),
    repository:{rootPath:'Projects',findProjectRoot:(f:TFile)=> f === b ? 'Projects/Book' : null},
    notesRepository:{listExternalRoots:()=>[{path:'External'}], externalRootFor:()=>null},
    projectMode:{isActive:()=>false, getProjectRoot:()=>null, enter},
    notebookNavigator:{reveal}, trackingOpens:true,
  });
  plugin.registerWorkspaceEvents();
  const emit = (file:TFile) => events.get('file-open')!(file);
  leaf.openFile.mockImplementation(async file => { leaf.view.file = file; emit(file); });
  return {...harness,library,enter,reveal,emit};
}

describe('navigation in collections', () => {
  it('keeps a phone tap in All, but follows a native project link or explicit navigation', () => {
    const {library, enter, emit, a, b} = collectionSession();
    const old = { isMobile: Platform.isMobile, isPhone: Platform.isPhone };
    try {
      Object.assign(Platform, {isMobile:true, isPhone:true});
      Object.assign(library, { mobilePane:'sheets', activeSheetPath:b.path });
      emit(b);
      emit(b);
      expect(enter).not.toHaveBeenCalled();
      expect(library.selectedGroupPath).toBe('Notes');
      library.activeSheetPath = a.path;
      emit(b);
      expect(enter).toHaveBeenCalledExactlyOnceWith('Projects/Book');
      library.activeSheetPath = b.path;
      library.mobilePane = 'groups';
      expect(library.selectCollectionMember(b,null)).toBe(false);
      library.mobilePane = 'sheets';
      library.currentVisibleDocuments = [{file:a}];
      expect(library.selectCollectionMember(b,null)).toBe(false);
    } finally { Object.assign(Platform,old); }
  });

  it.each([
    ['All',{}], ['Favorites',{filter:'favorite'}], ['Last 7 Days',{notesRecentOnly:true}],
    ['saved filter',{smart:{id:'key1',name:'Drafts'},searchTerm:'text',keywordFilter:'Draft'}],
  ] as const)('keeps %s and moves only the selection while navigating project, note and external sheets',async (_,state)=>{
    const {plugin,leaf,library,enter,reveal,emit,a,b,c,recent} = collectionSession();
    Object.assign(library,state);
    const results = library.currentVisibleDocuments;
    library.refresh = vi.fn();
    for (const file of [a,b,c]) await plugin.openFile(file);
    for (const [step,file] of [[-1,b],[-1,a],[1,b],[1,c]] as const) {
      await plugin.moveVisit(leaf,step);
      emit(file); // late native re-announcement after the explicit visit
      expect(library.selectedGroupPath).toBe('Notes');
      expect(library.activeSheetPath).toBe(file.path);
      expect(library.currentVisibleDocuments).toBe(results);
      expect(library).toMatchObject(state);
      expect(leaf.view.file).toBe(file);
      expect(plugin.syncDashboardSource).toHaveBeenLastCalledWith(file);
    }
    await plugin.fileFollowQueue;
    expect(enter).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
    expect(library.refresh).not.toHaveBeenCalled();
    expect(recent()).toEqual([c,b,a]);
  });

  it('lets the actual project take over after the filter stops matching',async()=>{
    const {plugin,library,enter,a,b} = collectionSession();
    library.smart = {id:'A'};
    await plugin.openFile(b);
    expect(enter).not.toHaveBeenCalled();
    library.currentVisibleDocuments = [{file:a}];
    await plugin.openFile(a);
    await plugin.moveVisit(plugin.app.workspace.activeLeaf,-1);
    expect(enter).toHaveBeenCalledExactlyOnceWith('Projects/Book');
  });

  it('keeps the library filter on metadata refresh of a borrowed project row',async()=>{
    const {plugin,library,b} = collectionSession();
    plugin.repository.listProjects = vi.fn(async()=>[]);
    library.render = vi.fn();
    library.smart = {id:'Across'};
    library.keywordFilter = 'draft';
    library.noteProjectOwners.set(b.path,{rootPath:'Projects/Book'});
    await library.refresh('Projects/Book',b.path);
    await library.refresh('Projects/Book');
    expect(library.activeSheetPath).toBe(b.path);
    expect(library.selectedGroupPath).toBe('Notes');
    expect(library.smart.id).toBe('Across');
    expect(library.keywordFilter).toBe('draft');
  });

  it('preserves a project-wide filter during a repaint without stealing the next project',async()=>{
    const {library,b} = collectionSession();
    const root = 'Projects/Book';
    Object.assign(library,{renderedProjectRoot:root,selectedProjectRoot:root,selectedGroupPath:root,
      projectFavoritesOnly:true,activateVisibleDocument:()=>false,refresh:vi.fn()});
    expect(library.selectCollectionMember(b,root)).toBe(true);
    expect(library.refresh).toHaveBeenCalledExactlyOnceWith(root,b.path);
    expect(library.selectCollectionMember(b,'Projects/Other')).toBe(false);
    expect(library.selectCollectionMember(new TFile(b.path),root)).toBe(false);
  });
});

it('does not reveal a late phone open over a new folder, but accepts a new tap on the same file', async () => {
  const old = Platform.isPhone;
  Object.assign(Platform, { isPhone: true });
  try {
    const { plugin, a, leaf } = session();
    let release!: () => void;
    const started = new Promise<void>(resolve => {
      leaf.openFile.mockImplementationOnce(async file => {
        await new Promise<void>(done => { release = done; resolve(); });
        leaf.view.file = file;
      });
    });
    const opening = plugin.openFile(a);
    await started;
    plugin.keepPhoneLibraryLocation();
    release();
    await opening;
    expect(plugin.isPhoneRestoration(a)).toBe(true);
    expect(plugin.app.workspace.revealLeaf).not.toHaveBeenCalled();
    await plugin.openFile(a);
    expect(plugin.isPhoneRestoration(a)).toBe(false);
    expect(plugin.app.workspace.revealLeaf).toHaveBeenCalledOnce();
  } finally { Object.assign(Platform, { isPhone: old }); }
});
