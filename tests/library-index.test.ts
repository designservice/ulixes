import { expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import Plugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/types';
import { WritingRepository } from '../src/repository';
import { NotesRepository } from '../src/notes/notes-repository';
import { libraryEntries } from '../src/library-index';
import { previewUpgrade } from '../src/importer/library-upgrade';
import { repairImportedAssetLinks } from '../src/importer/asset-link-repair';
import { nameBackups, previewNames } from '../src/legacy-names';

function library() {
  const nodes = new Map<string, TFile | TFolder>();
  const root = new TFolder('');
  nodes.set('', root);
  const add = <T extends TFolder | TFile>(entry: T): T => {
    const parent = nodes.get(entry.path.split('/').slice(0,-1).join('/')) as TFolder;
    parent.children.push(entry);
    entry.parent = parent;
    nodes.set(entry.path, entry);
    return entry;
  };
  const group = (path: string) => add(new TFolder(path));
  const words = new Map<TFile,string>();
  const sheet = (path: string, word: string) => {
    const file = add(new TFile(path));
    words.set(file, word);
    return file;
  };
  const forbidden = vi.fn(() => { throw Error('Unexpected enumeration'); });
  const vault = {
    getAbstractFileByPath: (path: string) => nodes.get(path) ?? null,
    getRoot: () => root,
    getMarkdownFiles: forbidden, getAllLoadedFiles: forbidden, getFiles: forbidden,
    getAllFolders: vi.fn(() => [...nodes.values()].filter(n => n instanceof TFolder)),
    read: vi.fn(async (_file:TFile) => ''), cachedRead: vi.fn(async (_file:TFile) => ''),
  };
  const getFileCache = vi.fn((f:TFile) => ({frontmatter: {keywords:words.get(f)}}));
  const app = {vault, metadataCache:{getFileCache}} as never;
  const plugin = new Plugin(app);
  plugin.settings = { ...DEFAULT_SETTINGS, rootFolder:'Projects', notesFolder:'Notes',
    globalExternalFolders:['Selected'], folderAppearances:{}, folderAppearanceArchive:{} };
  plugin.repository = new WritingRepository(app, () => plugin.settings);
  plugin.notesRepository = new NotesRepository(app, () => 'Notes', () => 'Projects');
  group('Projects');
  group('Notes');
  return {app, group, sheet, plugin, vault, getFileCache, forbidden, words};
}

it('limits desktop keyword suggestions to live, approved branches and reads no sheet bodies', async () => {
  const {group, sheet, plugin, vault, getFileCache, forbidden, words} = library();
  group('Selected');
  group('Skipped');
  group('Projects/Book');
  group('Projects/Archive');
  group('Projects/Archive/Old');
  group('Projects/Book/Extras');
  group('Notes/A');
  const a = sheet('Notes/A/a.md','red');
  const b = sheet('Selected/b.md','green');
  const c = sheet('Projects/Book/c.md','blue');
  sheet('Projects/Book/Extras/d.md','extra');
  sheet('Projects/Archive/Old/e.md','archived');
  sheet('Notes/f.canvas','canvas');
  for (let i=0;i<12000;i++) sheet('Skipped/' + i + '.md','other');
  const access = plugin as unknown as {desktopKeywordIndex(): Promise<string[]>};
  expect(await access.desktopKeywordIndex()).toEqual(['blue','green','red']);
  expect(getFileCache.mock.calls.map(([file]) => file)).toEqual([a,b,c]);
  words.set(c,'new');
  plugin.settings.globalExternalFolders = [];
  expect(await access.desktopKeywordIndex()).toEqual(['new','red']);
  expect(forbidden).not.toHaveBeenCalled();
  expect(vault.read).not.toHaveBeenCalled();
  expect(vault.cachedRead).not.toHaveBeenCalled();
});

it('visits overlapping roots once and limits legacy name previews and backups to their intended scope', async () => {
  const {app,group,sheet,vault,forbidden} = library();
  group('Notes/Sub');
  const first = sheet('Notes/Sub/Untitled 2.md','');
  const second = sheet('Notes/Sub/Untitled 11.md','');
  group('Notes/Archive');
  sheet('Notes/Archive/Untitled.md','');
  group('Unrelated');
  sheet('Unrelated/Untitled.md','');
  const scope = {projects:'Projects',notes:'Notes'};
  expect([...libraryEntries(vault as never, ['Missing','Notes','Notes/Sub'])].filter(f => f === first)).toHaveLength(1);
  await previewNames(app,scope);
  expect(vault.read.mock.calls.map(([file]) => file)).toEqual([first,second]);
  expect(nameBackups(app,scope)).toEqual([]);
  group('Notes/_migration');
  group('Notes/_migration/sheet-names');
  const prefix = 'Notes/_migration/sheet-names/';
  const suffix = '-' + 'a'.repeat(64) + '.json';
  const older = sheet(prefix + 'names-1000000000000' + suffix,'');
  const newer = sheet(prefix + 'names-1000000000001' + suffix,'');
  group(prefix + 'nested');
  sheet(prefix + 'nested/' + newer.name,'');
  expect(nameBackups(app,scope)).toEqual([newer,older]);
  expect(forbidden).not.toHaveBeenCalled();
});

it('skips startup recovery without an archive, then keeps host folder order in an ambiguous move', () => {
  const {group,plugin,vault,forbidden} = library();
  const access = plugin as unknown as {restoreMovedFolderAppearances(): boolean};
  expect(access.restoreMovedFolderAppearances()).toBe(false);
  expect(vault.getAllFolders).not.toHaveBeenCalled();
  group('Notes/Book');
  group('Projects/Book');
  const first = group('Notes/Book/A');
  const second = group('Projects/Book/A');
  const appearance = {icon:'star',color:null};
  plugin.settings.folderAppearanceArchive['Old/Notes/Book/A'] = appearance;
  expect(access.restoreMovedFolderAppearances()).toBe(true);
  expect(plugin.settings.folderAppearances[first.path]).toEqual(appearance);
  expect(plugin.settings.folderAppearances[second.path]).toBeUndefined();
  expect(vault.getAllFolders).toHaveBeenCalledOnce();
  expect(forbidden).not.toHaveBeenCalled();
});

it('matches the original modal suggestions including Extras and Archive, without reading indexed Markdown', async () => {
  const {group, sheet, plugin, vault, forbidden, words} = library();
  for (const folder of ['Projects/Book', 'Projects/Book/Extras', 'Projects/Archive', 'Projects/Archive/Old',
    'Projects/Book/_assets', 'Notes/A', 'Notes/_migration', 'Selected']) group(folder);
  const note = sheet('Notes/A/a.md', 'blue, #green');
  sheet('Projects/Book/c.md', 'blue');
  sheet('Projects/Book/Extras/research.md', 'notes');
  sheet('Projects/Archive/Old/early.md', 'early');
  sheet('Projects/Book/_project.md', 'metadata');
  sheet('Projects/Book/_assets/hidden.md', 'asset');
  sheet('Notes/_migration/hidden.md', 'internal');
  sheet('Notes/f.canvas', 'canvas');
  sheet('Selected/b.md', 'external');
  const original = new Set<string>();
  for (const project of await plugin.repository.listProjects()) {
    for (const item of await plugin.repository.listSheets(project.rootPath, true)) {
      for (const word of item.keywords ?? []) original.add(word);
    }
  }
  for (const item of await plugin.notesRepository.listNotes(plugin.settings.notesFolder, true)) {
    for (const word of item.keywords ?? []) original.add(word);
  }
  expect([...original].sort()).toEqual(['blue','early','green','notes']);
  expect(vault.cachedRead).toHaveBeenCalledTimes(4);
  vault.cachedRead.mockClear();
  const modal = plugin as unknown as {collectLibraryKeywords(): Promise<string[]>};
  expect(await modal.collectLibraryKeywords()).toEqual([...original].sort());
  words.set(note,'updated');
  expect(await modal.collectLibraryKeywords()).toEqual(['blue','early','notes','updated']);
  expect(forbidden).not.toHaveBeenCalled();
  expect(vault.cachedRead).not.toHaveBeenCalled();
  expect(vault.read).not.toHaveBeenCalled();
});

it('falls back only for missing keyword metadata and discards pending results on lock', async ({onTestFinished}) => {
  vi.stubGlobal('window', {setTimeout});
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const {group, sheet, plugin, getFileCache, vault} = library();
  group('Projects/Book');
  const pending = sheet('Projects/Book/pending.md', 'uncached');
  sheet('Notes/visible.md','already indexed');
  for (let i = 0; i < 5000; i++) sheet('Projects/Book/' + i + '.md','known');
  getFileCache.mockImplementation(file => file === pending ? null as never : {frontmatter:{keywords:'known'}});
  const load = vi.spyOn(plugin.repository,'getSheet').mockResolvedValue({keywords:['from file']} as never);
  const modal = plugin as unknown as {collectLibraryKeywords(): Promise<string[]>; lockEpoch:number};
  expect(await modal.collectLibraryKeywords()).toEqual(['from file','known']);
  expect(load).toHaveBeenCalledExactlyOnceWith(pending);
  expect(vault.cachedRead).not.toHaveBeenCalled();
  load.mockImplementationOnce(async () => {
    modal.lockEpoch++;
    return {keywords:['late']} as never;
  });
  expect(await modal.collectLibraryKeywords()).toEqual([]);
});

it('limits startup icon recovery to library folders with archived names, including folded paths', () => {
  const {plugin, vault, group, sheet, forbidden} = library();
  const icon = {icon: 'feather', color: '#00f'};
  group('Outside');
  group('Outside/Book');
  group('Outside/Book/Café');
  const note = group('Notes/Café');
  const drafts = group('Projects/Drafts');
  for (let i=0;i<12000;i++) group('Outside/' + i);
  for (let i=0;i<200;i++) group('Notes/other-' + i);
  const ignored = sheet('Notes/A.md','');
  Object.defineProperty(ignored,'extension',{get:forbidden});
  plugin.settings.folderAppearanceArchive = {'Old/Notes/CAFÉ':icon,'Old/Writing/drafts':icon};
  const access = plugin as unknown as {
    restoreMovedFolderAppearances():boolean;
    findMovedFolderAppearance(path:string): unknown;
  };
  const match = vi.spyOn(access,'findMovedFolderAppearance');
  expect(access.restoreMovedFolderAppearances()).toBe(true);
  expect(plugin.settings.folderAppearances).toEqual({[note.path]:icon,[drafts.path]:icon});
  expect(match).toHaveBeenCalledTimes(2);
  expect(access.restoreMovedFolderAppearances()).toBe(false);
  expect(match).toHaveBeenCalledTimes(2);
  expect(vault.getAllFolders).not.toHaveBeenCalled();
  expect(forbidden).not.toHaveBeenCalled();
});

it('skips unrelated Markdown and excluded branches during a small cleanup', async () => {
  const {app,group,sheet,vault,forbidden} = library();
  const scope = {notes:'Notes', projects:'Projects'};
  group('Outside');
  const ignored = group('Projects/Archive');
  for (let i=0;i<12000;i++) sheet('Outside/' + i + '.md','');
  sheet('Projects/Archive/old.md','');
  sheet('Projects/_project.md','');
  Object.defineProperty(ignored,'children',{get:forbidden});
  expect((await previewUpgrade(app,scope)).changes).toEqual([]);
  expect(vault.read).not.toHaveBeenCalled();
  const only = sheet('Notes/Only.md','');
  await previewUpgrade(app,scope);
  expect(vault.read).toHaveBeenCalledExactlyOnceWith(only);
  vault.read.mockClear();
  expect(await repairImportedAssetLinks(app, ['Notes/', 'Notes'])).toEqual({unchanged:1,failed:0,repaired:0});
  expect(vault.read).toHaveBeenCalledExactlyOnceWith(only);
  expect(forbidden).not.toHaveBeenCalled();
});

it('preserves host interleaving for multiple cleanup targets and interrupted repair', async () => {
  const {app,group,sheet,vault} = library();
  const first = sheet('Notes/First.md','');
  const middle = sheet('Projects/Middle.md','');
  const last = sheet('Notes/Last.md','');
  group('Notes2');
  const unrelated = sheet('Notes2/Unrelated.md','');
  vault.getMarkdownFiles.mockImplementation(() => [first, unrelated, middle, last] as never);
  await previewUpgrade(app,{notes:'Notes',projects:'Projects'});
  expect(vault.read.mock.calls.map(([file])=>file)).toEqual([first,middle,last]);
  expect(vault.getMarkdownFiles).toHaveBeenCalledOnce();
  vault.read.mockClear();
  expect(await repairImportedAssetLinks(app,['Notes','Projects'],() => vault.read.mock.calls.length < 2))
    .toEqual({unchanged:2,failed:1,repaired:0});
  expect(vault.read.mock.calls.map(([file])=>file)).toEqual([first,middle]);
  expect(vault.getMarkdownFiles).toHaveBeenCalledTimes(2);
});
