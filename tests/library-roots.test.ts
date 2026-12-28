import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import ManuscriptStudioPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/types';

type RootMigrationAccess = ManuscriptStudioPlugin & {
  initializeLibraryFolders(): Promise<void>;
};

function createPlugin(files: Map<string, TFolder>) {
  const deleteFile = vi.fn(async (folder: TFolder) => {
    files.delete(folder.path);
  });
  const renameFile = vi.fn(async (folder: TFolder, path: string) => {
    files.delete(folder.path);
    folder.path = path;
    folder.name = path;
    files.set(path, folder);
  });
  const app = {
    vault: {
      getAbstractFileByPath: vi.fn((path: string) => files.get(path) ?? null),
      delete: deleteFile,
    },
    fileManager: { renameFile },
  };
  const plugin = new ManuscriptStudioPlugin(app as never) as RootMigrationAccess;
  plugin.settings = { ...DEFAULT_SETTINGS, rootFolder: 'Writing' };
  plugin.repository = {
    ensureRoot: vi.fn(async () => new TFolder(plugin.settings.rootFolder)),
    ensureFolder: vi.fn(async (path: string) => new TFolder(path)),
  } as never;
  plugin.notesRepository = {
    get trashPath() {
      return `${plugin.settings.notesFolder}/Trash`;
    },
  } as never;
  plugin.saveSettings = vi.fn(async () => undefined);
  return { plugin, renameFile, deleteFile, files };
}

describe('Notes and Projects root migration', () => {
  it('takes permanent ownership of surviving Notebook Navigator icons', () => {
    const notesFolder = new TFolder('Ulixes/Notes/SKETCHES');
    const root = new TFolder('Ulixes/Notes');
    root.children.push(notesFolder);
    notesFolder.parent = root;
    const app = {
      vault: {
        getAbstractFileByPath: vi.fn((path: string) => path === root.path ? root : null),
      },
    };
    const plugin = new ManuscriptStudioPlugin(app as never);
    plugin.settings = {
      ...DEFAULT_SETTINGS,
      folderAppearances: {},
      folderAppearanceArchive: {},
    };
    const access = plugin as unknown as {
      notebookNavigator: {
        getFolderAppearance(folder: TFolder): { icon: string | null; color: string | null };
      };
      absorbNotebookNavigatorAppearances(): boolean;
    };
    Object.defineProperty(access, 'notebookNavigator', {
      configurable: true,
      value: {
        getFolderAppearance: vi.fn((folder: TFolder) => folder === notesFolder
          ? { icon: 'drama', color: '#ff375f' } : { icon: null, color: null }),
      },
    });

    expect(access.absorbNotebookNavigatorAppearances()).toBe(true);
    expect(plugin.settings.folderAppearances[notesFolder.path]).toEqual({
      icon: 'drama',
      color: '#ff375f',
    });
    expect(plugin.settings.folderAppearanceArchive[notesFolder.path]).toEqual({
      icon: 'drama',
      color: '#ff375f',
    });
  });

  it('uses only its own settings and leaves other plugins alone', async () => {
    const {plugin} = createPlugin(new Map());
    plugin.loadData = vi.fn(async () => ({rootFolder:'Projects', notesFolder:'Notes'}));
    const list = vi.fn(), read = vi.fn();
    Object.assign(plugin.app.vault, {adapter:{list, read}});
    await plugin.loadSettings();
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(plugin.settings.rootFolder).toBe('Projects');
  });

  it.each(['Ulixes/Projects', 'Projects', 'Writing'])('preserves existing roots and trash with %s configured', async root => {
    const paths = ['Writing','Ulixes/Notes/Trash','Ulysses/Notes','Ulysses/Projects'];
    const harness = createPlugin(new Map(paths.map(path => [path,new TFolder(path)])));
    harness.plugin.settings.rootFolder = root;
    Object.defineProperty(harness.plugin.notesRepository,'trashPath',{value:'Ulixes/Notes/_trash'});
    await harness.plugin.initializeLibraryFolders();
    expect(harness.plugin.settings.rootFolder).toBe(root);
    expect(harness.renameFile).not.toHaveBeenCalled();
    expect(harness.deleteFile).not.toHaveBeenCalled();
    expect([...harness.files.keys()]).toEqual(paths);
    expect(harness.plugin.repository.ensureFolder).toHaveBeenCalledWith('Ulixes/Notes/Inbox');
  });

  it('preserves conflicting stored roots without creating or moving anything', async () => {
    const harness = createPlugin(new Map());
    harness.plugin.settings.rootFolder = 'Notes';
    harness.plugin.settings.notesFolder = 'Notes/Inbox';

    await harness.plugin.initializeLibraryFolders();

    expect(harness.plugin.settings.notesFolder).toBe('Notes/Inbox');
    expect(harness.plugin.repository.ensureFolder).not.toHaveBeenCalled();
  });
});

it('waits for the other device to finish syncing before initializing or recreating a library', async () => {
  for (const [paths, settings] of [
    [['Ulysses/Notes', 'Ulysses/Projects', 'Ulixes/Notes', 'Ulixes/Projects'], null],
    [['Ulixes/Notes'], { ...DEFAULT_SETTINGS, migratedLibraryAt: 100 }],
    [['Ulixes'], { notesFolder: 'Ulysses/Notes', rootFolder: 'Ulysses/Projects' }],
  ] as const) {
    const { plugin } = createPlugin(new Map(paths.map(path => [path, new TFolder(path)])));
    plugin.loadData = vi.fn(async () => settings);
    await plugin.loadSettings();
    await plugin.initializeLibraryFolders();
    expect(plugin.repository.ensureRoot).not.toHaveBeenCalled();
    expect(plugin.repository.ensureFolder).not.toHaveBeenCalled();
  }
});

describe('first library import offer', () => {
  async function fresh(stored: unknown = null) {
    const files = new Map<string,TFolder>();
    const {plugin} = createPlugin(files);
    const local = new Map<string,unknown>();
    Object.assign(plugin.app,{
      loadLocalStorage:(key:string)=>local.get(key),
      saveLocalStorage:(key:string,value:unknown)=>local.set(key,value),
    });
    plugin.loadData = vi.fn(async () => stored);
    await plugin.loadSettings();
    const open = vi.spyOn(plugin,'openMigration').mockImplementation(()=>{});
    Object.defineProperty(plugin.notesRepository,'trashPath',{value:'Ulixes/Trash'});
    const prepare = () => {
      for (const path of ['Ulixes','Ulixes/Notes','Ulixes/Notes/Inbox','Ulixes/Projects','Ulixes/Trash']) {
        const folder = new TFolder(path);
        files.set(path,folder);
        files.get(path.slice(0,path.lastIndexOf('/')))?.children.push(folder);
      }
    };
    return {plugin:plugin as any, prepare, files, open};
  }
  it('offers a skippable import once with only the default folders',async()=>{
    const {plugin,prepare,open}=await fresh();
    expect(plugin.isNewLibrary()).toBe(true);
    prepare();
    plugin.offerFirstImport();
    plugin.offerFirstImport();
    expect(open).toHaveBeenCalledExactlyOnceWith(undefined,true);
    expect(plugin.isNewLibrary()).toBe(false);
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });
  it('skips upgrades, pre-existing directories and partially synced libraries',async()=>{
    expect((await fresh(DEFAULT_SETTINGS)).plugin.isNewLibrary()).toBe(false);
    for (const path of ['Ulysses','Ulixes']) {
      const {plugin,files}=await fresh();
      files.set(path,new TFolder(path));
      expect(plugin.isNewLibrary()).toBe(false);
    }
  });
  it.each(['Ulixes/Projects','Ulixes/Notes/Inbox','Ulixes/Notes','Ulixes/Trash','Ulixes'])('checks late arrivals in %s without reading sheets',async path=>{
    const {plugin,prepare,files,open}=await fresh();
    prepare();
    files.get(path)!.children.push(new TFile(path+'/Later.canvas'));
    plugin.offerFirstImport();
    expect(open).not.toHaveBeenCalled();
  });
  it('never covers a lock or a manual import, or opens after unloading',async()=>{
    const {plugin,prepare,open}=await fresh();
    prepare();
    plugin.lock={isLocked:()=>true};
    plugin.offerFirstImport();
    plugin.lock={isLocked:()=>false};
    plugin.migrationModal={};
    plugin.offerFirstImport();
    plugin.migrationModal=null;
    plugin.unloading=true;
    plugin.offerFirstImport();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('Import from Library settings', () => {
  it('returns to an existing preview even while scanning, but never through a lock', () => {
    const {plugin} = createPlugin(new Map());
    const preview = {isActive: () => true, bringToFront: vi.fn()};
    const report = vi.fn();
    Object.assign(plugin, {migrationModal: preview, migrationScan: Promise.resolve()});
    plugin.openMigration(undefined, false, report);
    expect(preview.bringToFront).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
    Object.assign(plugin, {lock: {isLocked: () => true}});
    plugin.openMigration(undefined, false, report);
    expect(preview.bringToFront).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledOnce();
  });
  it('keeps an incomplete synced library blocked and reports to the requesting window', () => {
    const {plugin} = createPlugin(new Map());
    const report = vi.fn();
    Object.assign(plugin, {settings: {...DEFAULT_SETTINGS, migratedLibraryAt: 1}});
    plugin.openMigration(undefined, false, report);
    expect(report).toHaveBeenCalledWith(expect.stringMatching(/文库|missing/));
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });
});

it('keeps preferences at their original locations and rolls back an unsaved folder choice', async () => {
  const { plugin } = createPlugin(new Map());
  plugin.settings.folderAppearances = { 'Writing/Book': {icon:'book',color:null} };
  plugin.settings.nativeDocumentOrders = { 'Writing/Book/A.canvas': 3 };
  plugin.saveSettings.mockRejectedValueOnce(Error('offline'));
  await expect(plugin.setLibraryRoot('projects','Elsewhere')).rejects.toThrow('offline');
  expect(plugin.settings.rootFolder).toBe('Writing');
  expect(plugin.settings.nativeDocumentOrders).toEqual({ 'Writing/Book/A.canvas':3 });
  expect(plugin.settings.folderAppearances['Writing/Book']?.icon).toBe('book');
  Object.assign(plugin, { migrationRun: Promise.resolve() });
  await expect(plugin.setLibraryRoot('notes','Other')).rejects.toThrow();
  expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
});

it('cannot configure internal storage as a new library even before sync creates it', async () => {
  const {plugin}=createPlugin(new Map());
  const before={...plugin.settings};
  await expect(plugin.setLibraryRoot('projects','_Ulixes History')).rejects.toThrow(/Ulixes/);
  await expect(plugin.setLibraryRoot('notes','_ulixes history/device')).rejects.toThrow(/Ulixes/);
  await expect(plugin.setLibraryRoot('projects','Writing/Book/_exports')).rejects.toThrow(/Ulixes/);
  expect(plugin.settings).toEqual(before);
  expect(plugin.saveSettings).not.toHaveBeenCalled();
  expect(plugin.repository.ensureFolder).not.toHaveBeenCalled();
});

it('releases an aborted cloud preview immediately without unlocking a newer scan',async()=>{
  const {plugin}=createPlugin(new Map()) as any;
  const old=new AbortController(), next=new AbortController();
  let complete!:()=>void,finish!:()=>void;
  const stale=plugin.trackPreview(new Promise<void>(done=>{complete=done;}),old.signal);
  old.abort();
  expect(plugin.migrationScan).toBeNull();
  const fresh=new Promise<void>(done=>{finish=done;});
  const active=plugin.trackPreview(fresh,next.signal);
  complete();await stale;
  expect(plugin.migrationScan).toBe(fresh);
  finish();await active;
  expect(plugin.migrationScan).toBeNull();
});
