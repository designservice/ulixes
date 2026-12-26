import { afterEach, expect, it, vi } from 'vitest';
import { MockElement, Platform, TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import * as utils from '../src/utils';
import { ProjectModeController } from '../src/project-mode';
import { NotesRepository } from '../src/notes/notes-repository';
import { WritingRepository } from '../src/repository';
import { WriterLibraryView } from '../src/views/library-view';

afterEach(() => {
  Reflect.deleteProperty(Platform, 'isPhone');
  vi.unstubAllGlobals();
});

function library(phone: boolean, active: boolean) {
  Object.assign(Platform, { isPhone: phone });
  vi.stubGlobal('window', { setTimeout });
  vi.stubGlobal('document', { body: new MockElement(), createElement: () => new MockElement() });
  const folders = new Map<string, TFolder>();
  function folder(path: string, count = 0) {
    const group = new TFolder(path);
    folders.set(path, group);
    if (path) {
      group.parent = folders.get(path.split('/').slice(0, -1).join('/')) ?? null;
      group.parent?.children.push(group);
    }
    for (let i = 0; i < count; i++) {
      const file = new TFile(path + '/' + i + '.md');
      file.parent = group;
      group.children.push(file);
    }
    return group;
  }
  const vaultRoot = folder('');
  folder('Notes');
  folder('Notes/Inbox', 4);
  folder('Notes/A', 3);
  folder('Notes/B', 200);
  folder('Notes/Trash', 1);
  folder('Projects');
  const book = folder('Projects/Book');
  folder('Projects/Book/A', 2);
  folder('Projects/Book/B', 200);
  folder('Projects/Book/Extras');
  folder('Projects/Book/Extras/Trash', 1);
  folder('Projects/Book/Extras/Templates', 1);
  const cachedRead = vi.fn(async (_file: TFile) => 'a b');
  const app = {
    vault: { getRoot: () => vaultRoot, getAbstractFileByPath: (path: string) => folders.get(path), cachedRead },
    metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
  };
  const settings = { notesFolder: 'Notes', rootFolder: 'Projects' };
  const repository = new WritingRepository(app as never, () => settings as never);
  const notesRepository = new NotesRepository(app as never, () => 'Notes', () => 'Projects');
  const project = { rootPath: book.path };
  const plugin = {
    settings, repository, notesRepository,
    editorForLibrary: (): TFile | null => view.app.workspace.getActiveFile(),
    projectMode: { isActive: () => active, isEntering: () => false, getProjectRoot: () => active ? book.path : null },
    activateSheetList: async () => ({ renderFrom: (_view: unknown, _key: string, paint: Function) => paint(new MockElement()) }),
    t: (zh: string) => zh,
  };
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin as never) as any;
  // Keep navigation and both real repositories. Stub only DOM painting.
  view.renderedProjectRoot = active ? book.path : null;
  for (const name of ['renderGroups', 'renderNotesGroups', 'renderProjectHeader', 'renderStructureCornerToggle',
    'renderSheets', 'renderNoteSheets', 'trackScrolledState', 'commitStagedRender', 'renderPhoneBottomBar',
    'iconButton']) view[name] = vi.fn();
  const render = () => view.render([project], view.renderToken);
  return { render, view, book, cachedRead, repository, project, folder, app };
}

it.each([false, true])('counts words only on demand and only for the matching snapshot (project %s)', async active => {
  const { view, cachedRead, repository } = library(false, active);
  const notes = view.plugin.notesRepository as NotesRepository;
  const load = async () => active
    ? (await repository.listDocuments('Projects/Book/A', false, undefined, () => true))[0]!
    : (await notes.listDocuments('Notes/A', false, () => true))[0]!;
  const count = vi.spyOn(utils, 'countBodyWords');
  try {
    cachedRead.mockResolvedValue('---\na: b\n---\n---\n保留\n---\nabc');
    const first = await load();
    expect(count).not.toHaveBeenCalled();
    expect(first.words).toBe(3);
    expect(first.sheet?.words).toBe(3);
    expect(count).toHaveBeenCalledOnce();
    cachedRead.mockResolvedValue('---\na: b\n---\n---\n保留\n---\na b');
    if (active) repository.invalidateSheet(first.file.path);
    else notes.invalidateNote(first.file.path);
    expect((await load()).words).toBe(4);
    expect(first.words).toBe(3);
    expect(count).toHaveBeenCalledTimes(2);
  } finally {
    count.mockRestore();
  }
});

it('does not read manuscript bodies while browsing the phone project directory', async () => {
  const { render, cachedRead, view } = library(true, true);
  await render();
  expect(cachedRead).toHaveBeenCalledTimes(0);
  expect(view.renderPhoneBottomBar.mock.calls[0][1]).not.toHaveProperty('lead');
});

it('reads the selected Notes branch and counts Inbox without reading its files', async () => {
  const { view, render, cachedRead } = library(false, false);
  view.selectedGroupPath = 'Notes/A';
  await render();
  expect(cachedRead).toHaveBeenCalledTimes(3);
  expect(view.noteCountsByGroup.get('Notes/Inbox')).toBe(4);
  expect(view.renderNoteSheets.mock.calls[0][1]).toHaveLength(3);
});

it.each([true, false])('opens only direct project children (phone %s)', async (phone) => {
  const { view, render, cachedRead } = library(phone, true);
  view.mobilePane = 'sheets';
  await render();
  expect(cachedRead).toHaveBeenCalledTimes(2);
  expect(view.renderSheets.mock.calls[0][1]).toHaveLength(2);
});

it('keeps project documents in All with their owners and excludes both trash locations and templates', async () => {
  const { view, render, project } = library(false, false);
  await render();
  expect(view.renderNoteSheets.mock.calls[0][1]).toHaveLength(409);
  expect(view.noteProjectOwners.get('Projects/Book/B/0.md')).toBe(project);
  view.selectedGroupPath = 'Notes/Trash';
  await render();
  expect(view.renderNoteSheets.mock.calls[1][1]).toHaveLength(1);
});

it.each(['search', 'favorites'])('retains project-wide %s without reading Trash', async (mode) => {
  const { view, render, cachedRead } = library(true, true);
  view.mobilePane = 'sheets';
  if (mode === 'search') view.phoneSearchOrigin = 'project';
  else view.projectFavoritesOnly = true;
  await render();
  expect(cachedRead).toHaveBeenCalledTimes(203);
  expect(cachedRead.mock.calls.some(([file]) => file.path.includes('/Trash/'))).toBe(false);
});

it('never creates a folder when viewing an empty archived project', async () => {
  const { render, book, project, repository } = library(false, true);
  book.children = [];
  Object.assign(project, { archived: true });
  const fallback = vi.spyOn(repository, 'defaultMainGroup').mockResolvedValue('Projects/Book/Content');
  await render();
  expect(fallback).not.toHaveBeenCalled();
});

it('shows unfiled native documents, but not the project descriptor', () => {
  const { book, repository } = library(true, true);
  book.children.push(new TFile(book.path + '/_project.md'));
  expect(repository.hasDirectDocuments(book.path)).toBe(false);
  book.children.push(new TFile(book.path + '/Index.base'));
  expect(repository.hasDirectDocuments(book.path)).toBe(true);
});

it('updates word counts when an edit preserves timestamps and byte length', async () => {
  const { cachedRead, repository } = library(false, true);
  const file = new TFile('Projects/Book/A/0.md');
  expect((await repository.getSheet(file))?.words).toBe(2);
  cachedRead.mockResolvedValue('abc');
  expect((await repository.getSheet(file))?.words).toBe(1);
});

it('follows a nested document when the parent project group shows only its direct files', async () => {
  const { view, book } = library(false, true);
  view.selectedProjectRoot = book.path;
  view.selectedGroupPath = book.path;
  await view.refresh(book.path, book.path + '/B/0.md');
  expect(view.selectedGroupPath).toBe(book.path + '/B');
  expect(view.renderSheets.mock.calls[0][1]).toHaveLength(200);
});

it('creates Content only on explicit creation in an empty project', async () => {
  const { book, repository } = library(false, true);
  book.children = [];
  const target = book.path + '/Content';
  const group = vi.spyOn(repository, 'defaultMainGroup').mockResolvedValue(target);
  const file = new TFile(target + '/New.md');
  const create = vi.spyOn(repository, 'createDocument').mockResolvedValue(file);
  const plugin = new Plugin({} as never);
  Object.assign(plugin, { repository, t: (zh: string) => zh, waitForMetadata: vi.fn(),
    refreshLibraryViews: vi.fn(), openFile: vi.fn() });
  expect(await plugin.createLibraryDocumentFromUi('project', book.path, book.path, 'markdown')).toBe(file);
  expect(group).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledWith(book.path, target, expect.any(String), 'markdown', 'draft');
});

it('reuses Project previews for All but refreshes the exact sheet on a same-size edit', async () => {
  const { render, view, repository, cachedRead } = library(false, false);
  await render();
  const count = cachedRead.mock.calls.length;
  await render();
  expect(cachedRead).toHaveBeenCalledTimes(count);
  const path = 'Projects/Book/A/0.md';
  cachedRead.mockResolvedValue('abc');
  repository.invalidateSheet(path);
  await render();
  expect(cachedRead).toHaveBeenCalledTimes(count + 1);
  const doc = view.renderNoteSheets.mock.calls.at(-1)[1].find((d: any) => d.file.path === path);
  expect(doc.words).toBe(1);
  expect(doc.title).toBe('abc');
  cachedRead.mockResolvedValue('a b');
  expect((await repository.getSheet(doc.file))?.words).toBe(2);
  expect((await repository.listSheets('Projects/Book/A'))[0]?.words).toBe(2);
});

it('superseded large Project and Notes requests stop after the in-flight batch', async () => {
  const { view, repository, cachedRead } = library(false, false);
  let alive = true;
  const pending = repository.listDocuments('Projects/Book/B', true, undefined, () => alive);
  alive = false;
  expect(await pending).toEqual([]);
  expect(cachedRead).toHaveBeenCalledTimes(12);
  alive = true;
  const more = view.plugin.notesRepository.listDocuments('Notes/B', true, () => alive);
  alive = false;
  expect(await more).toEqual([]);
  expect(cachedRead).toHaveBeenCalledTimes(24);
});

it('retains identical search results only within the same mounted list and never on clear', () => {
  const { view } = library(false, false);
  const doc = {};
  view.pendingListCrossfade = 'search';
  view.searchTerm = '星';
  expect(view.updateVisibleDocuments([doc], true)).toBe(false);
  view.searchTerm = '星际';
  expect(view.updateVisibleDocuments([doc], true)).toBe(true);
  expect(view.updateVisibleDocuments([doc], false)).toBe(false);
  expect(view.updateVisibleDocuments([{}], true)).toBe(false);
  view.searchTerm = '';
  expect(view.updateVisibleDocuments(view.currentVisibleDocuments, true)).toBe(false);
});

for (const project of [true, false]) {
  const path = project ? 'Projects/Book/A' : 'Notes/A';
  it.each([429, 768, 800, 1200])('reuses every warm preview and keeps equal-key order in ' + path + ' (%i)', async count => {
    const { view, repository, cachedRead } = library(false, project);
    const notes = view.plugin.notesRepository;
    const group = notes.app.vault.getAbstractFileByPath(path) as TFolder;
    group.children = Array.from({ length: count }, (_, i) => {
      const file = new TFile(path + '/' + i + '.md');
      file.parent = group;
      return file;
    });
    const list = () => project ? repository.listDocuments(path, false, undefined, () => true)
      : notes.listDocuments(path, false, () => true);
    for (let pass = 0; pass < 3; pass++) {
      cachedRead.mockClear();
      const rows = await list();
      expect(rows.map((r: any) => r.file.path)).toEqual(group.children.map(f => f.path));
      expect(cachedRead).toHaveBeenCalledTimes(pass === 0 ? count : Math.max(0, count - 768));
    }
  });

  it('isolates a failed vault read in ' + path + ', then retries only that sheet', async () => {
    const { view, render, cachedRead, repository } = library(true, project);
    view.mobilePane = 'sheets';
    view.selectedGroupPath = path;
    const paint = project ? view.renderSheets : view.renderNoteSheets;
    const failed = path + '/0.md';
    cachedRead.mockImplementation(async f => {
      if (f.path === failed) throw new Error('not downloaded');
      return 'a b';
    });
    await render();
    const rows = paint.mock.calls.at(-1)[1];
    expect(rows).toHaveLength(project ? 1 : 2);
    expect(rows.every((r: any) => r.file.path !== failed)).toBe(true);
    expect(view.unavailableSheets).toBe(1);
    const list = new MockElement();
    view.renderRetry(list);
    expect(list.children[0]?.children[0]?.textContent).toContain('1');
    if (!project) expect(view.canReorderNoteDocument(rows[0], rows)).toBe(false);
    const strict = project ? repository.listSheets(path) : view.plugin.notesRepository.listNotes(path);
    await expect(strict).rejects.toThrow('not downloaded');
    cachedRead.mockClear().mockResolvedValue('recovered');
    const refresh = vi.spyOn(view, 'refresh').mockImplementation(render);
    list.children[0]!.children[1]!.click();
    await refresh.mock.results[0]!.value;
    expect(view.unavailableSheets).toBe(0);
    expect(paint.mock.calls.at(-1)[1]).toHaveLength(rows.length + 1);
    expect(cachedRead.mock.calls.map(([f]) => f.path)).toEqual([failed]);
  });
}

it('reports unavailable sheets across both repositories in All without hiding the Inbox count', async () => {
  const { view, render, cachedRead } = library(false, false);
  cachedRead.mockImplementation(async f => {
    if (['Notes/Inbox/0.md', 'Projects/Book/A/0.md'].includes(f.path)) throw new Error('offline');
    return 'a b';
  });
  await render();
  expect(view.unavailableSheets).toBe(2);
  expect(view.noteCountsByGroup.get('Notes/Inbox')).toBe(4);
  expect(view.renderNoteSheets.mock.calls[0][1]).toHaveLength(407);
});

it('keeps previews for later projects when All walks ten separate project folders', async () => {
  const { view, folder, cachedRead } = library(false, false);
  const projects = Array.from({ length: 10 }, (_, i) => {
    const project = folder('Projects/More' + i);
    folder(project.path + '/Chapters', 120);
    return { rootPath: project.path };
  });
  for (let pass = 0; pass < 3; pass++) {
    cachedRead.mockClear();
    await view.render(projects, view.renderToken);
    expect(view.renderNoteSheets.mock.calls.at(-1)[1]).toHaveLength(1407);
    const reads = cachedRead.mock.calls.filter(([f]) => f.path.startsWith('Projects/'));
    expect(reads).toHaveLength(pass === 0 ? 1200 : 432);
  }
});

it('enters a desktop Project with its first readable draft and preserves an already open editor', async () => {
  const { book, app, repository, cachedRead } = library(false, true);
  let active: TFile | null = null;
  const controller = new ProjectModeController({
    app: { ...app, workspace: { getActiveFile: () => active } },
    repository, notebookNavigator: { decorateProject: async () => {} },
    openFile: async (file: TFile) => { active = file; },
    exitFocusMode: vi.fn(), activateProjectNavigator: vi.fn(), syncWritingLeafClasses: vi.fn(),
    t: (zh: string) => zh,
  } as never);
  cachedRead.mockImplementation(async file => {
    if (file.path.endsWith('/0.md')) throw new Error('offline');
    return 'body';
  });
  expect(await controller.enter(book.path)).toBe(true);
  expect(active).toMatchObject({ path: book.path + '/A/1.md' });
  expect(cachedRead.mock.calls.map(([file]) => file.path).sort()).toEqual([book.path + '/A/0.md', book.path + '/A/1.md']);
  cachedRead.mockClear().mockRejectedValue(new Error('offline'));
  expect(await controller.enter(book.path)).toBe(true);
  expect(cachedRead).not.toHaveBeenCalled();
});

it.each([false,true])('uses the same selected external roots for All, previews and global search (phone %s)',async phone => {
  const {view,folder,render,cachedRead} = library(phone,false);
  folder('Articles',1);
  folder('Articles/Interviews',2);
  folder('Unrelated',2);
  folder('_Ulixes Filters',1);
  Object.assign(view.plugin.settings,{globalExternalFolders:['Articles','Articles','Missing','_Ulixes Filters','Projects','Notes']});
  view.mobilePane = 'sheets';
  view.searchVisible = true;
  view.searchTerm = 'a';
  await render();
  const rows = view.renderNoteSheets.mock.lastCall[1];
  expect(rows).toHaveLength(412);
  const paths = (docs:any[]) => docs.map(r => r.file.path).sort();
  expect(paths(await view.filterPreview({group:'Notes',project:null},()=>true))).toEqual(paths(rows));
  expect(view.showsNoteInCurrentScope('Articles/Interviews/0.md')).toBe(true);
  expect(view.showsNoteInCurrentScope('Unrelated/0.md')).toBe(false);
  expect(cachedRead.mock.calls.some(([file])=>file.path.startsWith('Unrelated/'))).toBe(false);
  expect(paths(rows).filter(path=>path.startsWith('Articles/'))).toHaveLength(3);
  expect(view.noteProjectOwners.size).toBe(202);
  view.plugin.settings.includeProjectsInGlobalFilters=false;
  await render();
  expect(view.noteProjectOwners.size).toBe(0);
  expect(view.renderNoteSheets.mock.lastCall[1]).toHaveLength(210);
  expect(await view.filterPreview({group:'Notes',project:null,notesOnly:true},()=>true)).toHaveLength(207);
  expect(await view.filterPreview({group:'Articles',project:null},()=>true)).toHaveLength(3);
  view.plugin.settings.globalExternalFolders=[];
  await render();
  expect(view.renderNoteSheets.mock.lastCall[1]).toHaveLength(207);
});

it('includes recent external sheets only from selected folders without reading bodies on the phone home screen',async()=>{
  const {view,folder,render,cachedRead} = library(true,false);
  const root=folder('Shared',2);
  (root.children[0] as TFile).stat.mtime=Date.now();
  Object.assign(view.plugin.settings,{globalExternalFolders:['Shared'],includeProjectsInGlobalFilters:false});
  view.mobilePane='groups';
  await render();
  expect(cachedRead).not.toHaveBeenCalled();
  view.mobilePane='sheets';
  view.notesRecentOnly=true;
  await render();
  expect(view.renderNoteSheets.mock.lastCall[1].map((r:any)=>r.file.path)).toEqual(['Shared/0.md']);
  expect(cachedRead.mock.calls.some(([file])=>file.path.startsWith('Projects/'))).toBe(false);
});

it('keeps the All fold separate from Notes and reveals a newly moved global filter',()=>{
  const {view}=library(false,false);
  const row=(dataset:Record<string,string>)=>({dataset,hidden:false});
  const all=row({groupDepth:'0',groupPath:'Notes',hasChildren:'true'});
  const global=row({groupDepth:'1',filterId:'global'});
  const notes=row({groupDepth:'0',filterId:'local'});
  const nav={querySelectorAll:()=>[all,global,notes]};
  view.collapsedGroupPaths.add('Notes');
  view.revealLocation({group:'Notes',notesOnly:true});
  view.applyCollapsedGroupVisibility(nav);
  expect([all.hidden,global.hidden,notes.hidden]).toEqual([false,true,false]);
  view.revealLocation({group:'Notes'});
  view.applyCollapsedGroupVisibility(nav);
  expect(global.hidden).toBe(false);
});

it('tracks explicit external choices through renames and removes stale choices after deletion', async()=>{
  const {app,folder,view}=library(false,false);
  folder('Shared');folder('Renamed');
  const plugin = new Plugin(app as never,{} as never) as any;
  Object.assign(plugin,{notesRepository:view.plugin.notesRepository,saveSettings:vi.fn(),refreshLibraryViews:vi.fn()});
  await expect(plugin.setGlobalExternalFolder('Notes',true)).rejects.toThrow();
  await plugin.setGlobalExternalFolder('Shared',true);
  expect(plugin.settings.globalExternalFolders).toEqual(['Shared']);
  plugin.moveFolderPreferencesInMemory('Shared','Renamed');
  expect(plugin.settings.globalExternalFolders).toEqual(['Renamed']);
  await plugin.removeFolderPreferences('Renamed');
  expect(plugin.settings.globalExternalFolders).toEqual([]);
  plugin.saveSettings.mockRejectedValueOnce(new Error('offline'));
  await expect(plugin.setGlobalExternalFolder('Shared',true)).rejects.toThrow('offline');
  expect(plugin.settings.globalExternalFolders).toEqual([]);
});

it('search from an external group or Notes covers all live roots, while project search stays inside the project',async()=>{
  const {view,folder,app,cachedRead,project} = library(false,false);
  folder('Research');
  folder('Research/2023',1);
  folder('Other',1);
  folder('Projects/Old',1);
  folder('_assets',1);
  folder('.private',1);
  cachedRead.mockImplementation(async f => '# Title\n' + 'A'.repeat(650) + (f.path.startsWith('Research/') ? '山间日落' : ''));
  view.app=app;
  view.plugin.settings.globalExternalFolders=[];
  view.plugin.settings.includeProjectsInGlobalFilters=false;
  view.plugin.repository.listProjects=async()=>[{...project,name:"Book"},{rootPath:"Projects/Old",name:"Old",archived:true}];
  const {QuickSearchModal} = await import('../src/modals/quick-search');
  const {quickMatches} = await import('../src/quick-search');
  let modal:any;
  const proto=QuickSearchModal.prototype as any;
  proto.open=function(){ modal=this; };
  try {
    view.selectedGroupPath='Research';
    view.openQuickSearch();
    expect(modal.label).toBe('文库');
    expect(cachedRead).not.toHaveBeenCalled();
    const global=await modal.load(()=>true);
    expect(global.documents).toHaveLength(411);
    expect(quickMatches(global,'正文:山间日落',modal.body)[0]).toMatchObject({
      section:'其他文件夹',label:'Research › 2023',document:{file:{path:'Research/2023/0.md'}}});
    expect(global.groups).toContainEqual(expect.objectContaining({path:'Projects/Book/B',section:'项目'}));
    expect(global.documents.some((r:any)=>r.file.path.startsWith('Other/'))).toBe(true);
    expect(cachedRead.mock.calls.some(([file])=>/^(?:_assets|\.private|Projects\/Old)\/|\/(?:Extras|Trash)\//.test(file.path))).toBe(false);
    view.selectedGroupPath='Notes';
    view.openQuickSearch();
    const notes=await modal.load(()=>true);
    expect(quickMatches(notes,'山间日落',modal.body)).toHaveLength(1);
    expect(notes.documents).toHaveLength(global.documents.length);
    expect(view.plugin.settings.globalExternalFolders).toEqual([]);
    expect(view.plugin.settings.includeProjectsInGlobalFilters).toBe(false);
    expect(cachedRead.mock.calls.filter(([f])=>f.path.startsWith('Research/'))).toHaveLength(1);
    view.renderedProjectRoot=project.rootPath;
    view.selectedGroupPath='Projects/Book/A';
    view.quickProjectName='Book';
    view.openQuickSearch();
    expect(modal.label).toBe('Book');
    const local=await modal.load(()=>true);
    expect(local.documents).toHaveLength(202);
    expect(local.documents.every((r:any)=>r.file.path.startsWith('Projects/Book/'))).toBe(true);
    expect(quickMatches(local,'山间日落',modal.body)).toEqual([]);
  } finally { delete proto.open; }
});

it.each([false,true])('phone search covers the library except inside a project (active %s), then restores the folder',async active=>{
  const {view,folder,render}=library(true,active);
  folder('Research',1);
  folder('Other',1);
  view.plugin.settings.includeProjectsInGlobalFilters=false;
  view.plugin.settings.globalExternalFolders=[];
  view.refresh=vi.fn();
  view.mobilePane='sheets';
  const from=active?'Projects/Book/A':'Research';
  view.selectedGroupPath=from;
  view.openPhoneSearch();
  view.searchTerm='a';
  await render();
  const docs=(active?view.renderSheets:view.renderNoteSheets).mock.lastCall[1];
  expect(docs).toHaveLength(active?202:411);
  const paths=new Set(docs.map((r:any)=>r.groupPath));
  expect(paths.has('Projects/Book/B')).toBe(true);
  expect(paths.has('Other')).toBe(!active);
  expect(paths.has('Notes/A')).toBe(!active);
  expect(paths.has('Projects/Book/Extras/Templates')).toBe(false);
  view.plugin.settings.showMaterialsInLibrary=false;
  const material={...docs[0],sheet:{...docs[0].sheet,kind:'material'}};
  expect(view.filteredDocuments([material])).toHaveLength(1);
  view.closePhoneSearch();
  expect(view.filteredDocuments([material])).toHaveLength(0);
  expect(view.selectedGroupPath).toBe(from);
  expect(view.searchVisible).toBe(false);
});

it('only follows the latest desktop folder and never clears the editor on a failed read or a phone',async()=>{
  const {view,app}=library(false,false);
  const first=new TFile('Notes/A/1.md'),last=new TFile('Notes/A/2.md');
  view.app={...app,vault:{getAbstractFileByPath:(path:string)=>path===last.path?last:first}};
  view.plugin.openFile=vi.fn();
  view.plugin.clearFolderEditor=vi.fn();
  view.activateVisibleDocument=vi.fn();
  let release!:()=>void;
  view.plugin.repository.listProjects=async()=>[];
  view.render=async()=>{
    if(view.selectedGroupPath==='Notes/B') await new Promise<void>(resolve=>{release=resolve;});
    else view.currentVisibleDocuments=view.selectedGroupPath==='Notes/A'?[{file:first},{file:last}]:[];
  };
  view.selectedGroupPath='Notes/B';
  const stale=view.browseFolder();
  await Promise.resolve();
  view.selectedGroupPath='Notes/A';
  await view.browseFolder();
  release();
  await stale;
  expect(view.plugin.openFile.mock.calls).toEqual([[first,undefined,'preview']]);
  view.folderSheets.set('Notes/A',last);
  await view.browseFolder();
  expect(view.plugin.openFile).toHaveBeenLastCalledWith(last, undefined, 'preview');
  view.selectedGroupPath='Notes/Empty';
  view.unavailableSheets=1;
  await view.browseFolder();
  expect(view.plugin.clearFolderEditor).not.toHaveBeenCalled();
  view.unavailableSheets=0;
  await view.browseFolder();
  expect(view.plugin.clearFolderEditor).toHaveBeenCalledTimes(1);
  Object.assign(Platform,{isPhone:true});
  await view.browseFolder();
  expect(view.plugin.clearFolderEditor).toHaveBeenCalledTimes(1);
});

it('does not sort external roots per row or evict later folders before searching them', async () => {
  const {view,folder,cachedRead}=library(false,false);
  const roots=Array.from({length:40},(_,i)=>folder('Archive'+i,15).path);
  Object.assign(view.plugin.settings,{globalExternalFolders:roots,includeProjectsInGlobalFilters:false});
  const list=vi.spyOn(view.plugin.notesRepository,'listExternalRoots');
  for(let pass=0;pass<3;pass++) {
    list.mockClear();
    cachedRead.mockClear();
    const docs=await view.rootDocuments(false,()=>true);
    expect(docs).toHaveLength(807);
    expect(list).toHaveBeenCalledTimes(1);
    expect(cachedRead.mock.calls.some(([f])=>f.path.startsWith('Notes/Trash/'))).toBe(false);
    expect(cachedRead).toHaveBeenCalledTimes(pass===0 ? 807 : 807-768);
  }
});

it('validates external folders against the live vault even if a sheet is cached',async()=>{
  const {view,folder}=library(false,false);
  const repo=view.plugin.notesRepository;
  const root=folder('Drafts',1);
  const file=root.children[0];
  await expect(repo.getNote(file)).resolves.toBeTruthy();
  root.parent=null;
  await expect(repo.getNote(file)).rejects.toThrow('outside Notes');
  for (const blocked of ['.secret','_assets','Projects','Notes']) {
    if (blocked.startsWith('.') || blocked.startsWith('_')) folder(blocked);
    expect(repo.externalRootFor(blocked+'/a.md')).toBeNull();
  }
});

it('keeps nested sheets in the shared Trash under Ulixes chrome but out of history',async()=>{
  const {view,app}=library(false,false);
  const plugin=new Plugin(app as never,{} as never) as any;
  plugin.settings={notesFolder:'Ulixes/Notes',rootFolder:'Ulixes/Projects'};
  plugin.repository=new WritingRepository(app as never,()=>plugin.settings);
  plugin.notesRepository=new NotesRepository(app as never,()=>plugin.settings.notesFolder,()=>plugin.settings.rootFolder);
  plugin.history={};
  const file=new TFile('Ulixes/Trash/Deleted/Story.md');
  expect(plugin.isOdysseyWritingFile(file)).toBe(true);
  expect(plugin.canUseHistory(file)).toBe(false);
  Object.assign(view.plugin,{notesRepository:plugin.notesRepository,settings:plugin.settings});
  Object.assign(view,{filter:'favorite',selectedGroupPath:'Ulixes/Notes',activateVisibleDocument:()=>false,refresh:vi.fn()});
  await view.followNote(file);
  expect(view.selectedGroupPath).toBe('Ulixes/Trash');
  expect(view.filter).toBe('all');
  expect(view.activeSheetPath).toBe(file.path);
  await view.showNotes(file);
  expect(view.selectedGroupPath).toBe('Ulixes/Trash');
});

it('remembers All, week and Favorites independently and does not auto-enter projects',async()=>{
  const {view,app}=library(false,false);
  const files=[new TFile('Notes/one.md'),new TFile('Notes/two.md'),new TFile('Projects/Book/three.md')];
  view.selectedGroupPath='Notes';
  view.app={...app,vault:{getAbstractFileByPath:(path:string)=>files.find(f=>f.path===path)}};
  view.plugin.openFile=vi.fn();
  view.plugin.clearFolderEditor=vi.fn();
  view.activateVisibleDocument=vi.fn();
  view.noteProjectOwners.set(files[2]!.path,{rootPath:'Projects/Book'});
  view.plugin.repository.listProjects=async()=>[];
  view.render=async()=>{view.currentVisibleDocuments=files.map(file=>({file})).reverse();};
  view.folderSheets.set('Notes',files[0]);
  view.notesRecentOnly=true;
  const week=view.selectionKey('Notes');
  await view.browseFolder();
  expect(view.plugin.openFile).toHaveBeenLastCalledWith(files[1], undefined, 'preview');
  view.notesRecentOnly=false;
  view.filter='favorite';
  expect(view.selectionKey('Notes')).not.toBe(week);
  await view.browseFolder();
  expect(view.plugin.openFile).toHaveBeenLastCalledWith(files[1], undefined, 'preview');
  view.filter='all';
  await view.browseFolder();
  expect(view.plugin.openFile).toHaveBeenLastCalledWith(files[0], undefined, 'preview');
  const previous=files[0]!.path;
  files[0]!.path='Notes/Trash/one.md';
  view.onSheetRenamed(previous,files[0]);
  files.splice(0,2);
  await view.refreshAfterRemoval(new TFile('Notes/Trash/one.md'),previous);
  expect(view.plugin.clearFolderEditor).toHaveBeenCalledOnce();
});

it('opens phone Library search from history alone, then searches all matching sheets',async()=>{
  const {view,app,render,cachedRead}=library(true,false);
  const file=app.vault.getAbstractFileByPath('Notes/A')!.children[0] as TFile;
  Object.assign(view,{mobilePane:'sheets',selectedGroupPath:'Notes',phoneSearchOrigin:'notes',searchVisible:true});
  view.plugin.shortcuts={opened:()=>[{file,time:1}]};
  await render();
  expect(cachedRead).toHaveBeenCalledTimes(1);
  expect(view.renderNoteSheets.mock.lastCall[1].map((d:any)=>d.file)).toEqual([file]);
  view.searchTerm='a';
  await render();
  expect(view.renderNoteSheets.mock.lastCall[1]).toHaveLength(409);
});

it('reuses a navigation tree until a folder changes, without caching operational reads', async () => {
  const {view,folder}=library(false,false);
  const notes=view.plugin.notesRepository;
  const first=await notes.listGroups('Notes',true);
  expect(await notes.listGroups('Notes',true)).toBe(first);
  folder('Notes/Recovered');
  expect(await notes.listGroups('Notes')).toContainEqual(expect.objectContaining({path:'Notes/Recovered'}));
  notes.invalidateDirectories();
  expect(await notes.listGroups('Notes',true)).toContainEqual(expect.objectContaining({path:'Notes/Recovered'}));
});

it('orders whole subtrees by the saved sibling order and separates numeric name ties', () => {
  const {view}=library(false,false);
  view.selectedGroupPath='Notes/A';
  view.plugin.settings.navigationOrders={'folder:Notes/A':['Notes/A/Z','Notes/A/B']};
  const rows=['B','01','1','Z/Leaf','Z','01','1'].map((name,i)=>({
    groupPath:'Notes/A/'+name,order:i,title:String(i),file:{path:String(i),stat:{mtime:i}},
  }));
  const sorted=view.sortNotesDocuments(rows);
  expect(sorted.map((r:any)=>r.groupPath.slice(8))).toEqual(['Z','Z/Leaf','B','01','01','1','1']);
  expect(rows[0].groupPath).toBe('Notes/A/B');
});

it('uses a warm preview for project counters, but changes and operations still read fresh content', async () => {
  const {repository,cachedRead}=library(false,true);
  const [row]=await repository.listDocuments('Projects/Book/A',false,undefined,()=>true);
  cachedRead.mockClear().mockResolvedValue('one');
  expect((await repository.getSheet(row!.file,undefined,true))?.words).toBe(2);
  expect(cachedRead).not.toHaveBeenCalled();
  expect((await repository.getSheet(row!.file))?.words).toBe(1);
  repository.invalidateSheet(row!.file.path);
  expect((await repository.getSheet(row!.file,undefined,true))?.words).toBe(1);
  expect(cachedRead).toHaveBeenCalledTimes(2);
});

it('reselects the current folder when an older native preview is still opening', async()=>{
  const {view}=library(false,false);
  const file=new TFile('Notes/A/1.md');
  view.app={vault:{getAbstractFileByPath:()=>file},workspace:{getActiveFile:()=>file}};
  view.selectedGroupPath='Notes/A';
  view.plugin.repository.listProjects=async()=>[];
  view.render=async()=>{view.currentVisibleDocuments=[{file}];};
  view.activateVisibleDocument=()=>true;
  view.plugin.openFile=vi.fn();
  await view.browseFolder();
  expect(view.plugin.openFile).not.toHaveBeenCalled();
  view.plugin.editorNavigationPending=true;
  await view.browseFolder();
  expect(view.plugin.openFile).toHaveBeenCalledWith(file,undefined,'preview');
});

it('keeps native document order and restore location through a folder rename, and drops deleted paths', async () => {
  const {app,view}=library(false,false);
  const plugin = new Plugin(app as never,{} as never) as any;
  Object.assign(plugin,{notesRepository:view.plugin.notesRepository,saveSettings:vi.fn()});
  plugin.settings.nativeDocumentOrders={'Projects/Book/A/Map.canvas':-8,'Projects/Book/AB/Keep.canvas':7};
  plugin.settings.nativeTrashOrigins={'Trash/Table.base':'Projects/Book/A'};
  plugin.moveFolderPreferencesInMemory('Projects/Book/A','Projects/Book/B');
  expect(plugin.settings.nativeDocumentOrders).toEqual({'Projects/Book/B/Map.canvas':-8,'Projects/Book/AB/Keep.canvas':7});
  expect(plugin.settings.nativeTrashOrigins['Trash/Table.base']).toBe('Projects/Book/B');
  await plugin.removeFolderPreferences('Projects/Book/B');
  expect(plugin.settings.nativeDocumentOrders).toEqual({'Projects/Book/AB/Keep.canvas':7});
  expect(plugin.settings.nativeTrashOrigins).toEqual({});
});

it.each(['Notes/A/Nested/Scene.md', 'Notes/A/Nested/Map.canvas', 'External/A/Nested/Cast.base'])(
  'restores the editor parent on desktop startup without saving disclosure changes (%s)', async path => {
    const { view } = library(false, false);
    const file = new TFile(path);
    view.app = { workspace: { getActiveFile: () => file }, vault: { getAbstractFileByPath: () => file } };
    view.plugin.isNotesLibraryPath = () => true;
    view.plugin.repository.findProjectRoot = () => null;
    view.plugin.notesRepository.listExternalRoots = () => [{ path: 'External' }];
    view.selectedGroupPath = 'Notes';
    const ancestor = path.split('/').slice(0, 2).join('/');
    view.collapsedGroupPaths.add(ancestor);
    view.refresh = vi.fn();
    view.saveFolds = vi.fn();
    await view.restoreEditorSelection();
    expect(view.selectedGroupPath).toBe(path.slice(0, path.lastIndexOf('/')));
    expect(view.collapsedGroupPaths.has(ancestor)).toBe(false);
    expect(view.saveFolds).not.toHaveBeenCalled();
    expect(view.activeSheetPath).toBe(path);
    expect(view.refresh).toHaveBeenCalledWith(undefined, path);
    if (path.startsWith('Notes/')) {
      view.selectedGroupPath = 'Notes';
      await view.showNotes(file);
      expect(view.selectedGroupPath).toBe('Notes');
    }
  },
);

it('resumes the restored project without opening a different sheet or following a stale editor', async () => {
  const { view, book } = library(false, false);
  const file = new TFile('Projects/Book/A/Scene.md');
  let current = new TFile(file.path);
  view.app = view.plugin.app = {
    workspace: { getActiveFile: () => file },
    vault: { getAbstractFileByPath: () => current },
  };
  view.plugin.projectMode = new ProjectModeController(view.plugin);
  view.plugin.repository.findProjectRoot = () => book.path;
  view.refresh = vi.fn();
  await view.restoreEditorSelection();
  expect(view.plugin.projectMode.isActive()).toBe(false);
  current = file;
  await view.restoreEditorSelection();
  expect(view.plugin.projectMode.getProjectRoot()).toBe(book.path);
  expect(view.refresh).toHaveBeenLastCalledWith(book.path, file.path);
});

it('translates built-in groups without translating user-defined names', () => {
  const { view, book } = library(false, false);
  expect(view.groupDisplayName('Notes/Inbox', 'Inbox')).toBe('收件箱');
  expect(view.groupDisplayName('Notes/A/Inbox', 'Inbox')).toBe('Inbox');
  expect(view.groupDisplayName('External/Inbox', 'Inbox')).toBe('Inbox');
  expect(view.groupDisplayName('Projects/Book/Extras/Templates', 'Templates', book.path)).toBe('模板');
  expect(view.groupDisplayName('Projects/Book/Templates', 'Templates', book.path)).toBe('Templates');
});

it.each(['passive', 'pointerdown', 'keydown', 'explicit', 'filter'])('only a passive late restore can take over All (%s)', async action => {
  const { view } = library(false, false);
  let current: TFile | null = null;
  const file = new TFile('Notes/A/Scene.md');
  view.app = { workspace: { getActiveFile: () => current }, vault: { getAbstractFileByPath: () => file } };
  const events = new Map<string, () => void>();
  view.registerDomEvent = (_doc: unknown, event: string, listener: () => void) => events.set(event, listener);
  view.plugin.isNotesLibraryPath = () => true;
  view.plugin.repository.findProjectRoot = () => null;
  view.refresh = vi.fn();
  view.selectedGroupPath = 'Notes';
  await view.restoreEditorSelection();
  expect(view.resumeDelayedEditor(file)).toBe(false);
  events.get(action)?.();
  view.plugin.editorNavigationPending = action === 'explicit';
  if (action === 'filter') view.searchTerm = 'Scene';
  current = file;
  expect(view.resumeDelayedEditor(file)).toBe(action === 'passive');
  expect(view.selectedGroupPath).toBe(action === 'passive' ? 'Notes/A' : 'Notes');
  expect(view.resumeDelayedEditor(file)).toBe(false);
});

it.each([false, true])('finishes a desktop folder switch once if sync replaces its render (empty %s)', async empty => {
  const { view } = library(false, false);
  const target = new TFile('Notes/A/target.md');
  view.app = { workspace: { getActiveFile: () => null }, vault: { getAbstractFileByPath: () => target } };
  view.plugin.openFile = vi.fn();
  view.plugin.clearFolderEditor = vi.fn();
  view.activateVisibleDocument = vi.fn();
  view.selectedGroupPath = 'Notes/A';
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  view.plugin.repository.listProjects = vi.fn().mockResolvedValue([]).mockReturnValueOnce(delayed);
  view.render = async () => { view.currentVisibleDocuments = empty ? [] : [{file: target}]; };
  const click = view.browseFolder();
  await view.refresh();
  release();
  await click;
  await view.refresh();
  expect(view.plugin.openFile).toHaveBeenCalledTimes(empty ? 0 : 1);
  expect(view.plugin.clearFolderEditor).toHaveBeenCalledTimes(empty ? 1 : 0);
  expect(view.activeSheetPath).toBe(empty ? null : target.path);
});

it.each([true, false])('rejecting a folder preview never leaves the failed file selected (phone %s)', async phone => {
  const { view } = library(phone, false);
  const actual = new TFile('Notes/A/actual.md');
  const failed = new TFile('Notes/B/failed.md');
  view.app = { vault: { getAbstractFileByPath: () => actual } };
  view.selectedGroupPath = 'Notes/B';
  view.activeSheetPath = failed.path;
  view.plugin.isNotesLibraryPath = () => true;
  view.folderSheets.set('Notes/B', failed);
  view.refresh = vi.fn();
  view.activateVisibleDocument = () => false;
  await view.reconcileFailedOpen(failed.path, actual);
  expect(view.selectedGroupPath).toBe(phone ? 'Notes/B' : 'Notes/A');
  expect(view.activeSheetPath).toBe(phone ? null : actual.path);
  expect(view.folderSheets.has('Notes/B')).toBe(false);
});

it('keeps the pre-project folder but drops a highlight when the editor is empty', () => {
  const { view } = library(false, false);
  view.plugin.editorForLibrary = () => null;
  view.selectedGroupPath = 'Notes/A';
  view.activeSheetPath = 'Notes/A/1.md';
  view.rememberLibrary('Projects/Book');
  view.selectedGroupPath = 'Projects/Book/A';
  expect(view.resumeLibrary('Projects/Book')).toBe(true);
  expect(view.selectedGroupPath).toBe('Notes/A');
  expect(view.activeSheetPath).toBeNull();
});

it('yields to a newer editor navigation during a slow folder render', async () => {
  const { view } = library(false, false);
  view.plugin.editorNavigationId = 4;
  view.plugin.editorNavigationPending = true;
  view.selectedGroupPath = 'Notes/A';
  view.plugin.repository.listProjects = async () => [];
  view.previewFolderSelection = vi.fn();
  view.render = async () => {
    expect(view.selectCollectionMember(new TFile('Notes/B/1.md'), null)).toBe(true);
    view.plugin.editorNavigationId++;
    expect(view.selectCollectionMember(new TFile('Notes/B/2.md'), null)).toBe(false);
    view.currentVisibleDocuments = [];
  };
  await view.browseFolder();
  expect(view.previewFolderSelection).not.toHaveBeenCalled();
});

it.each([false,true])('keeps plugin storage out of browsing, search and stale selections (phone %s)', async phone => {
  const {view,folder,render,cachedRead}=library(phone,false);
  const repo: NotesRepository=view.plugin.notesRepository;
  const hidden=['_Ulixes History','_uLIXES HISTORY','_Ulixes Filters','_Odyssey Filters','_Ulixes Import',
    '_Odyssey Import','_assets','_exports','_migration','_canvas','_bases'];
  for (const path of hidden) {
    folder(path,1);
    folder(path+'/nested',1);
    expect(repo.externalRootFor(path+'/nested/0.md')).toBeNull();
  }
  const normal=['_题库源','_Ulixes History 2','Research'];
  for (const name of normal) folder(name,1);
  folder('Research/_Ulixes History',1);
  folder('Notes/_Ulixes History',1);
  expect(repo.listExternalRoots().map(root=>root.path).sort()).toEqual([...normal].sort());
  expect(repo.externalRootFor('Research/_Ulixes History/0.md')?.path).toBe('Research');
  Object.assign(view.plugin.settings,{globalExternalFolders:[...hidden,...normal],includeProjectsInGlobalFilters:false});
  view.selectedGroupPath='_Ulixes History';
  await render();
  expect(view.selectedGroupPath).toBe('Notes');
  for (const scope of ['filters','library-search']) {
    const docs=await view.rootDocuments(false,()=>true,[],undefined,scope);
    const paths=docs.map((doc:{file:TFile})=>doc.file.path);
    expect(paths).toEqual(expect.arrayContaining(['Notes/_Ulixes History/0.md','Research/_Ulixes History/0.md','_题库源/0.md']));
    expect(paths.some((p:string)=>hidden.includes(p.split('/')[0]!))).toBe(false);
  }
  expect(cachedRead.mock.calls.some(([file])=>hidden.includes(file.path.split('/')[0]!))).toBe(false);
  await expect(repo.listGroups('_Ulixes History')).rejects.toThrow('outside Notes');
  await expect(repo.createGroup('_Ulixes History/nested','New')).rejects.toThrow('outside Notes');
  await expect(repo.moveGroupToTrash('_Ulixes History/nested','_Ulixes History')).rejects.toThrow('outside Notes');
});

it('blocks hidden names before creating or renaming Notes and external groups', async () => {
  const {view,folder}=library(false,false);
  const repo: NotesRepository=view.plugin.notesRepository;
  folder('Research');
  folder('Research/A',1);
  for(const root of ['Notes','Research']) {
    for(const name of ['_assets','_Ulixes Import','_ODYSSEY Filters','_exports','_migration']) {
      await expect(repo.createGroup(root,name)).rejects.toThrow('Reserved Ulixes');
      await expect(repo.renameGroup(root+'/A',root,name)).rejects.toThrow('Reserved Ulixes');
    }
    expect((await repo.listGroups(root)).some(group=>group.path===root+'/A')).toBe(true);
  }
});

it('opens the first draft in displayed group order with mixed languages, numbers, empty groups and material', async () => {
  const ordered=['Empty','Extras/Notes','素材','第 10 章','Chapter 2','Chapter 10'].map(name=>({path:'Novel/'+name}));
  const listSheets=vi.fn(async (path:string) => path.endsWith('/Empty') ? [] :
    [{kind:path.endsWith('素材')?'material':'draft',file:new TFile(path+'/Start.md')}]);
  const listGroups=vi.fn(async()=>ordered);
  const controller=new ProjectModeController({repository:{listGroups,listSheets}} as never) as any;
  const first=await controller.firstProjectFile('Novel',0);
  expect(first.path).toBe('Novel/第 10 章/Start.md');
  expect(listSheets.mock.calls.map(([path])=>path)).toEqual(['Novel/Empty','Novel/素材','Novel/第 10 章']);
  ordered.reverse();
  expect((await controller.firstProjectFile('Novel',0)).path).toBe('Novel/Chapter 10/Start.md');
});

it.each(['Book', 'Part'])('opens a phone search hit at the tapped level (%s) and restores search on Back', async term => {
  const {view, app, book, project, folder, cachedRead, render} = library(true, false);
  const part = folder(book.path + '/A/Part', 1);
  Object.assign(project, {name: 'Book'});
  view.app = app;
  view.plugin.getFolderAppearance = () => ({});
  view.plugin.keepPhoneLibraryLocation = vi.fn();
  view.plugin.repository.listProjects = async () => [project];
  view.plugin.projectMode.enter = vi.fn(async (root: string, navigator: { refresh(root: string): Promise<void> }) => {
    view.plugin.projectMode.isActive = () => true;
    view.plugin.projectMode.getProjectRoot = () => root;
    await navigator.refresh(root);
    return true;
  });
  Object.assign(view, {mobilePane: 'sheets', selectedGroupPath: 'Notes', phoneSearchOrigin: 'notes',
    searchVisible: true, searchTerm: term});
  await render();
  cachedRead.mockClear();
  const list = new MockElement();
  view.renderPhoneSearchResults(list, 0);
  const hit = list.querySelector('.ms-search-group')!;
  expect(hit.attributes.get('title')).toBe(term);
  hit.click();
  expect(view.plugin.projectMode.enter).toHaveBeenCalledWith(book.path, expect.anything());
  await view.plugin.projectMode.enter.mock.results[0].value;
  expect(view.renderedProjectRoot).toBe(book.path);
  expect(view.searchVisible).toBe(false);
  if (term === 'Book') {
    expect(view.mobilePane).toBe('groups');
    expect(view.renderGroups).toHaveBeenCalledOnce();
    expect(view.renderSheets).not.toHaveBeenCalled();
    expect(cachedRead).not.toHaveBeenCalled();
  } else {
    expect(view.mobilePane).toBe('sheets');
    expect(view.selectedGroupPath).toBe(part.path);
    expect(view.renderSheets).toHaveBeenCalledOnce();
  }
  expect(view.resumeLibrary(book.path)).toBe(true);
  expect(view.searchVisible).toBe(true);
  expect(view.searchTerm).toBe(term);
  expect(view.selectedGroupPath).toBe('Notes');
});

it('guards the phone view gutters and updates edge Back without rebinding the shell', async () => {
  const {view} = library(true, false);
  const root = view.contentEl as MockElement;
  const signals = new Set<AbortSignal>();
  const listen = root.addEventListener.bind(root);
  Object.assign(root, {
    addEventListener(type: string, callback: (...args: unknown[]) => void, options: AddEventListenerOptions) {
      if (options?.signal) signals.add(options.signal);
      listen(type, callback);
    },
    closest: () => null,
  });
  Object.assign(view.containerEl, {closest: () => null, ownerDocument: document});
  Object.assign(view, {
    app: {workspace: {leftSplit: {collapsed: false}}},
    register: vi.fn(), refresh: vi.fn(), restoreFolds: vi.fn(),
  });
  vi.stubGlobal('Element', MockElement);
  await view.onOpen();
  const at = (type: string, x: number, y = 400) => {
    const event = {target: root, touches: [{identifier: 1, clientX: x, clientY: y}],
      cancelable: true, preventDefault: vi.fn(), stopPropagation: vi.fn()};
    for (const listener of root.listeners.get(type) ?? []) listener(event);
    return event;
  };
  for (const [project, pane, home] of [
    [null, 'groups', true], ['Projects/Book', 'groups', false],
    ['Projects/Book', 'sheets', false], [null, 'sheets', false], [null, 'groups', true],
  ] as const) {
    Object.assign(view, {renderedProjectRoot: project, mobilePane: pane});
    root.empty();
    expect(at('touchstart', 390).stopPropagation).toHaveBeenCalledOnce();
    expect(at('touchmove', 180).preventDefault).toHaveBeenCalledOnce();
    at('touchend', 180);
    expect(at('touchstart', 7).stopPropagation).toHaveBeenCalledTimes(home ? 1 : 0);
    at('touchcancel', 7);
    at('touchstart', 195, 764);
    expect(at('touchmove', 192, 560).preventDefault).not.toHaveBeenCalled();
    at('touchend', 192);
  }
  expect(signals.size).toBe(1);
  for (const [dispose] of view.register.mock.calls) dispose();
  expect([...signals][0]?.aborted).toBe(true);
});
