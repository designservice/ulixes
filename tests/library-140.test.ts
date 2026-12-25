import { SheetNamer, contentName, temporaryName } from '../src/sheet-naming';
import { applyNames, nameBackups, previewNames, previewNameRestore } from '../src/legacy-names';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownView, Platform, TFile, TFolder, type TAbstractFile } from 'obsidian';
import { createVirtualBackup } from './mocks/virtual-backup';
import Plugin from '../src/main';
import { WritingRepository } from '../src/repository';
import { NotesRepository } from '../src/notes/notes-repository';
import { AttachmentRepository } from '../src/attachments';
import { propertiesOf, SHEET_VERSION, SHEET_NAMING, identifyCopy } from '../src/sheet-model';
import { ZipWriter, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { scanUlyssesBackupArchive, scanUlyssesBackupFiles } from '../src/importer/ulysses-backup';
import { applyUpgrade, previewUpgrade, listBackups, rollbackUpgrade } from '../src/importer/library-upgrade';
import { importCandidatesToNotes, restoreImportedFileDates } from '../src/importer/vault-importer';
import { MigrationFlow } from '../src/modals/migration-modal';
import { dirname, stripFrontmatter } from '../src/utils';
import { DEFAULT_SETTINGS } from '../src/types';
import { PROP_ID, PROP_SOURCE_ID, PROP_ATTACHMENTS, PROP_IMPORT_HASH } from '../src/constants';

// YAML subset emitted by our in-memory Obsidian adapter (JSON scalar/flow values).
vi.mock('obsidian', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  getFrontMatterInfo(text: string) {
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    return { exists: !!m, frontmatter: m?.[1], contentStart: m?.[0].length ?? 0 };
  },
  stringifyYaml(meta: Record<string, unknown>) { return header(meta).slice(4, -4); },
  parseYaml(text: string) {
    const obj: Record<string, unknown> = {};
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const i = line.indexOf(':');
      const raw = line.slice(i + 1).trim();
      try { obj[line.slice(0, i)] = JSON.parse(raw); } catch { obj[line.slice(0, i)] = raw; }
    }
    return obj;
  },
}));

const scope = { notes: 'Fiction/Notes', projects: 'Fiction/Projects' };
function header(meta: Record<string, unknown>): string {
  return '---\n' + Object.entries(meta).map(([k,v]) => k + ': ' + JSON.stringify(v)).join('\n') + '\n---\n';
}

function simulation() {
  const nodes = new Map<string,TAbstractFile>();
  const data = new Map<TFile,string>();
  const binaries = new Map<TFile,ArrayBuffer>();
  const editors: MarkdownView[] = [];
  const root = new TFolder('');
  nodes.set('', root);
  function add<T extends TFile | TFolder>(file: T): T {
    if (nodes.has(file.path)) throw new Error('Already exists: ' + file.path);
    const dir = nodes.get(dirname(file.path));
    if (!(dir instanceof TFolder)) throw new Error('Missing folder ' + file.path);
    dir.children.push(file);
    file.parent = dir;
    nodes.set(file.path, file);
    return file;
  }
  function contents(file: TFile) { return data.get(file)!; }
  function references(file: TFile) {
    const links = [], embeds = [];
    for (const hit of contents(file).matchAll(/(!?)\[[^\]\n]*\]\(<([^>]+)>\)|!\[\[([^\]]+)\]\]/g)) {
      const entry = { original: hit[0], link: hit[2] ?? hit[3],
        position: { start: { offset: hit.index }, end: { offset: hit.index! + hit[0].length } } };
      (hit[0].startsWith('!') ? embeds : links).push(entry);
    }
    return { frontmatter: propertiesOf(contents(file)), links, embeds };
  }
  function resolve(target: string, from: string) {
    const segments = dirname(from).split('/');
    for (const part of target.split('/')) {
      if (part === '..') segments.pop();
      else if (part !== '.') segments.push(part);
    }
    return nodes.get(segments.join('/')) ?? nodes.get(target) ?? null;
  }
  const vault = {
    getRoot: () => root, getAbstractFileByPath: (p: string) => nodes.get(p) ?? null,
    getFiles: () => [...data.keys()],
    getMarkdownFiles: () => [...data.keys()].filter(f => f.extension === 'md'),
    createFolder: async (p: string) => add(new TFolder(p)),
    create: async (p: string, text: string, opts = {}) => {
      const f = add(new TFile(p));
      Object.assign(f.stat, { ctime: 34, mtime: 56, size: text.length }, opts);
      data.set(f,text);
      return f;
    },
    createBinary: async (p: string, bytes: ArrayBuffer) => {
      const f = add(new TFile(p));
      f.stat.size = bytes.byteLength;
      binaries.set(f,bytes);
      return f;
    },
    cachedRead: async (f: TFile) => contents(f), read: async (f: TFile) => contents(f),
    readBinary: async (f: TFile) => binaries.get(f),
    process: async (f: TFile, cb: (text: string) => string, dates?: object) => {
      const text = cb(contents(f));
      data.set(f,text);
      Object.assign(f.stat, dates, { size: text.length });
      return text;
    },
    delete: async (f: TFile) => {
      nodes.delete(f.path); data.delete(f); binaries.delete(f);
      if (f.parent) f.parent.children = f.parent.children.filter(x => x !== f);
    },
  };
  const app = {
    vault, workspace: { getLeavesOfType: (key: string) => key === 'markdown' ? editors.map(view => ({ view })) : [] },
    metadataCache: { getFileCache: references, getFirstLinkpathDest: resolve },
    fileManager: { renameFile: async (file: TFile, path: string) => {
      if (nodes.has(path) || dirname(path) !== dirname(file.path)) throw new Error('Invalid rename');
      nodes.delete(file.path);
      Object.assign(file, { path, name: path.split('/').pop(), basename: path.split('/').pop()!.slice(0,-3) });
      nodes.set(path, file);
    }, processFrontMatter: async (file: TFile, update: (p: Record<string,unknown>) => void) => {
      const props = propertiesOf(contents(file)) ?? {};
      update(props);
      data.set(file, header(props) + contents(file).replace(/^---\n[\s\S]*?\n---\n/, ''));
    } },
  };
  const plugin = new Plugin(app as never);
  plugin.settings = { ...DEFAULT_SETTINGS, notesFolder: scope.notes, rootFolder: scope.projects, folderAppearances: {}, folderAppearanceArchive: {} };
  const repo = plugin.repository = new WritingRepository(app as never, () => plugin.settings);
  const notes = plugin.notesRepository = new NotesRepository(app as never, () => scope.notes, () => scope.projects);
  Object.assign(plugin, { refreshLibraryViews: vi.fn(), refreshDashboards: vi.fn(), saveSettings: vi.fn(),
    notebookNavigator: { setFolderAppearance: vi.fn(async () => true) } });
  const media = new AttachmentRepository(app as never);
  const imported = () => vault.getMarkdownFiles().filter(f => propertiesOf(contents(f))?.[PROP_IMPORT_HASH]);
  return { plugin, app: plugin.app, vault, data, binaries, editors, repo, notes, contents, imported, media };
}

async function legacy() {
  const s = simulation();
  await s.repo.ensureFolder(scope.notes + '/A');
  await s.repo.ensureFolder(scope.notes + '/_assets/abc');
  await s.vault.createBinary(scope.notes + '/_assets/abc/p.png', new ArrayBuffer(4));
  await s.vault.createBinary(scope.notes + '/_assets/abc/doc.pdf', new ArrayBuffer(5));
  const meta = header({ [PROP_ID]: 'abc', [PROP_IMPORT_HASH]: 'old', [PROP_SOURCE_ID]: 'book1', tags: ['海边', '稿件'] });
  const body = '# 海边\n![](<../_assets/abc/p.png>)\n写完的正文🙂\n\n';
  const tail = '## Ulysses Attachments\n\n- [p.png](<../_assets/abc/p.png>)\n![[../_assets/abc/doc.pdf]]\n';
  const sheet = await s.vault.create(scope.notes + '/A/First.md', meta + body + tail);
  const ordinary = await s.vault.create(scope.notes + '/A/Other.md', 'Unmanaged note');
  return { ...s, body, tail, sheet, ordinary, original: meta + body + tail };
}

describe('1.4 isolated library', () => {
  it('imports a complete backup, preserves Media without an appendix and skips a second snapshot', async () => {
    const s = simulation();
    const files = createVirtualBackup();
    const plan = await scanUlyssesBackupFiles(files);
    const count = plan.notes.length + plan.projects.reduce((n, p) => n + p.candidates.length, 0);
    const first = await s.plugin.runBackupMigration(plan);
    expect(first).toMatchObject({ imported: count, failed: 0 });
    expect(s.imported()).toHaveLength(count);
    const photo = s.imported().find(f => propertiesOf(s.contents(f))?.[PROP_SOURCE_ID] === 'sheet-b')!;
    const text = s.contents(photo);
    expect(text).not.toContain('Ulysses Attachments');
    expect(text.split('---\n').at(-1)).not.toContain('Research.pdf');
    expect(propertiesOf(text)?.[PROP_ATTACHMENTS]).toHaveLength(2);
    expect(propertiesOf(text)?.[PROP_ATTACHMENTS]).toEqual([expect.stringMatching(/^\.+\/.*_assets\//), expect.stringMatching(/^\.+\/.*_assets\//)]);
    expect(s.media.listFor(photo).map(row => row.kind).sort()).toEqual(['file', 'image', 'pdf']);
    expect(s.binaries.size).toBe(3);
    expect(s.imported().every(f => propertiesOf(s.contents(f))?.[SHEET_VERSION] === 1)).toBe(true);
    const original = s.imported().map(s.contents);
    const second = await s.plugin.runBackupMigration(await scanUlyssesBackupFiles(createVirtualBackup('Next.ulbackup')));
    expect(second).toMatchObject({ imported: 0, skipped: count + plan.skipped.length, failed: 0 });
    expect(second.rows.filter(row => row.decision === 'same')).toHaveLength(count);
    expect(s.binaries.size).toBe(3);
    expect(s.imported().map(s.contents)).toEqual(original);
    expect(await s.repo.listProjects()).toHaveLength(1);
    expect((await previewUpgrade(s.app, scope)).changes).toHaveLength(0);
  });
  it('classifies changes, conflicting edits and new sheets without replacing local content', async () => {
    const s = simulation();
    const plan = await scanUlyssesBackupFiles(createVirtualBackup());
    const old = plan.notes[0]!;
    const initial = await importCandidatesToNotes(s.app, s.repo, scope.notes, [old]);
    expect(initial.imported).toBe(1);
    const f = s.imported()[0]!;
    const changed = { ...old, markdown: 'incoming edit', hash: 'new-hash', title: 'Renamed' };
    const again = () => importCandidatesToNotes(s.app, s.repo, scope.notes, [changed]);
    expect((await again()).rows[0]?.decision).toBe('updated');
    s.data.set(f, s.contents(f) + 'local edit');
    expect((await again()).rows[0]?.decision).toBe('conflict');
    expect(s.contents(f)).toContain('local edit');
    const modal = new MigrationFlow(s.plugin) as any;
    await modal.compareBackup({ ...plan, notes: [changed], projects: [] });
    expect(modal.comparisons).toHaveLength(1);
    const added = { ...changed, hash: 'fresh', sourceId: 'new-sheet' };
    expect((await importCandidatesToNotes(s.app, s.repo, scope.notes, [added])).imported).toBe(1);
    expect(s.imported()).toHaveLength(2);
  });
  it('new Notes, project sheets and copies have distinct identities, attachments remain accessible', async () => {
    const s = simulation();
    await s.repo.ensureFolder(scope.notes + '/First');
    const note = await s.notes.createNote(scope.notes + '/First', 'Photo');
    const project = await s.repo.createProject('Book');
    const draft = await s.repo.createSheet(project.rootPath, project.rootPath + '/Chapters', 'Intro');
    for (const f of [note, draft]) {
      const meta = propertiesOf(s.contents(f))!;
      expect(meta[SHEET_VERSION]).toBe(1);
      const paths = await s.plugin.storeSheetAttachments(f, [new File(['hi'], 'photo.png')]);
      expect(paths[0]).toContain('/_assets/' + meta[PROP_ID] + '/photo.png');
      expect(propertiesOf(s.contents(f))?.[PROP_ATTACHMENTS]).toEqual(['../_assets/' + meta[PROP_ID] + '/photo.png']);
      const copy = f === note ? await s.notes.duplicateNote(note) : await s.repo.duplicateSheetToGroup(f, project.rootPath, project.rootPath + '/Chapters');
      expect(propertiesOf(s.contents(copy))?.[PROP_ID]).not.toBe(meta[PROP_ID]);
      expect(s.media.listFor(copy)[0]!.file.path).toBe(paths[0]);
      await s.plugin.removeWritingFileAttachment(copy, s.media.listFor(copy)[0]!);
      expect(s.media.listFor(copy)).toHaveLength(0);
      expect(s.media.listFor(f)).toHaveLength(1);
    }
    expect(s.binaries.size).toBe(2);
  });
  it('previews without writes, verifies the backup, upgrades once and rolls back byte-for-byte', async () => {
    const s = await legacy();
    const before = [...s.data.values()];
    const plan = await previewUpgrade(s.app, scope);
    expect([...s.data.values()]).toEqual(before);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0]).toMatchObject({ removed: 2, media: ['Fiction/Notes/_assets/abc/doc.pdf'] });
    const result = await applyUpgrade(s.app, s.repo, plan);
    expect(result.applied).toEqual([s.sheet.path]);
    expect(s.contents(s.sheet).endsWith(s.body)).toBe(true);
    expect(s.media.listFor(s.sheet)).toHaveLength(2);
    expect(propertiesOf(s.contents(s.sheet))?.tags).toEqual(['海边', '稿件']);
    expect(s.sheet.stat).toMatchObject({ ctime: 34, mtime: 56 });
    expect((await previewUpgrade(s.app, scope)).changes).toHaveLength(0);
    const saved = listBackups(s.app, scope)[0]!;
    const rollback = await rollbackUpgrade(s.app, scope, saved);
    expect(rollback.applied).toEqual([s.sheet.path]);
    expect(s.contents(s.sheet)).toBe(s.original);
    expect(s.contents(s.ordinary)).toBe('Unmanaged note');
    expect(s.binaries.size).toBe(2);
  });
  it('preserves prose inside an edited appendix and unsaved editor work', async () => {
    const s = await legacy();
    s.data.set(s.sheet, s.original + 'my extra notes');
    expect((await previewUpgrade(s.app, scope)).skipped).toHaveLength(1);
    s.data.set(s.sheet, s.original);
    s.editors.push(Object.assign(new MarkdownView(), { file: s.sheet, getViewData: () => 'unsaved' }));
    expect((await previewUpgrade(s.app, scope)).skipped).toHaveLength(1);
  });
  it('skips a file changed between preview and write', async () => {
    const s = await legacy();
    const plan = await previewUpgrade(s.app, scope);
    s.data.set(s.sheet, s.original + 'new');
    expect((await applyUpgrade(s.app,s.repo,plan)).applied).toEqual([]);
    expect(s.contents(s.sheet)).toBe(s.original + 'new');
  });
  it('will not touch any sheet if backup verification fails', async () => {
    const s = await legacy();
    const plan = await previewUpgrade(s.app,scope);
    const create = s.vault.create;
    s.vault.create = (p, value) => create(p, value + '!');
    await expect(applyUpgrade(s.app,s.repo,plan)).rejects.toThrow('校验失败');
    expect(s.contents(s.sheet)).toBe(s.original);
  });
  it('supports partial failure recovery and protects work written after the upgrade', async () => {
    const s = await legacy();
    const second = await s.vault.create(scope.notes + '/Second.md', header({ [PROP_ID]: 'other' }) + 'Other');
    const originalProcess = s.vault.process;
    s.vault.process = async (f, cb, times) => {
      if (f === second) throw new Error('disk full');
      return originalProcess(f, cb, times);
    };
    const result = await applyUpgrade(s.app,s.repo,await previewUpgrade(s.app,scope));
    expect(result.skipped).toHaveLength(1);
    expect(result.applied).toEqual([s.sheet.path]);
    const updated = s.contents(s.sheet) + 'after upgrade';
    s.data.set(s.sheet, updated);
    const backup = listBackups(s.app,scope)[0]!;
    expect((await rollbackUpgrade(s.app,scope,backup)).skipped).toHaveLength(1);
    expect(s.contents(s.sheet)).toBe(updated);
    s.data.set(backup, s.contents(backup) + 'x');
    await expect(rollbackUpgrade(s.app,scope,backup)).rejects.toThrow('校验失败');
  });
  it('matches ZIP and folder versions of the same synthetic backup', async () => {
    const s = simulation();
    const files = createVirtualBackup();
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    for (const f of files) {
      await writer.add(f.webkitRelativePath, new Uint8ArrayReader(new Uint8Array(await f.arrayBuffer())), { level: 0 });
    }
    const archive = await scanUlyssesBackupArchive(new Blob([await writer.close()]));
    const fromFolder = await scanUlyssesBackupFiles(files);
    expect(archive.notes.map(c => c.hash)).toEqual(fromFolder.notes.map(c => c.hash));
    expect(await s.plugin.runBackupMigration(archive)).toMatchObject({ imported: 10, failed: 0 });
    expect(await s.plugin.runBackupMigration(fromFolder)).toMatchObject({ imported: 0, failed: 0 });
    expect(s.binaries.size).toBe(3);
  });
  it('protects 1,000 synthetic sheets during batch upgrade and guarded rollback', async () => {
    const s = simulation();
    await s.repo.ensureFolder(scope.notes + '/Bulk');
    const before = new Map<TFile,string>();
    for (let i = 0; i < 1000; i++) {
      const text = header({ [PROP_ID]: 'bulk-' + i }) + '场景 ' + i + '\n' + '海岸线。'.repeat(64);
      before.set(await s.vault.create(scope.notes + '/Bulk/' + i + '.md', text), text);
    }
    const plan = await previewUpgrade(s.app, scope);
    expect(plan.changes).toHaveLength(1000);
    expect([...before].every(([f,text]) => s.contents(f) === text)).toBe(true);
    const result = await applyUpgrade(s.app, s.repo, plan);
    expect(result.applied).toHaveLength(1000);
    const last = [...before.keys()].pop()!;
    const edit = s.contents(last) + '继续写作';
    s.data.set(last, edit);
    const rollback = await rollbackUpgrade(s.app, scope, listBackups(s.app, scope)[0]!);
    expect(rollback.applied).toHaveLength(999);
    expect(rollback.skipped).toHaveLength(1);
    expect([...before].every(([f,text]) => s.contents(f) === (f === last ? edit : text))).toBe(true);
  }, 20000);
  it('keeps the original appendix if an inline file disappears after preview', async () => {
    const s = await legacy();
    const plan = await previewUpgrade(s.app, scope);
    await s.vault.delete([...s.binaries.keys()][0]!);
    expect((await applyUpgrade(s.app, s.repo, plan)).applied).toHaveLength(0);
    expect(s.contents(s.sheet)).toBe(s.original);
  });
  it('preserves uncertain, duplicate and same-batch source IDs', async () => {
    const s = await legacy();
    const old = (await scanUlyssesBackupFiles(createVirtualBackup())).notes[0]!;
    const incoming = { ...old, sourceId: 'book1' };
    const run = () => importCandidatesToNotes(s.app, s.repo, scope.notes, [incoming]);
    expect((await run()).rows[0]?.decision).toBe('unknown');
    await s.vault.create(scope.notes + '/Clone.md', s.original);
    expect((await run()).rows[0]?.decision).toBe('ambiguous');
    const batch = await importCandidatesToNotes(s.app, s.repo, scope.notes, [old, {...old, hash: 'other'}]);
    expect(batch.imported).toBe(1);
    expect(batch.rows.some(row => row.decision === 'updated')).toBe(true);
    const imported = s.imported().find(f => propertiesOf(s.contents(f))?.[PROP_SOURCE_ID] === old.sourceId)!;
    const copy = await s.notes.duplicateNote(imported);
    expect(propertiesOf(s.contents(copy))?.[PROP_SOURCE_ID]).toBeUndefined();
  });
});

describe('Sheet naming and title following', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function setup() {
    const s = simulation();
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const store = new Map();
    Object.assign(s.app, { loadLocalStorage: store.get.bind(store), saveLocalStorage: store.set.bind(store) });
    const failed = vi.fn();
    const namer = new SheetNamer(s.app, failed);
    Object.assign(s.plugin, { sheetNamer: namer, openFile: async (file: TFile) => namer.focus(file),
      waitForMetadata: vi.fn() });
    return { ...s, namer, failed, store };
  }

  describe('opening a newly created phone Sheet', () => {
    const platform = Platform as { isPhone?: boolean };
    const original = platform.isPhone;
    afterEach(() => {
      if (original === undefined) delete platform.isPhone;
      else platform.isPhone = original;
    });

    function phone() {
      const s = setup();
      platform.isPhone = true;
      const collapse = vi.fn();
      Object.assign(s.app.workspace, { leftSplit: { collapse } });
      Object.assign(window, { requestAnimationFrame: vi.fn() });
      const open = vi.spyOn(s.plugin, 'openFile');
      return { ...s, open, collapse };
    }

    it.each(['Fiction/Notes/A','Fiction/Other/Local','Fiction/Projects/Novel/Parts'])(
      'shows the exact new sheet after preparing the Back list in %s', async folder => {
        const { repo, plugin, open, collapse } = phone();
        await repo.ensureFolder(folder);
        const project = folder.includes('/Projects/') ? 'Fiction/Projects/Novel' : null;
        const file = await plugin.createLibraryDocumentFromUi(project ? 'project' : 'notes',project,folder,'markdown');
        expect(file?.path.startsWith(folder + '/')).toBe(true);
        expect(plugin.refreshLibraryViews).toHaveBeenCalledWith(project ?? undefined,file!.path);
        expect(plugin.refreshLibraryViews).toHaveBeenCalledBefore(open);
        expect(open).toHaveBeenCalledExactlyOnceWith(file);
        expect(collapse).toHaveBeenCalledOnce();
        expect(open).toHaveBeenCalledBefore(collapse);
      });

    it.each(['canvas','base'] as const)('opens a new %s in the phone editor without waiting for Markdown', async type => {
      const { repo, plugin, open, collapse } = phone();
      await repo.ensureFolder(scope.notes);
      const wait = vi.spyOn(plugin as any, 'waitForMetadata');
      const file = await plugin.createLibraryDocumentFromUi('notes',null,scope.notes,type);
      expect(file?.extension).toBe(type);
      expect(wait).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledExactlyOnceWith(file);
      expect(collapse).toHaveBeenCalledOnce();
      expect(open).toHaveBeenCalledBefore(collapse);
    });

    it.each(['refresh','open','desktop'])('leaves the drawer alone on %s', async stage => {
      const { repo, plugin, open, collapse } = phone();
      await repo.ensureFolder(scope.notes);
      const interact = async () => { (plugin as any).phoneInteraction++; };
      if (stage === 'refresh') vi.mocked(plugin.refreshLibraryViews).mockImplementationOnce(interact);
      if (stage === 'open') open.mockImplementationOnce(interact);
      if (stage === 'desktop') platform.isPhone = false;
      const file = await plugin.createLibraryDocumentFromUi('notes',null,scope.notes,'markdown');
      expect(file).toBeTruthy();
      expect(open).toHaveBeenCalledTimes(stage === 'refresh' ? 0 : 1);
      expect(collapse).not.toHaveBeenCalled();
    });
  });

  it('formats local timestamps, cleans markup and keeps the first 30 Unicode code points', () => {
    expect(temporaryName(new Date(2026,11,17,9,2,5))).toBe('2026-12-17 090205');
    expect(contentName('---\ntitle: Hidden\n---\n\n# **海风**：雨/雪？ ##')).toBe('海风 雨 雪？');
    expect(contentName('![[Photo.jpg]]\n> [旅途](url) 和 **远山**')).toBe('旅途 和 远山');
    expect(contentName('🌤'.repeat(40))).toBe('🌤'.repeat(30));
    expect(contentName('***\n![](pic.png)\n[[paper.pdf]]\n<!-- secret -->')).toBeNull();
    expect(contentName('# _project')).toBeNull();
    expect(contentName('[录音](<Interview 1.mp3>)')).toBeNull();
    expect(contentName('![alt](<image photo.jpg>)')).toBeNull();
    expect(contentName('**粗体** __重点__ [阅读](https://example.org)')).toBe('粗体 重点 阅读');
  });

  it.each(['Fiction/Notes/A', 'Fiction/Projects/Novel/Parts', 'Fiction/Other/Local'])(
    'names a newly created Sheet in %s in place and follows changes to its leading H1 on departure', async (folder) => {
      const s = setup();
      await s.repo.ensureFolder(folder);
      const project = folder.includes('Projects') ? 'Fiction/Projects/Novel' : null;
      const file = await s.plugin.createLibraryDocumentFromUi(project ? 'project' : 'notes', project, folder, 'markdown');
      expect(file?.name).toMatch(/^\d{4}-\d\d-\d\d \d{6}\.md$/);
      const original = file!.path;
      const prior = await s.vault.create(folder + '/海风.md','existing');
      const text = s.contents(file!) + '# 海风\n正文';
      s.data.set(file!, text);
      s.namer.schedule(file!);
      await vi.advanceTimersByTimeAsync(1000);
      expect(file!.path).toBe(original);
      s.namer.focus(null);
      s.namer.focus(file!);
      await vi.advanceTimersByTimeAsync(1000);
      expect(file!.path).toBe(original);
      s.namer.focus(null);
      await vi.advanceTimersByTimeAsync(1000);
      expect(file!.path).toBe(folder + '/海风 2.md');
      expect(stripFrontmatter(s.contents(file!))).toBe(stripFrontmatter(text));
      expect(propertiesOf(s.contents(file!))).toMatchObject({ ...propertiesOf(text), [SHEET_NAMING]: expect.any(String) });
      expect(s.contents(prior)).toBe('existing');
      s.namer.focus(file!);
      s.data.set(file!, s.contents(file!).replace('# 海风', '# 雨夜'));
      s.namer.focus(null);
      await vi.advanceTimersByTimeAsync(1000);
      expect(file!.name).toBe('雨夜.md');
      expect(s.failed).not.toHaveBeenCalled();
    });

  it('does not claim another timestamp, an image-only note or a manually renamed file', async () => {
    const s = setup();
    await s.repo.ensureFolder(scope.notes);
    const file = await s.notes.createNote(scope.notes, temporaryName());
    s.data.set(file, s.contents(file) + '# Old');
    s.namer.focus(file);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(file.basename).toBe(temporaryName(new Date(Date.now() - 900)));
    await s.namer.created(file);
    s.namer.focus(file);
    s.namer.focus(null);
    s.namer.forget(file.path);
    await s.app.fileManager.renameFile(file, scope.notes + '/Manual.md');
    await vi.advanceTimersByTimeAsync(900);
    expect(file.name).toBe('Manual.md');
    const image = await s.notes.createNote(scope.notes, temporaryName());
    const path = image.path;
    await s.namer.created(image);
    s.namer.focus(image);
    s.data.set(image, s.contents(image) + '![[pic.png]]');
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(image.path).toBe(path);
  });

  it('remembers an empty sheet across reloads and checks the original ID', async () => {
    const s = setup();
    await s.repo.ensureFolder(scope.notes);
    const file = await s.notes.createNote(scope.notes, temporaryName());
    const old = file.path;
    await s.namer.created(file);
    const original = s.contents(file);
    s.namer.focus(file);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(file.path).toBe(old);
    s.namer.dispose();
    const next = new SheetNamer(s.app, s.failed);
    next.focus(file);
    s.data.set(file, header({ 'writer-id': 'different' }) + '# Wrong');
    next.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(file.path).toBe(old);
    next.focus(file);
    s.data.set(file, original + '第一句\n下一句');
    next.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(file.basename).toBe('第一句');
  });

  it('waits for the final save and ignores background modifications to untouched sheets', async () => {
    const s = setup();
    await s.repo.ensureFolder(scope.notes);
    const file = await s.notes.createNote(scope.notes, temporaryName());
    await s.namer.created(file);
    const path = file.path;
    const text = s.contents(file);
    s.data.set(file, text + 'Old');
    s.namer.schedule(file);
    await vi.advanceTimersByTimeAsync(900);
    expect(file.path).toBe(path);
    const view = Object.assign(Object.create(MarkdownView.prototype), { file, getViewData: () => text + 'Final' });
    s.editors.push(view);
    s.namer.focus(file);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(file.path).toBe(path);
    s.data.set(file, text + 'Final');
    s.namer.schedule(file);
    await vi.advanceTimersByTimeAsync(900);
    expect(file.basename).toBe('Final');
  });

  function editBody(text: string, body: string): string {
    return text.slice(0, text.indexOf('\n---\n') + 5) + body;
  }

  async function draft() {
    const s = setup();
    await s.repo.ensureFolder(scope.notes);
    const file = await s.notes.createNote(scope.notes, temporaryName());
    await s.namer.created(file);
    const original = s.contents(file);
    // Simulate Obsidian firing vault.rename inside fileManager.renameFile.
    const nativeRename = s.app.fileManager.renameFile.bind(s.app.fileManager);
    const rename = vi.spyOn(s.app.fileManager, 'renameFile').mockImplementation(async (target, path) => {
      const from = target.path;
      await nativeRename(target, path);
      s.namer.renamed(target, from);
    });
    async function edit(body: string) {
      s.namer.focus(file);
      s.data.set(file, editBody(s.contents(file), body));
      s.namer.schedule(file);
      s.namer.focus(null);
      await vi.advanceTimersByTimeAsync(900);
      return file.name;
    }
    function reload() {
      s.namer.dispose();
      s.namer = new SheetNamer(s.app, s.failed);
    }
    return Object.assign(s, { file, original, edit, reload, rename });
  }

  it('keeps following across restarts and leaves ordinary edits, deleted titles and later headings alone', async () => {
    const s = await draft();
    expect(await s.edit('第一句')).toBe('第一句.md');
    s.reload();
    expect(await s.edit('修改第一句\n# 后面的章节')).toBe('第一句.md');
    expect(await s.edit('\n# 春天\n段落')).toBe('春天.md');
    expect(await s.edit('# 春天\n新段落')).toBe('春天.md');
    for (const body of ['## 夏天', '正文', '    # 代码', '~~~\n# 例子', '#标签', '# ###', '#',
      '> # 引用', '<!-- 开头 -->\n# 第二行', '![[photo.jpg]]\n# 第二行', '# _project', '']) {
      expect(await s.edit(body)).toBe('春天.md');
    }
    s.reload();
    expect(await s.edit('\r\n  # **夏天** ##\r\n正文')).toBe('夏天.md');
    expect(await s.edit('# 冬天')).toBe('冬天.md');
    expect(s.rename).toHaveBeenCalledTimes(4);
    expect(stripFrontmatter(s.contents(s.file))).toBe('# 冬天');
  });

  it('stops permanently on a manual rename, including undo, reload and an outstanding timer', async () => {
    const s = await draft();
    await s.edit('# 海风');
    const generated = s.file.path;
    s.namer.focus(s.file);
    s.data.set(s.file, editBody(s.contents(s.file), '# 风景'));
    s.namer.focus(null);
    await s.app.fileManager.renameFile(s.file, scope.notes + '/作者指定.md');
    await s.app.fileManager.renameFile(s.file, generated);
    await vi.advanceTimersByTimeAsync(2100);
    expect(propertiesOf(s.contents(s.file))![SHEET_NAMING]).toBe('manual');
    expect(s.file.path).toBe(generated);
    s.reload();
    expect(await s.edit('# 山海')).toBe('海风.md');
    expect(s.rename).toHaveBeenCalledTimes(3);
  });

  it('does not overwrite a collision or change the suffix when the other sheet goes away', async () => {
    const s = await draft();
    const other = await s.vault.create(scope.notes + '/SEA.md', 'keep');
    await s.edit('# 山海');
    expect(await s.edit('# Sea')).toBe('Sea 2.md');
    expect(s.contents(other)).toBe('keep');
    await s.vault.delete(other);
    s.reload();
    expect(await s.edit('# Sea\nnew paragraph')).toBe('Sea 2.md');
    expect(await s.edit('# Sea 2')).toBe('Sea 2.md');
    expect(await s.edit('# Sea')).toBe('Sea.md');
    expect(await s.edit('# sea')).toBe('sea.md');
    expect(s.rename).toHaveBeenCalledTimes(4);
  });

  it('adopts a later title after an attachment-only start, without following plain text', async () => {
    const s = await draft();
    const timestamp = s.file.name;
    expect(await s.edit('![[sun.png]]')).toBe(timestamp);
    s.reload();
    expect(await s.edit('图注')).toBe(timestamp);
    expect(await s.edit('# 画册\n![[sun.png]]')).toBe('画册.md');
  });

  it('uses pending IDs saved by 1.4.11 without taking over already named or imported files', async () => {
    const s = await draft();
    const id = propertiesOf(s.original)![PROP_ID];
    const oldMeta = propertiesOf(s.original)!;
    delete oldMeta[SHEET_NAMING];
    s.data.set(s.file, header(oldMeta));
    s.store.set('ulixes:pending-sheet-names-v1', [[s.file.path, id]]);
    s.reload();
    expect(await s.edit('# 雪山')).toBe('雪山.md');
    const old = await s.vault.create(scope.notes + '/旧稿.md', header(oldMeta) + '# 旧稿');
    s.namer.focus(old);
    s.data.set(old, header(oldMeta) + '# 更新');
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(old.name).toBe('旧稿.md');
    s.namer.focus(s.file);
    s.data.set(s.file, header({ [PROP_ID]: id, [PROP_SOURCE_ID]: 'source' }) + '# Import');
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(s.file.name).toBe('雪山.md');
    expect(s.rename).toHaveBeenCalledTimes(1);
  });

  it('preserves tracking on folder moves but never names a sheet in Trash', async () => {
    const s = await draft();
    await s.edit('# 风');
    const oldPath = s.file.path;
    const target = await s.vault.createFolder(scope.notes + '/B');
    const saved = s.contents(s.file);
    await s.vault.delete(s.file);
    const same = await s.vault.create(target.path + '/风.md', editBody(saved, '# 雨'));
    s.namer.renamed(same, oldPath);
    s.namer.focus(same);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(same.name).toBe('雨.md');
    const trash = await s.vault.createFolder(scope.notes + '/Trash');
    const trashed = await s.vault.create(trash.path + '/雨.md', editBody(s.contents(same), '# 忽略'));
    s.namer.renamed(trash, target.path);
    s.namer.focus(trashed);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(trashed.name).toBe('雨.md');
  });

  it('retries failed title changes and cancels a rename if the sheet reopens while reading', async () => {
    const s = await draft();
    await s.edit('# One');
    s.rename.mockRejectedValueOnce(new Error('busy'));
    expect(await s.edit('# Two')).toBe('One.md');
    expect(s.failed).toHaveBeenCalledTimes(1);
    expect(await s.edit('# Two')).toBe('Two.md');
    vi.spyOn(s.vault, 'read').mockImplementationOnce(async file => {
      s.namer.focus(file);
      return s.contents(file);
    });
    expect(await s.edit('# Three')).toBe('Two.md');
    expect(await s.edit('# Four')).toBe('Four.md');
  });

  // Each device has a separate vault, TFile, metadata cache and local storage.
  // Only the filename and Markdown bytes are copied between them.
  async function secondDevice(path: string, text: string) {
    const s = setup();
    await s.repo.ensureFolder(dirname(path));
    const file = await s.vault.create(path, text);
    const nativeRename = s.app.fileManager.renameFile.bind(s.app.fileManager);
    const rename = vi.spyOn(s.app.fileManager, 'renameFile').mockImplementation(async (target, name) => {
      const from = target.path;
      await nativeRename(target, name);
      s.namer.renamed(target, from);
    });
    async function edit(body: string) {
      s.namer.focus(file);
      s.data.set(file, editBody(s.contents(file), body));
      s.namer.edited(file);
      s.namer.focus(null);
      await vi.advanceTimersByTimeAsync(2100);
      return file.name;
    }
    return { ...s, file, edit, rename };
  }

  it.each(['name first', 'metadata first'])('exchanges titles in both directions with %s', async order => {
    const desktop = await draft();
    await desktop.edit('# 春天');
    const phone = await secondDevice(desktop.file.path, desktop.contents(desktop.file));
    expect(phone.store.size).toBe(0);
    expect(await phone.edit('# 夏天\n手机')).toBe('夏天.md');
    const applyText = () => {
      desktop.data.set(desktop.file, phone.contents(phone.file));
      desktop.namer.schedule(desktop.file);
    };
    const applyName = () => desktop.app.fileManager.renameFile(desktop.file, phone.file.path);
    if (order === 'name first') {
      await applyName();
      await vi.advanceTimersByTimeAsync(8000);
      expect(stripFrontmatter(desktop.contents(desktop.file))).toBe('# 春天');
      expect(propertiesOf(desktop.contents(desktop.file))![SHEET_NAMING]).not.toBe('manual');
      applyText();
    } else {
      applyText();
      desktop.namer.focus(desktop.file);
      desktop.namer.focus(null);
      await vi.advanceTimersByTimeAsync(900);
      expect(desktop.file.name).toBe('春天.md');
      await applyName();
    }
    await vi.advanceTimersByTimeAsync(2500);
    expect(desktop.contents(desktop.file)).toBe(phone.contents(phone.file));
    expect(desktop.rename).toHaveBeenCalledTimes(2);
    desktop.reload();
    expect(await desktop.edit('# 秋天')).toBe('秋天.md');
    await phone.app.fileManager.renameFile(phone.file, desktop.file.path);
    phone.data.set(phone.file, desktop.contents(desktop.file));
    phone.namer.schedule(phone.file);
    await vi.advanceTimersByTimeAsync(2200);
    expect(await phone.edit('# 冬天')).toBe('冬天.md');
    expect(phone.failed).not.toHaveBeenCalled();
    expect(desktop.failed).not.toHaveBeenCalled();
  });

  it('adopts an empty timestamp on another device, respects collisions and preserves a stable suffix', async () => {
    const a = await draft();
    const b = await secondDevice(a.file.path, a.contents(a.file));
    const other = await b.vault.create(scope.notes + '/手记.md', 'keep');
    expect(await b.edit('手记')).toBe('手记 2.md');
    expect(b.contents(other)).toBe('keep');
    const c = await secondDevice(b.file.path, b.contents(b.file));
    expect(await c.edit('只改正文')).toBe('手记 2.md');
    expect(await c.edit('# 手记')).toBe('手记 2.md');
    expect(await c.edit('# 出发')).toBe('出发.md');
    expect(c.rename).toHaveBeenCalledTimes(1);
  });

  it('a manual filename on the other device wins, including when changed back', async () => {
    const a = await draft();
    await a.edit('# 海边');
    const b = await secondDevice(a.file.path, a.contents(a.file));
    b.namer.focus(b.file);
    await b.app.fileManager.renameFile(b.file, scope.notes + '/自定.md');
    await vi.advanceTimersByTimeAsync(2200);
    expect(propertiesOf(b.contents(b.file))![SHEET_NAMING]).not.toBe('manual');
    expect(await b.edit('# 新题')).toBe('自定.md');
    expect(propertiesOf(b.contents(b.file))![SHEET_NAMING]).toBe('manual');
    a.data.set(a.file, b.contents(b.file));
    await a.app.fileManager.renameFile(a.file, b.file.path);
    await vi.advanceTimersByTimeAsync(2100);
    await a.app.fileManager.renameFile(a.file, scope.notes + '/海边.md');
    await vi.advanceTimersByTimeAsync(2100);
    a.reload();
    expect(await a.edit('# 再改')).toBe('海边.md');
  });

  it('upgrades 1.4.12 records on departure and never revives a portable opt-out', async () => {
    const a = await draft();
    const props = propertiesOf(a.original)!;
    delete props[SHEET_NAMING];
    const old = await a.vault.create(scope.notes + '/过去.md', header(props) + '# 过去');
    const key = 'ulixes:pending-sheet-names-v1';
    const local = [[old.path, { id: props[PROP_ID], base: '过去' }]];
    a.store.set(key, local);
    a.reload();
    a.namer.focus(old);
    a.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(a.store.get(key)).toEqual([]);
    const b = await secondDevice(old.path, a.contents(old));
    expect(await b.edit('# 未来')).toBe('未来.md');
    a.store.set(key, local);
    a.data.set(old, header({ ...props, [SHEET_NAMING]: 'manual' }) + '# No');
    a.reload();
    a.namer.focus(old);
    a.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(old.name).toBe('过去.md');
  });

  it('ignores a mismatched filename, a copied ID, an import and invalid metadata', async () => {
    const a = await draft();
    await a.edit('# 原稿');
    const raw = a.contents(a.file);
    const props = propertiesOf(raw)!;
    const b = await secondDevice(scope.notes + '/别人改的.md', raw);
    expect(await b.edit('# 变更')).toBe('别人改的.md');
    for (const extra of [{ [PROP_ID]: 'other' }, { [PROP_SOURCE_ID]: 'Ulysses' },
      { [SHEET_NAMING]: 'broken' }, { [SHEET_NAMING]: { id: 'x' } }]) {
      const c = await secondDevice(a.file.path, header({ ...props, ...extra }));
      expect(await c.edit('# 变更')).toBe('原稿.md');
    }
    identifyCopy(props);
    expect(props[SHEET_NAMING]).toBeUndefined();
  });

  it('does not rename on passive sync or on a changed snapshot between the two reads', async () => {
    const a = await draft();
    await a.edit('# A');
    const b = await secondDevice(a.file.path, a.contents(a.file));
    expect(await b.edit('# A\nold')).toBe('A.md');
    b.data.set(b.file, editBody(b.contents(b.file), '# B'));
    b.namer.schedule(b.file);
    await vi.advanceTimersByTimeAsync(2500);
    expect(b.rename).not.toHaveBeenCalled();
    vi.spyOn(b.vault, 'read').mockImplementationOnce(async file => {
      const snapshot = b.contents(file);
      b.data.set(file, editBody(snapshot, '# 并发写入'));
      return snapshot;
    });
    expect(await b.edit('# C')).toBe('A.md');
    expect(stripFrontmatter(b.contents(b.file))).toBe('# 并发写入');
    expect(b.rename).not.toHaveBeenCalled();
  });

  it('preserves intervening manual metadata and newer text during rename completion', async () => {
    const a = await draft();
    await a.edit('# A');
    const update = a.app.fileManager.processFrontMatter.bind(a.app.fileManager);
    vi.spyOn(a.app.fileManager, 'processFrontMatter').mockImplementationOnce(async (file, change) => {
      const meta = { ...propertiesOf(a.contents(file)), [SHEET_NAMING]: 'manual', extra: 123 };
      a.data.set(file, header(meta) + '# 新的正文');
      await update(file, change);
    });
    await a.edit('# B');
    expect(propertiesOf(a.contents(a.file))).toMatchObject({ [SHEET_NAMING]: 'manual', extra: 123 });
    expect(stripFrontmatter(a.contents(a.file))).toBe('# 新的正文');
    expect(await a.edit('# C')).toBe('B.md');
  });

  async function importedDraft(initial = '# 原标题\n正文', dir = scope.notes) {
    const s = setup();
    await s.repo.ensureFolder(dir);
    const props = { [PROP_ID]: 'import-test', [PROP_SOURCE_ID]: 'ulysses-sheet', [PROP_IMPORT_HASH]: 'import-hash' };
    const file = await s.vault.create(dir + '/历史文件名.md', header(props) + initial);
    let enabled = true;
    const namer = new SheetNamer(s.app, s.failed, () => true,
      f => enabled && [scope.notes, scope.projects].some(root => f.path.startsWith(root + '/')));
    const native = s.app.fileManager.renameFile.bind(s.app.fileManager);
    const rename = vi.spyOn(s.app.fileManager, 'renameFile').mockImplementation(async (target, path) => {
      const old = target.path;
      await native(target, path);
      namer.renamed(target, old);
    });
    const enable = (value: boolean) => { enabled = value; namer.refreshImportSession(); };
    async function edit(body: string, notify = true) {
      namer.focus(file);
      s.data.set(file, editBody(s.contents(file), body));
      if (notify) namer.edited(file);
      namer.focus(null);
      await vi.advanceTimersByTimeAsync(2100);
      return file.name;
    }
    return { ...s, props, file, namer, rename, enable, edit };
  }

  it('A1 | rename succeeds but property write fails, following should recover on the next edit', async () => {
    const s = await draft();
    await s.edit('# First');
    vi.spyOn(s.app.fileManager, 'processFrontMatter').mockRejectedValueOnce(new Error('sync busy'));
    expect(await s.edit('# Second')).toBe('Second.md');
    expect(s.failed).toHaveBeenCalledTimes(1);
    s.reload();
    expect(await s.edit('# Third')).toBe('Third.md');
  });

  it('A2 | saved import title should still be applied when the last save arrives after the timer', async () => {
    const s = await importedDraft('# Before');
    s.namer.focus(s.file);
    s.namer.edited(s.file);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    s.data.set(s.file, editBody(s.contents(s.file), '# After'));
    s.namer.schedule(s.file);
    await vi.advanceTimersByTimeAsync(2100);
    expect(s.file.name).toBe('After.md');
  });

  it('A3 | passive synced path arriving while editor is open should not write a manual opt-out', async () => {
    const s = await draft();
    await s.edit('# First');
    s.namer.focus(s.file);
    const before = propertiesOf(s.contents(s.file))![SHEET_NAMING];
    await s.app.fileManager.renameFile(s.file, scope.notes + '/Second.md');
    await vi.advanceTimersByTimeAsync(3000);
    expect(propertiesOf(s.contents(s.file))![SHEET_NAMING]).toBe(before);
  });

  it('A4 | the date repair command should not rewrite a sheet with pending unsaved text', async () => {
    const s = setup();
    await s.repo.ensureFolder(scope.notes);
    const file = await s.vault.create(scope.notes + '/A.md', header({
      'ulysses-created-at': '2021-01-01T00:00:00Z', [PROP_IMPORT_HASH]: 'hash',
    }) + 'saved');
    const modify = vi.fn();
    Object.assign(s.vault, { modify });
    s.editors.push(Object.assign(Object.create(MarkdownView.prototype), {
      file, getViewData: () => s.contents(file) + ' extra',
    }));
    expect((await restoreImportedFileDates(s.app, [scope.notes])).skipped).toBe(1);
    expect(modify).not.toHaveBeenCalled();
  });

  it('A5 | an untracked import renamed while not open should still respect the manual filename across reload', async () => {
    const s = await importedDraft('# Old');
    await s.app.fileManager.renameFile(s.file, scope.notes + '/My custom name.md');
    await vi.advanceTimersByTimeAsync(4000);
    s.namer.dispose();
    const next = new SheetNamer(s.app, s.failed, () => true, () => true);
    next.focus(s.file);
    s.data.set(s.file, editBody(s.contents(s.file), '# Next'));
    next.edited(s.file);
    next.focus(null);
    await vi.advanceTimersByTimeAsync(2500);
    expect(s.file.name).toBe('My custom name.md');
  });

  it('A6 | if adding two attachments fails partway the first should be linked or rolled back', async () => {
    const s = await draft();
    const create = s.vault.createBinary.bind(s.vault);
    vi.spyOn(s.vault, 'createBinary').mockImplementation(async (name, bytes) => {
      if (name.endsWith('fail.png')) throw new Error('disk full');
      return create(name, bytes);
    });
    await expect(s.plugin.storeSheetAttachments(s.file, [new File(['a'], 'first.png'), new File(['b'], 'fail.png')])).rejects.toThrow(/1 (个附件|attachment added).*fail[.]png.*(空间|space)/);
    expect(s.binaries.size).toBe(1);
    expect(s.media.listFor(s.file)).toHaveLength(1);
  });

  it('recovers a legacy automatic name when its first portable write failed', async () => {
    const s = await draft();
    const meta = propertiesOf(s.original)!;
    delete meta[SHEET_NAMING];
    s.data.set(s.file, header(meta));
    s.store.set('ulixes:pending-sheet-names-v1', [[s.file.path, meta[PROP_ID]]]);
    s.reload();
    vi.spyOn(s.app.fileManager, 'processFrontMatter').mockRejectedValueOnce(new Error('offline'));
    expect(await s.edit('# First')).toBe('First.md');
    expect(propertiesOf(s.contents(s.file))![SHEET_NAMING]).toBeUndefined();
    s.reload();
    expect(await s.edit('# Second')).toBe('Second.md');
    expect(JSON.parse(propertiesOf(s.contents(s.file))![SHEET_NAMING] as string)[2]).toBe('Second.md');
  });

  it('finishes a missing naming property after reopening without changing the title', async () => {
    const s = await draft();
    await s.edit('# First');
    vi.spyOn(s.app.fileManager, 'processFrontMatter').mockRejectedValueOnce(new Error('offline'));
    await s.edit('# Second');
    s.reload();
    await s.edit('# Second');
    expect(JSON.parse(propertiesOf(s.contents(s.file))![SHEET_NAMING] as string)[2]).toBe('Second.md');
    expect(await s.edit('# Third')).toBe('Third.md');
  });

  it('does not replay recovery over a synced manual decision', async () => {
    const s = await draft();
    await s.edit('# First');
    vi.spyOn(s.app.fileManager, 'processFrontMatter').mockRejectedValueOnce(new Error('offline'));
    await s.edit('# Second');
    s.reload();
    s.data.set(s.file, header({ ...propertiesOf(s.contents(s.file)), [SHEET_NAMING]: 'manual' }) + '# Second');
    expect(await s.edit('# Third')).toBe('Second.md');
    expect(propertiesOf(s.contents(s.file))![SHEET_NAMING]).toBe('manual');
  });

  it('waits for the specific local H1, ignoring stale and unrelated saves', async () => {
    const s = await importedDraft('# Original');
    s.namer.focus(s.file);
    s.namer.edited(s.file, () => '# Local');
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(1200);
    for (const title of ['Remote', 'Local']) {
      s.data.set(s.file, editBody(s.contents(s.file), '# ' + title));
      s.namer.schedule(s.file);
      await vi.advanceTimersByTimeAsync(1200);
      expect(s.file.name).toBe(title === 'Remote' ? '历史文件名.md' : 'Local.md');
    }
  });

  it('does not adopt a later synced H1 after a body-only edit', async () => {
    const s = await importedDraft('# Original');
    s.namer.focus(s.file);
    s.namer.edited(s.file, () => '# Original\ntext');
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    s.data.set(s.file, editBody(s.contents(s.file), '# Remote'));
    s.namer.schedule(s.file);
    await vi.advanceTimersByTimeAsync(900);
    expect(s.file.name).toBe('历史文件名.md');
  });

  it('resumes following after slow metadata catches up to a rename on the active sheet', async () => {
    const s = await draft();
    await s.edit('# Alpha');
    const phone = await secondDevice(s.file.path, s.contents(s.file));
    await phone.edit('# Beta');
    s.namer.focus(s.file);
    await s.app.fileManager.renameFile(s.file, phone.file.path);
    await vi.advanceTimersByTimeAsync(15000);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(2200);
    expect(propertiesOf(s.contents(s.file))![SHEET_NAMING]).not.toBe('manual');
    s.data.set(s.file, phone.contents(phone.file));
    s.namer.schedule(s.file);
    await vi.advanceTimersByTimeAsync(2200);
    expect(await s.edit('# Gamma')).toBe('Gamma.md');
  });

  it('skips date repair after a concurrent same-size edit with preserved mtime', async () => {
    const s = setup();
    await s.repo.ensureFolder(scope.notes);
    const file = await s.vault.create(scope.notes + '/A.md', header({
      'ulysses-created-at': '2021-01-01T00:00:00Z', [PROP_IMPORT_HASH]: 'hash',
    }) + 'saved');
    const modify = vi.fn();
    Object.assign(s.vault, { modify });
    vi.spyOn(s.vault, 'read').mockImplementationOnce(async () => {
      const before = s.contents(file);
      s.data.set(file, before.replace('saved', 'newer'));
      return before;
    });
    expect((await restoreImportedFileDates(s.app, [scope.notes])).skipped).toBe(1);
    expect(modify).not.toHaveBeenCalled();
  });

  it('relinks the exact binary on retry and keeps both files when only their names match', async () => {
    const s = await draft();
    const add = (data: string) => s.plugin.storeSheetAttachments(s.file, [new File([data], 'photo.png')]);
    vi.spyOn(s.app.fileManager, 'processFrontMatter').mockRejectedValueOnce(new Error('offline'));
    const failure = await add('a').catch((error: Error & { savedPath?: string }) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toMatch(/photo[.]png/);
    expect(failure.message).not.toMatch(/offline|_assets|verified|Stopped at/);
    expect(failure.savedPath).toMatch(/photo[.]png$/);
    await add('a');
    await add('b');
    await add('b');
    expect(s.binaries.size).toBe(2);
    expect(s.media.listFor(s.file)).toHaveLength(2);
  });

  it.each([scope.notes, scope.projects + '/Novel/Chapters'])('only follows a future H1 edit in %s', async dir => {
    const s = await importedDraft('# 原标题\n正文', dir);
    const before = s.contents(s.file);
    s.namer.focus(s.file);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.contents(s.file)).toBe(before);
    expect(await s.edit('# 原标题\n修改正文')).toBe('历史文件名.md');
    expect(await s.edit('## 小标题\n# 后面的标题')).toBe('历史文件名.md');
    expect(await s.edit('普通正文')).toBe('历史文件名.md');
    expect(propertiesOf(s.contents(s.file))).toEqual(s.props);
    expect(await s.edit('# 春天\n正文')).toBe('春天.md');
    expect(await s.edit('# 夏天')).toBe('夏天.md');
    expect(await s.edit('正文')).toBe('夏天.md');
    expect(s.rename).toHaveBeenCalledTimes(2);
    expect(propertiesOf(s.contents(s.file))).toMatchObject(s.props);
    expect(s.failed).not.toHaveBeenCalled();
  });

  it('retains the opening title when returning before the save delay elapses', async () => {
    const s = await importedDraft();
    s.namer.focus(s.file);
    s.data.set(s.file, editBody(s.contents(s.file), '# 最后标题'));
    s.namer.edited(s.file);
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(100);
    s.namer.focus(s.file);
    await vi.advanceTimersByTimeAsync(900);
    expect(s.rename).not.toHaveBeenCalled();
    s.namer.focus(null);
    await vi.advanceTimersByTimeAsync(900);
    expect(s.file.name).toBe('最后标题.md');
    expect(s.rename).toHaveBeenCalledTimes(1);
  });

  it('does not adopt unmarked files or imports when the setting is off', async () => {
    const s = await importedDraft();
    expect(DEFAULT_SETTINGS.followImportedTitles).toBe(true);
    s.enable(false);
    expect(await s.edit('# 停用')).toBe('历史文件名.md');
    s.enable(true);
    for (const props of [{ [PROP_ID]: 'unmanaged' }, { [PROP_SOURCE_ID]: 'missing-writer-id' }]) {
      s.data.set(s.file, header(props) + '# 旧标题');
      expect(await s.edit('# 新标题')).toBe('历史文件名.md');
      expect(propertiesOf(s.contents(s.file))).toEqual(props);
    }
    expect(s.rename).not.toHaveBeenCalled();
  });

  it('opts in without retroactive changes, leaves remote changes and edits while disabled alone', async () => {
    const s = await importedDraft('普通段落');
    s.enable(false);
    expect(await s.edit('# 改标题')).toBe('历史文件名.md');
    s.enable(true);
    expect(await s.edit('# 改标题\n正文')).toBe('历史文件名.md');
    expect(await s.edit('# 远端改标题', false)).toBe('历史文件名.md');
    expect(await s.edit('# 第一次本地改标题')).toBe('第一次本地改标题.md');
    s.enable(false);
    expect(await s.edit('# 暂停')).toBe('第一次本地改标题.md');
    s.enable(true);
    expect(await s.edit('# 暂停\n改正文')).toBe('第一次本地改标题.md');
    expect(await s.edit('# 恢复')).toBe('恢复.md');
  });

  it.each(['Other/Local', scope.notes + '/Trash', scope.projects + '/Archive/A',
    scope.projects + '/Novel/Extras/Templates'])('does not adopt imported sheets in %s', async dir => {
    const s = await importedDraft('# 旧标题', dir);
    expect(await s.edit('# 新标题')).toBe('历史文件名.md');
    expect(propertiesOf(s.contents(s.file))).toEqual(s.props);
    expect(s.rename).not.toHaveBeenCalled();
  });

  it('respects manual naming before the first tracked title edit, including on another device', async () => {
    const s = await importedDraft();
    s.namer.focus(s.file);
    await s.app.fileManager.renameFile(s.file, scope.notes + '/自定.md');
    await vi.advanceTimersByTimeAsync(2200);
    expect(await s.edit('# 新标题')).toBe('自定.md');
    const other = await importedDraft();
    other.data.set(other.file, s.contents(s.file));
    expect(await other.edit('# 新标题二')).toBe('历史文件名.md');
    expect(propertiesOf(other.contents(other.file))![SHEET_NAMING]).toBe('manual');
  });

  it('shares imported tracking across devices and never overwrites another file', async () => {
    const a = await importedDraft();
    const prior = await a.vault.create(scope.notes + '/春天.md', 'keep');
    expect(await a.edit('# 春天')).toBe('春天 2.md');
    expect(a.contents(prior)).toBe('keep');
    const b = await importedDraft();
    await b.app.fileManager.renameFile(b.file, a.file.path);
    b.data.set(b.file, a.contents(a.file));
    await vi.advanceTimersByTimeAsync(2100);
    expect(await b.edit('# 春天\n修订')).toBe('春天 2.md');
    expect(await b.edit('# 秋天')).toBe('秋天.md');
    await b.app.fileManager.renameFile(b.file, scope.notes + '/手工指定.md');
    expect(await b.edit('# 冬天')).toBe('手工指定.md');
  });

  it('recognizes a renamed backup sheet on reimport, keeps media bytes and protects conflicting text', async () => {
    const s = simulation();
    const plan = await scanUlyssesBackupFiles(createVirtualBackup());
    const first = await s.plugin.runBackupMigration(plan);
    const f = s.imported().find(file => propertiesOf(s.contents(file))?.[PROP_SOURCE_ID] === 'sheet-b')!;
    const original = s.contents(f);
    const images = async () => Promise.all(s.media.listFor(f).map(async entry =>
      [entry.file.path, Array.from(new Uint8Array((await s.vault.readBinary(entry.file))!))]));
    const assets = await images();
    expect(assets).toHaveLength(3);
    const meta = propertiesOf(original)!;
    vi.useFakeTimers();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const failed = vi.fn();
    const namer = new SheetNamer(s.app, failed, () => true, () => true);
    namer.focus(f);
    s.data.set(f, editBody(original, '# 新标题\n' + stripFrontmatter(original)));
    namer.edited(f);
    namer.focus(null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.name).toBe('新标题.md');
    expect(failed).not.toHaveBeenCalled();
    namer.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(propertiesOf(s.contents(f))).toMatchObject(meta);
    const after = s.contents(f);
    expect(await images()).toEqual(assets);
    const next = await s.plugin.runBackupMigration(await scanUlyssesBackupFiles(createVirtualBackup('Again.ulbackup')));
    expect(next.imported).toBe(0);
    expect(next.failed).toBe(0);
    expect(next.rows.filter(row => row.decision === 'same')).toHaveLength(first.imported);
    const other = await scanUlyssesBackupFiles(createVirtualBackup('New.ulbackup'));
    const candidate = [...other.notes, ...other.projects.flatMap(p => p.candidates)].find(c => c.sourceId === 'sheet-b')!;
    candidate.hash = 'changed-in-ulysses';
    candidate.markdown = '# Updated in Ulysses';
    const conflict = await s.plugin.runBackupMigration(other);
    expect(conflict.rows.filter(row => row.decision === 'conflict')).toHaveLength(1);
    expect(conflict.imported).toBe(0);
    expect(s.contents(f)).toBe(after);
    expect(await images()).toEqual(assets);
  });

  it('previews only eligible names and restores the old paths without rolling back new text', async () => {
    const s = setup();
    for (const dir of [scope.notes, scope.projects + '/P/Extras/Trash', scope.projects + '/Archive/P', 'Outside']) {
      await s.repo.ensureFolder(dir);
      await s.vault.create(dir + '/Untitled.md', header({ 'writer-id': 'local' }) + '# 海风');
    }
    await s.vault.create(scope.notes + '/未命名稿片 2.md', header({ 'writer-id': 'local-2' }) + '# 海风');
    await s.vault.create(scope.notes + '/Untitled 2.md', header({ 'writer-id': 'u', 'ulysses-source-id': 'old' }) + '# Import');
    await s.vault.create(scope.notes + '/Untitled 3.md', 'No ID');
    await s.vault.create(scope.notes + '/Untitled 4 new.md', header({ 'writer-id': 'z' }) + '# Explicit');
    const plan = await previewNames(s.app, scope);
    expect(plan.changes.map(c => c.to)).toEqual([scope.notes + '/海风.md', scope.notes + '/海风 2.md']);
    expect(plan.skipped).toHaveLength(2);
    expect(nameBackups(s.app, scope)).toHaveLength(0);
    const result = await applyNames(s.app, s.repo, plan);
    expect(result.applied).toHaveLength(2);
    const backup = nameBackups(s.app, scope)[0]!;
    expect(JSON.parse(s.contents(backup)).changes).toEqual(plan.changes);
    const file = s.vault.getAbstractFileByPath(plan.changes[0]!.to) as TFile;
    s.data.set(file, s.contents(file) + '\nNew content');
    const reverse = await previewNameRestore(s.app, scope, backup);
    expect((await applyNames(s.app, s.repo, reverse)).applied).toHaveLength(2);
    expect(file.path).toBe(plan.changes[0]!.from);
    expect(s.contents(file)).toContain('New content');
  });

  it('rejects a broken backup and skips changes or collisions after preview', async () => {
    const s = setup();
    await s.repo.ensureFolder(scope.notes);
    const file = await s.vault.create(scope.notes + '/Untitled.md', header({ 'writer-id': 'abc' }) + 'Notes');
    const plan = await previewNames(s.app, scope);
    const reader = vi.spyOn(s.app.vault, 'read').mockResolvedValueOnce('broken');
    await expect(applyNames(s.app, s.repo, plan)).rejects.toThrow('checksum');
    reader.mockRestore();
    expect(file.name).toBe('Untitled.md');
    vi.advanceTimersByTime(5);
    const old = s.contents(file);
    s.data.set(file, old + ' Edit');
    expect((await applyNames(s.app, s.repo, plan)).applied).toHaveLength(0);
    vi.advanceTimersByTime(5);
    s.data.set(file, old);
    await s.vault.create(plan.changes[0]!.to, 'another document');
    expect((await applyNames(s.app, s.repo, plan)).applied).toHaveLength(0);
    expect(file.name).toBe('Untitled.md');
  });
});

describe('1.5.2 version destinations', () => {
  it('opens a distinct sibling in Notes and in a Project with original attachment links and unchanged originals', async () => {
    const s = simulation();
    const opened: TFile[] = [];
    s.plugin.openFile = async f => { opened.push(f); };
    await s.repo.ensureFolder(scope.notes + '/First');
    const note = await s.notes.createNote(scope.notes + '/First', 'Photo');
    const project = await s.repo.createProject('Book');
    const draft = await s.repo.createSheet(project.rootPath, project.rootPath + '/Chapters', 'Intro');
    for (const file of [note, draft]) {
      const attachments = await s.plugin.storeSheetAttachments(file, [new File(['hello'], 'photo.png')]);
      const raw = s.contents(file);
      const properties = propertiesOf(raw)!;
      const oldBody = '# 前稿\n![照片](<./相册/照片 1.png>)\n';
      await (s.plugin as any).duplicateAndOpen(file, header(properties) + oldBody);
      const copy = opened.at(-1)!;
      expect(copy.path).not.toBe(file.path);
      expect(dirname(copy.path)).toBe(dirname(file.path));
      expect(s.contents(file)).toBe(raw);
      expect(propertiesOf(s.contents(copy))![PROP_ID]).not.toEqual(properties[PROP_ID]);
      expect(stripFrontmatter(s.contents(copy))).toBe(oldBody);
      expect(s.media.listFor(copy)[0]!.file.path).toBe(attachments[0]);
    }
    expect(s.binaries.size).toBe(2);
  });
});

describe('attachment writes during sync', () => {
  it.each(['move','lock','dirty','truncated','replacement','no metadata'])('halts on %s and never deletes stored bytes', async event => {
    const s = await legacy();
    const before = s.contents(s.sheet);
    const create = s.vault.createBinary;
    vi.spyOn(s.vault,'createBinary').mockImplementationOnce(async (path, bytes) => {
      const binary = await create(path, event === 'truncated' ? bytes.slice(0,1) : bytes);
      if (event === 'move') await s.app.fileManager.renameFile(s.sheet, scope.notes + '/A/Moved.md');
      if (event === 'lock') Object.assign(s.plugin,{lock:{isLocked:()=>true}});
      if (event === 'dirty') s.editors.push(Object.assign(new MarkdownView(),{file:s.sheet,getViewData:()=>before+'unsaved'}));
      if (event === 'replacement') {
        const get = s.vault.getAbstractFileByPath;
        vi.spyOn(s.vault,'getAbstractFileByPath').mockImplementation(p => p === path ? new TFile(p) : get(p));
      }
      if (event === 'no metadata') vi.spyOn(s.app.fileManager,'processFrontMatter').mockResolvedValueOnce(undefined);
      return binary;
    });
    await expect(s.plugin.storeSheetAttachments(s.sheet, [new File(['image'], 'new.png')])).rejects.toThrow();
    expect(s.contents(s.sheet)).toBe(before);
    expect(s.binaries.size).toBe(3);
  });
  it('does not remove an inline link if the displayed media was replaced at the same path', async () => {
    const s = await legacy();
    const record = s.media.listFor(s.sheet)[0]!;
    const get = s.vault.getAbstractFileByPath;
    vi.spyOn(s.vault,'getAbstractFileByPath').mockImplementation(p => p === record.file.path ? new TFile(p) : get(p));
    await s.plugin.removeWritingFileAttachment(s.sheet, record);
    expect(s.contents(s.sheet)).toBe(s.original);
  });
  it('detaches mixed inline and managed references in one write without touching the other attachment', async () => {
    const s = await legacy();
    const props = propertiesOf(s.original)!;
    const other = scope.notes + '/_assets/abc/doc.pdf';
    props[PROP_ATTACHMENTS] = [scope.notes + '/_assets/abc/p.png', other];
    s.data.set(s.sheet, header(props) + s.body + s.tail);
    const process = vi.spyOn(s.vault, 'process');
    const record = s.media.listFor(s.sheet)[0]!;
    expect(record.managed).toBe(true);
    expect(record.ranges).toHaveLength(2);
    await s.plugin.removeWritingFileAttachment(s.sheet, record);
    expect(process).toHaveBeenCalledOnce();
    expect(s.contents(s.sheet)).not.toContain('p.png');
    expect(propertiesOf(s.contents(s.sheet))).toEqual({...props, [PROP_ATTACHMENTS]: [other]});
    expect(s.contents(s.sheet)).toContain('写完的正文🙂');
    expect(s.binaries.size).toBe(2);
  });
  it('never silently discards malformed or unknown attachment metadata when unlinking', async () => {
    const s = await legacy();
    const props = propertiesOf(s.original)!;
    props[PROP_ATTACHMENTS] = [scope.notes + '/_assets/abc/p.png', {remote:'unrecognized'}];
    const raw = header(props) + s.body + s.tail;
    s.data.set(s.sheet, raw);
    await s.plugin.removeWritingFileAttachment(s.sheet, s.media.listFor(s.sheet)[0]!);
    expect(s.contents(s.sheet)).toBe(raw);
  });
});
