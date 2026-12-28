import { NotesRepository } from '../src/notes/notes-repository';
import { MarkdownView } from 'obsidian';
import { RemovalPlan, noteVaultChange } from '../src/removal-plan';
import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder, type TAbstractFile } from 'obsidian';

vi.mock('obsidian', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    getFrontMatterInfo(content: string) {
      const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
      return {
        exists: Boolean(match),
        frontmatter: match?.[1] ?? '',
        contentStart: match?.[0].length ?? 0,
      };
    },
    stringifyYaml(meta: Record<string, unknown>) { return serializeProperties(meta).slice(4, -4); },
    parseYaml(frontmatter: string) {
      const result: Record<string, unknown> = {};
      for (const line of frontmatter.split(/\r?\n/)) {
        const separator = line.indexOf(':');
        if (separator < 0) continue;
        const key = line.slice(0, separator).trim();
        const raw = line.slice(separator + 1).trim();
        if (!key) continue;
        if (raw.startsWith('"')) result[key] = JSON.parse(raw);
        else if (raw.startsWith("'") && raw.endsWith("'")) result[key] = raw.slice(1, -1).replace(/''/g, "'");
        else if (raw === 'true' || raw === 'false') result[key] = raw === 'true';
        else if (raw && Number.isFinite(Number(raw))) result[key] = Number(raw);
        else result[key] = raw;
      }
      return result;
    },
  };
});

import {
  PROP_FAVORITE,
  PROP_GOAL,
  PROP_ID,
  PROP_IMPORT_HASH,
  PROP_IMPORT_SOURCE,
  PROP_KIND,
  PROP_ORDER,
  PROP_SORT_INDEX,
  PROP_TYPE,
  WRITER_TYPE_PROJECT,
  WRITER_TYPE_SHEET,
} from '../src/constants';
import { deriveSheetDisplay, WritingRepository } from '../src/repository';

const PROJECT_ROOT = 'Writing/Novel';
const TRASH_ORIGIN = 'writer-trash-origin';
const TRASH_GROUP_ORIGIN = 'writer-trash-group-origin';

type TestFile = TFile & {
  basename: string;
  stat: { mtime: number; size: number };
};

function parentPath(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

function serializeProperties(properties: Record<string, unknown>): string {
  const lines = Object.entries(properties).map(([key, value]) => (
    `${key}: ${JSON.stringify(value)}`
  ));
  return `---\n${lines.join('\n')}\n---\n`;
}

function parseProperties(content: string): Record<string, unknown> {
  const match = content.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/);
  if (!match) return {};
  const properties: Record<string, unknown> = {};
  for (const line of (match[1] ?? '').split('\n')) {
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    const key = line.slice(0, separator).trim();
    const raw = line.slice(separator + 1).trim();
    if (!key) continue;
    if (raw.startsWith('"')) properties[key] = JSON.parse(raw);
    else if (raw === 'true' || raw === 'false') properties[key] = raw === 'true';
    else if (raw && Number.isFinite(Number(raw))) properties[key] = Number(raw);
    else properties[key] = raw;
  }
  return properties;
}

function replaceFrontmatter(content: string, properties: Record<string, unknown>): string {
  const body = content.replace(/^---\s*\n[\s\S]*?\n---\s*(?:\n|$)/, '');
  return `${serializeProperties(properties)}${body}`;
}

function createHarness() {
  const entries = new Map<string, TAbstractFile>();
  const contents = new Map<TFile, string>();
  const properties = new Map<TFile, Record<string, unknown>>();
  const deleted: string[] = [];
  const renamed: Array<{ from: string; to: string }> = [];

  const root = new TFolder('');
  entries.set('', root);

  const ensureFolder = (path: string): TFolder => {
    const existing = entries.get(path);
    if (existing instanceof TFolder) return existing;
    if (existing) throw new Error(`occupied: ${path}`);
    const parent = ensureFolder(parentPath(path));
    const folder = new TFolder(path);
    folder.parent = parent;
    parent.children.push(folder);
    entries.set(path, folder);
    return folder;
  };

  const attachFile = (path: string, content: string, frontmatter: Record<string, unknown>): TestFile => {
    if (entries.has(path)) throw new Error(`exists: ${path}`);
    const parent = ensureFolder(parentPath(path));
    const file = new TFile(path) as TestFile;
    file.parent = parent;
    const dot = file.name.lastIndexOf('.');
    file.basename = dot < 0 ? file.name : file.name.slice(0, dot);
    file.stat = { mtime: Date.now(), size: content.length };
    parent.children.push(file);
    entries.set(path, file);
    contents.set(file, content);
    properties.set(file, { ...frontmatter });
    return file;
  };

  const addFile = (path: string, frontmatter: Record<string, unknown>, body = ''): TestFile => (
    attachFile(path, `${serializeProperties(frontmatter)}${body}`, frontmatter)
  );
  const addNative = (path: string, content = ''): TestFile => attachFile(path, content, {});

  const removeFile = (file: TFile): void => {
    entries.delete(file.path);
    if (file.parent) file.parent.children = file.parent.children.filter((child) => child !== file);
    contents.delete(file);
    properties.delete(file);
  };

  const removeEntry = (entry: TAbstractFile): void => {
    if (entry instanceof TFolder) {
      for (const child of [...entry.children]) removeEntry(child);
      entries.delete(entry.path);
      if (entry.parent) entry.parent.children = entry.parent.children.filter((child) => child !== entry);
      return;
    }
    removeFile(entry);
  };

  ensureFolder(`${PROJECT_ROOT}/Chapters`);
  ensureFolder(`${PROJECT_ROOT}/Extras/Templates`);
  ensureFolder(`${PROJECT_ROOT}/Extras/Research Notes`);
  ensureFolder(`${PROJECT_ROOT}/Extras/Trash`);
  addFile(`${PROJECT_ROOT}/_project.md`, {
    [PROP_TYPE]: WRITER_TYPE_PROJECT,
    [PROP_ID]: 'project-id',
  });

  const trashFile = vi.fn(async (file: TAbstractFile) => {
    deleted.push(file.path);
    removeEntry(file);
  });
  const renameFile = vi.fn(async (file: TAbstractFile, nextPath: string) => {
    if (entries.has(nextPath)) throw new Error(`exists: ${nextPath}`);
    const from = file.path;
    const nextParent = entries.get(parentPath(nextPath));
    if (!(nextParent instanceof TFolder)) throw new Error(`missing folder: ${parentPath(nextPath)}`);
    if (file instanceof TFile) {
      if (file.parent) file.parent.children = file.parent.children.filter((child) => child !== file);
      entries.delete(from);
      file.path = nextPath;
      file.name = nextPath.split('/').pop() ?? nextPath;
      const dot = file.name.lastIndexOf('.');
      (file as TestFile).basename = dot < 0 ? file.name : file.name.slice(0, dot);
      file.extension = dot < 0 ? '' : file.name.slice(dot + 1);
      file.parent = nextParent;
      nextParent.children.push(file);
      entries.set(nextPath, file);
    } else if (file instanceof TFolder) {
      const descendants = Array.from(entries.values())
        .filter((entry) => entry.path === from || entry.path.startsWith(`${from}/`))
        .sort((left, right) => left.path.length - right.path.length);
      if (file.parent) file.parent.children = file.parent.children.filter((child) => child !== file);
      for (const entry of descendants) entries.delete(entry.path);
      for (const entry of descendants) {
        const suffix = entry.path === from ? '' : entry.path.slice(from.length);
        entry.path = `${nextPath}${suffix}`;
        entry.name = entry.path.split('/').pop() ?? entry.path;
        if (entry instanceof TFile) {
          const dot = entry.name.lastIndexOf('.');
          entry.basename = dot < 0 ? entry.name : entry.name.slice(0, dot);
          entry.extension = dot < 0 ? '' : entry.name.slice(dot + 1);
        }
        entries.set(entry.path, entry);
      }
      file.parent = nextParent;
      nextParent.children.push(file);
    }
    renamed.push({ from, to: nextPath });
  });
  const processFrontMatter = vi.fn(async (file: TFile, callback: (value: Record<string, unknown>) => void) => {
    const value = properties.get(file) ?? {};
    callback(value);
    properties.set(file, value);
    const nextContent = replaceFrontmatter(contents.get(file) ?? '', value);
    contents.set(file, nextContent);
    (file as TestFile).stat = { mtime: Date.now(), size: nextContent.length };
  });
  const vaultDelete = vi.fn(async () => { throw Error("Unexpected permanent deletion"); });

  const app = {
    vault: {
      getAbstractFileByPath: vi.fn((path: string) => entries.get(path) ?? null),
      createFolder: vi.fn(async (path: string) => ensureFolder(path)),
      create: vi.fn(async (path: string, content: string) => attachFile(path, content, parseProperties(content))),
      readBinary: async (file: TFile) => new TextEncoder().encode(contents.get(file) ?? '').buffer,
      read: vi.fn(async (file: TFile) => contents.get(file) ?? ''),
      cachedRead: vi.fn(async (file: TFile) => contents.get(file) ?? ''),
      delete: vaultDelete,
    },
    fileManager: {
      getTrashOption: () => 'local',
      processFrontMatter,
      renameFile,
      trashFile,
    },
    metadataCache: {
      getFileCache: vi.fn((file: TFile) => {
        const frontmatter = properties.get(file);
        return frontmatter ? { frontmatter } : null;
      }),
    },
  };
  const repository = new WritingRepository(app as never, () => ({
    rootFolder: 'Writing',
    notesFolder: 'Notes',
    defaultGoalWords: 0,
    focusLineWidth: 760,
    showMaterialsInLibrary: true,
    manuscriptLight: true,
  }));

  const addSheet = (
    path: string,
    options: { id?: string; kind?: 'draft' | 'material'; order?: number; body?: string; extra?: Record<string, unknown> } = {},
  ): TestFile => addFile(path, {
    [PROP_TYPE]: WRITER_TYPE_SHEET,
    [PROP_ID]: options.id ?? `id-${path}`,
    [PROP_KIND]: options.kind ?? 'draft',
    [PROP_ORDER]: options.order ?? 1000,
    [PROP_SORT_INDEX]: options.order ?? 1000,
    [PROP_FAVORITE]: false,
    [PROP_GOAL]: 0,
    ...(options.extra ?? {}),
  }, options.body ?? '');

  return {
    addFile,
    addNative,
    addSheet,
    app,
    contents,
    deleted,
    entries,
    properties,
    renamed,
    repository,
    trashFile,
  };
}

describe('sheet display text', () => {
  it('uses the first body line as title and the next three useful lines as excerpt', () => {
    const markdown = '---\nwriter-type: sheet\n---\n\n# **Opening Night**\n\n- First beat\n> Second beat\n`Third beat`\nFourth beat';

    expect(deriveSheetDisplay(markdown, 'Scene')).toEqual({
      title: 'Opening Night',
      hasExplicitTitle: true,
      hasPreviewText: true,
      excerpt: 'First beat\nSecond beat\nThird beat',
    });
  });

  it('keeps a file-operation label separate from the empty Sheet preview', () => {
    expect(deriveSheetDisplay('---\nwriter-type: sheet\n---\n\n', '未命名稿片')).toEqual({
      title: '未命名稿片',
      excerpt: '',
      hasExplicitTitle: false,
      hasPreviewText: false,
    });
  });
});

describe('project library documents and groups', () => {
  it('creates only the default first group and reserved Extras structure for a new Project', async () => {
    const test = createHarness();

    const project = await test.repository.createProject('Fresh');

    expect(project.rootPath).toBe('Writing/Fresh');
    expect(test.entries.has('Writing/Fresh/Chapters')).toBe(true);
    expect(test.entries.has('Writing/Fresh/Extras/Templates')).toBe(true);
    expect(test.entries.has('Writing/Fresh/Extras/Trash')).toBe(true);
    expect(test.entries.has('Writing/Fresh/Extras/Research Notes')).toBe(false);
    expect(test.entries.has('Writing/Fresh/_project.md')).toBe(false);
    expect(project.file).toBeNull();
  });

  it('recognizes a manually dragged first-level folder as a Project without metadata', async () => {
    const test = createHarness();
    test.addNative('Writing/Dragged/Draft.md', '# Draft\n\nPlain Markdown.');

    const projects = await test.repository.listProjects();
    const dragged = projects.find((project) => project.rootPath === 'Writing/Dragged');

    expect(dragged).toMatchObject({
      id: 'Writing/Dragged',
      name: 'Dragged',
      rootPath: 'Writing/Dragged',
      file: null,
      goalWords: 0,
    });
  });

  it('archives Projects inside the Projects root and keeps their sheets addressable', async () => {
    const test = createHarness();
    const sheet = test.addSheet(`${PROJECT_ROOT}/Chapters/Opening.md`, {
      body: '# Opening\n\nFirst scene.',
    });

    const archived = await test.repository.archiveProject(PROJECT_ROOT);

    expect(archived.path).toBe('Writing/Archive/Novel');
    expect(test.repository.findProjectRoot(sheet)).toBe('Writing/Archive/Novel');
    await expect(test.repository.listProjects()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: 'Novel',
        rootPath: 'Writing/Archive/Novel',
        archived: true,
      }),
    ]));

    const restored = await test.repository.restoreProject(archived.path);
    expect(restored.path).toBe(PROJECT_ROOT);
    expect(test.repository.findProjectRoot(sheet)).toBe(PROJECT_ROOT);
  });

  it('lists ordinary Markdown dragged into a Project group as a sheet', async () => {
    const test = createHarness();
    const plain = test.addNative(`${PROJECT_ROOT}/Chapters/Plain.md`, '# Plain\n\nNo Ulixes frontmatter.');

    const documents = await test.repository.listDocuments(`${PROJECT_ROOT}/Chapters`, false);

    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      id: plain.path,
      title: 'Plain',
      documentType: 'markdown',
      file: plain,
    });
  });

  it('lists writer Markdown together with Canvas and Base documents', async () => {
    const test = createHarness();
    const sheet = test.addSheet(`${PROJECT_ROOT}/Chapters/Opening.md`, {
      body: '# Opening\n\nFirst scene.',
      order: 1000,
    });
    const canvas = test.addNative(`${PROJECT_ROOT}/Chapters/Story map.canvas`, '{"nodes":[],"edges":[]}');
    const base = test.addNative(`${PROJECT_ROOT}/Chapters/Characters.base`, 'views: []');
    const pdf = test.addNative(`${PROJECT_ROOT}/Chapters/Reference.pdf`, 'PDF');
    const internal = test.addNative(`${PROJECT_ROOT}/_assets/Hidden.canvas`, '{}');
    sheet.stat.mtime = 40;
    canvas.stat.mtime = 30;
    base.stat.mtime = 20;

    const documents = await test.repository.listDocuments(PROJECT_ROOT, true);

    expect(documents.map((document) => document.documentType)).toEqual(['markdown', 'canvas', 'base']);
    expect(documents[0]?.sheet?.file).toBe(sheet);
    expect(documents[1]).toMatchObject({ title: 'Story map', sheet: null });
    expect(documents.some((document) => document.file === pdf || document.file === internal)).toBe(false);
  });

  it('creates each supported document type inside the requested Project group', async () => {
    const test = createHarness();

    const canvas = await test.repository.createDocument(
      PROJECT_ROOT,
      `${PROJECT_ROOT}/Chapters`,
      'Beat board',
      'canvas',
    );
    const base = await test.repository.createDocument(
      PROJECT_ROOT,
      `${PROJECT_ROOT}/Chapters`,
      'Characters',
      'base',
    );
    const markdown = await test.repository.createDocument(
      PROJECT_ROOT,
      `${PROJECT_ROOT}/Chapters`,
      'Opening',
      'markdown',
    );

    expect(canvas.path).toBe(`${PROJECT_ROOT}/Chapters/Beat board.canvas`);
    expect(base.path).toBe(`${PROJECT_ROOT}/Chapters/Characters.base`);
    expect(markdown.path).toBe(`${PROJECT_ROOT}/Chapters/Opening.md`);
    expect(test.contents.get(canvas)).toContain('"nodes"');
    const baseContent = test.contents.get(base);
    expect(baseContent).toContain('file.inFolder(this.file.folder)');
    expect(baseContent).toContain('file.path != this.file.path');
    expect(baseContent).not.toContain(`${PROJECT_ROOT}/Chapters`);
    expect(test.properties.get(markdown)).toMatchObject({
      [PROP_TYPE]: WRITER_TYPE_SHEET,
      [PROP_KIND]: 'draft',
    });
  });

  it('renames the default first group while keeping reserved Extras roles fixed', async () => {
    const test = createHarness();
    const chapter = test.addSheet(`${PROJECT_ROOT}/Chapters/Opening.md`);

    const renamed = await test.repository.renameGroup(PROJECT_ROOT, `${PROJECT_ROOT}/Chapters`, 'Drafts');

    expect(renamed.path).toBe(`${PROJECT_ROOT}/Drafts`);
    expect(chapter.path).toBe(`${PROJECT_ROOT}/Drafts/Opening.md`);
    expect(test.entries.has(`${PROJECT_ROOT}/Chapters`)).toBe(false);
    expect(test.entries.has(`${PROJECT_ROOT}/Drafts/Opening.md`)).toBe(true);
    await expect(test.repository.renameGroup(PROJECT_ROOT, `${PROJECT_ROOT}/Extras`, 'Materials'))
      .rejects.toThrow('结构组');
  });

  it('moves an ordinary group intact to Project Trash and preserves a restorable origin', async () => {
    const test = createHarness();
    const scene = test.addSheet(`${PROJECT_ROOT}/World/Act One/Scene.md`, { id: 'scene-id' });
    test.addNative(`${PROJECT_ROOT}/World/reference.pdf`, 'PDF');

    const moved = await test.repository.moveGroupToTrash(`${PROJECT_ROOT}/World`, PROJECT_ROOT);

    expect(moved.path).toBe(`${PROJECT_ROOT}/Extras/Trash/World`);
    expect(scene.path).toBe(`${PROJECT_ROOT}/Extras/Trash/World/Act One/Scene.md`);
    expect(test.entries.has(`${PROJECT_ROOT}/Extras/Trash/World/reference.pdf`)).toBe(true);
    expect(test.properties.get(scene)).toMatchObject({
      [TRASH_ORIGIN]: `${PROJECT_ROOT}/World/Act One`,
      [TRASH_GROUP_ORIGIN]: `${PROJECT_ROOT}/World`,
    });
    await expect(test.repository.moveGroupToTrash(`${PROJECT_ROOT}/Extras`, PROJECT_ROOT))
      .rejects.toThrow('结构组');

    await test.repository.restoreSheetFromTrash(scene, PROJECT_ROOT);
    expect(scene.path).toBe(`${PROJECT_ROOT}/World/Act One/Scene.md`);
    expect(test.properties.get(scene)).not.toHaveProperty(TRASH_GROUP_ORIGIN);
  });

  it('renames a Project folder without relying on a marker document', async () => {
    const test = createHarness();
    const sheet = test.addSheet(`${PROJECT_ROOT}/Chapters/Opening.md`);

    const renamed = await test.repository.renameProject(PROJECT_ROOT, 'Renamed Book');

    expect(renamed.path).toBe('Writing/Renamed Book');
    expect(sheet.path).toBe('Writing/Renamed Book/Chapters/Opening.md');
    expect(test.entries.has(PROJECT_ROOT)).toBe(false);
    expect(test.entries.has('Writing/Renamed Book/Chapters/Opening.md')).toBe(true);
  });

  it('uses the first top-level content group and creates Content when none exists', async () => {
    const test = createHarness();

    expect(await test.repository.defaultMainGroup(PROJECT_ROOT)).toBe(`${PROJECT_ROOT}/Chapters`);

    const chapters = test.entries.get(`${PROJECT_ROOT}/Chapters`);
    expect(chapters).toBeInstanceOf(TFolder);
    test.entries.delete(`${PROJECT_ROOT}/Chapters`);
    if (chapters instanceof TFolder && chapters.parent) {
      chapters.parent.children = chapters.parent.children.filter((child) => child !== chapters);
    }

    expect(await test.repository.defaultMainGroup(PROJECT_ROOT)).toBe(`${PROJECT_ROOT}/Content`);
    expect(test.entries.get(`${PROJECT_ROOT}/Content`)).toBeInstanceOf(TFolder);
  });
});

describe('project sheet operations', () => {
  it('duplicates body and relative asset links with a fresh identity, order, and collision-free path', async () => {
    const test = createHarness();
    const source = test.addSheet(`${PROJECT_ROOT}/Extras/Templates/Scene.md`, {
      id: 'source-id',
      kind: 'material',
      order: 1000,
      body: '# Scene\n\n![Photo](../../_assets/source/photo.png)\nKeep this text.',
      extra: {
        custom: 'preserved',
        [PROP_IMPORT_HASH]: 'old-hash',
        [PROP_IMPORT_SOURCE]: 'old-source',
        [TRASH_ORIGIN]: `${PROJECT_ROOT}/Extras/Templates`,
      },
    });
    test.addSheet(`${PROJECT_ROOT}/Chapters/Scene.md`, { order: 4000 });

    const duplicate = await test.repository.duplicateSheetToGroup(
      source,
      PROJECT_ROOT,
      `${PROJECT_ROOT}/Chapters`,
      'draft',
    );

    expect(duplicate.path).toBe(`${PROJECT_ROOT}/Chapters/Scene 2.md`);
    expect(test.contents.get(duplicate)).toContain('![Photo](../_assets/source/photo.png)');
    expect(test.contents.get(duplicate)).toContain('Keep this text.');
    expect(test.properties.get(duplicate)).toMatchObject({
      [PROP_TYPE]: WRITER_TYPE_SHEET,
      [PROP_KIND]: 'draft',
      // Creation-at-top: the fresh key steps below the fixture's minimum.
      [PROP_ORDER]: 0,
      [PROP_SORT_INDEX]: 0,
      custom: 'preserved',
    });
    expect(test.properties.get(duplicate)?.[PROP_ID]).not.toBe('source-id');
    expect(test.properties.get(duplicate)).not.toHaveProperty(PROP_IMPORT_HASH);
    expect(test.properties.get(duplicate)).not.toHaveProperty(PROP_IMPORT_SOURCE);
    expect(test.properties.get(duplicate)).not.toHaveProperty(TRASH_ORIGIN);
  });

  it('duplicates the supplied editor content and validates its frontmatter instead of persisted cache state', async () => {
    const test = createHarness();
    const source = test.addSheet(`${PROJECT_ROOT}/Chapters/Live.md`, {
      id: 'persisted-id',
      kind: 'draft',
      body: '# Persisted text',
    });
    const editorContent = `${serializeProperties({
      [PROP_TYPE]: WRITER_TYPE_SHEET,
      [PROP_ID]: 'editor-id',
      [PROP_KIND]: 'material',
      [PROP_ORDER]: 1000,
      [PROP_SORT_INDEX]: 1000,
      custom: 'from-editor',
    })}# Unsaved editor text\n\nLatest paragraph.`;

    const duplicate = await test.repository.duplicateSheetToGroup(
      source,
      PROJECT_ROOT,
      `${PROJECT_ROOT}/Extras/Templates`,
      undefined,
      editorContent,
    );

    expect(test.contents.get(duplicate)).toContain('# Unsaved editor text');
    expect(test.contents.get(duplicate)).toContain('Latest paragraph.');
    expect(test.contents.get(duplicate)).not.toContain('# Persisted text');
    expect(test.properties.get(duplicate)).toMatchObject({
      [PROP_KIND]: 'material',
      custom: 'from-editor',
    });
  });

  it('accepts ordinary Markdown editor content and promotes the copy to an Ulixes sheet', async () => {
    const test = createHarness();
    const source = test.addSheet(`${PROJECT_ROOT}/Chapters/Live.md`);
    const nonSheetContent = `${serializeProperties({ [PROP_TYPE]: 'note' })}# Do not copy`;

    const copy = await test.repository.duplicateSheetToGroup(
      source,
      PROJECT_ROOT,
      `${PROJECT_ROOT}/Extras/Templates`,
      undefined,
      nonSheetContent,
    );

    expect(test.contents.get(copy)).toContain('# Do not copy');
    expect(test.properties.get(copy)).toMatchObject({
      [PROP_TYPE]: WRITER_TYPE_SHEET,
      [PROP_KIND]: 'draft',
    });
  });

  it('moves a sheet with FileManager link safety and never overwrites the target', async () => {
    const test = createHarness();
    const source = test.addSheet(`${PROJECT_ROOT}/Chapters/Scene.md`, { id: 'scene-id' });
    test.addSheet(`${PROJECT_ROOT}/Extras/Research Notes/Scene.md`);

    const moved = await test.repository.moveSheetToGroup(
      source,
      PROJECT_ROOT,
      `${PROJECT_ROOT}/Extras/Research Notes`,
    );

    expect(moved).toBe(source);
    expect(moved.path).toBe(`${PROJECT_ROOT}/Extras/Research Notes/Scene 2.md`);
    expect(test.renamed).toEqual([{
      from: `${PROJECT_ROOT}/Chapters/Scene.md`,
      to: `${PROJECT_ROOT}/Extras/Research Notes/Scene 2.md`,
    }]);
    expect(test.properties.get(moved)?.[PROP_ID]).toBe('scene-id');
  });

  it('stores the source group in Trash metadata and restores without overwriting', async () => {
    const test = createHarness();
    const source = test.addSheet(`${PROJECT_ROOT}/Chapters/Opening.md`, { id: 'opening-id' });

    await test.repository.moveSheetToTrash(source, PROJECT_ROOT);

    expect(source.path).toBe(`${PROJECT_ROOT}/Extras/Trash/Opening.md`);
    expect(test.properties.get(source)?.[TRASH_ORIGIN]).toBe(`${PROJECT_ROOT}/Chapters`);
    test.addSheet(`${PROJECT_ROOT}/Chapters/Opening.md`, { id: 'replacement-id' });

    await test.repository.restoreSheetFromTrash(source, PROJECT_ROOT);

    expect(source.path).toBe(`${PROJECT_ROOT}/Chapters/Opening 2.md`);
    expect(test.properties.get(source)).not.toHaveProperty(TRASH_ORIGIN);
    expect(test.properties.get(source)?.[PROP_ID]).toBe('opening-id');
  });

  it('restores to the current main group when the saved group was renamed', async () => {
    const test = createHarness();
    const source = test.addSheet(`${PROJECT_ROOT}/Chapters/Opening.md`, { id: 'opening-id' });

    await test.repository.moveSheetToTrash(source, PROJECT_ROOT);
    await test.repository.renameGroup(PROJECT_ROOT, `${PROJECT_ROOT}/Chapters`, 'Drafts');
    await test.repository.restoreSheetFromTrash(source, PROJECT_ROOT);

    expect(source.path).toBe(`${PROJECT_ROOT}/Drafts/Opening.md`);
    expect(test.entries.has(`${PROJECT_ROOT}/Chapters`)).toBe(false);
    expect(test.properties.get(source)).not.toHaveProperty(TRASH_ORIGIN);
  });

  it('uses Obsidian deletion preferences for only writer sheets already inside the project Trash', async () => {
    const test = createHarness();
    const chapter = test.addSheet(`${PROJECT_ROOT}/Chapters/Keep.md`);
    const trashed = test.addSheet(`${PROJECT_ROOT}/Extras/Trash/Delete.md`);

    await expect(test.repository.removeFromProjectTrash(chapter, PROJECT_ROOT)).rejects.toThrow('Trash');
    await expect(test.repository.removeFromProjectTrash(trashed, PROJECT_ROOT)).resolves.toBeUndefined();

    expect(test.deleted).toEqual([`${PROJECT_ROOT}/Extras/Trash/Delete.md`]);
    expect(test.trashFile).toHaveBeenCalledExactlyOnceWith(trashed);
    expect(test.app.vault.delete).not.toHaveBeenCalled();
  });

  it('uses Obsidian deletion preferences for ordinary Markdown already inside Project Trash', async () => {
    const test = createHarness();
    const stale = test.addSheet(`${PROJECT_ROOT}/Extras/Trash/Stale.md`);
    test.contents.set(stale, `${serializeProperties({ [PROP_TYPE]: 'note' })}# Keep me`);

    await expect(test.repository.removeFromProjectTrash(stale, PROJECT_ROOT))
      .resolves.toBeUndefined();

    expect(test.deleted).toEqual([`${PROJECT_ROOT}/Extras/Trash/Stale.md`]);
    expect(test.entries.has(stale.path)).toBe(false);
  });

  it('removes only approved files, preserving folder shells in Project Trash', async () => {
    const test = createHarness();
    test.addSheet(`${PROJECT_ROOT}/Extras/Trash/One.md`);
    test.addSheet(`${PROJECT_ROOT}/Extras/Trash/Old/Two.md`);
    test.addNative(`${PROJECT_ROOT}/Extras/Trash/reference.pdf`, 'PDF');

    await expect(test.repository.emptyProjectTrash(PROJECT_ROOT)).resolves.toBe(3);

    expect(test.deleted).toHaveLength(3);
    expect(test.deleted[1]).toBe(PROJECT_ROOT + '/Extras/Trash/Old/Two.md');
    expect(test.deleted).toEqual(expect.arrayContaining([
      `${PROJECT_ROOT}/Extras/Trash/One.md`,
      `${PROJECT_ROOT}/Extras/Trash/reference.pdf`,
    ]));
    expect(test.entries.has(`${PROJECT_ROOT}/Extras/Trash/Old/Two.md`)).toBe(false);
    expect(test.entries.has(`${PROJECT_ROOT}/Extras/Trash/Old`)).toBe(true);
    expect(test.entries.has(`${PROJECT_ROOT}/Extras/Trash/reference.pdf`)).toBe(false);
  });

  it('treats stale metadata as ordinary Markdown while emptying Trash', async () => {
    const test = createHarness();
    test.addSheet(`${PROJECT_ROOT}/Extras/Trash/Delete.md`);
    const stale = test.addSheet(`${PROJECT_ROOT}/Extras/Trash/Keep.md`);
    test.contents.set(stale, `${serializeProperties({ [PROP_TYPE]: 'note' })}# Keep me`);

    await expect(test.repository.emptyProjectTrash(PROJECT_ROOT)).resolves.toBe(2);

    expect(test.deleted).toEqual(expect.arrayContaining([
      `${PROJECT_ROOT}/Extras/Trash/Delete.md`,
      `${PROJECT_ROOT}/Extras/Trash/Keep.md`,
    ]));
    expect(test.entries.has(stale.path)).toBe(false);
  });

  it('rejects cross-project sources and targets before moving anything', async () => {
    const test = createHarness();
    const source = test.addSheet(`${PROJECT_ROOT}/Chapters/Safe.md`);

    await expect(test.repository.moveSheetToGroup(source, PROJECT_ROOT, 'Writing/Other/Chapters'))
      .rejects.toThrow('项目内');

    expect(test.renamed).toHaveLength(0);
  });

  it('treats a nested legacy marker as metadata, not as a second Project boundary', async () => {
    const test = createHarness();
    const source = test.addSheet(`${PROJECT_ROOT}/Chapters/Safe.md`);
    test.addFile(`${PROJECT_ROOT}/Nested/_project.md`, {
      [PROP_TYPE]: WRITER_TYPE_PROJECT,
      [PROP_ID]: 'nested-project-id',
    });

    const moved = await test.repository.moveSheetToGroup(
      source,
      PROJECT_ROOT,
      `${PROJECT_ROOT}/Nested/New Group`,
    );

    expect(moved.path).toBe(`${PROJECT_ROOT}/Nested/New Group/Safe.md`);
    expect(test.entries.has(`${PROJECT_ROOT}/Nested/New Group`)).toBe(true);
    expect(test.renamed).toHaveLength(1);
  });
});

it('does not delete a sheet restored on another device during an earlier trash deletion', async () => {
  const test = createHarness();
  const first = test.addSheet(PROJECT_ROOT + '/Extras/Trash/A.md');
  const rescued = test.addSheet(PROJECT_ROOT + '/Extras/Trash/B.md');
  const restored = PROJECT_ROOT + '/Chapters/B.md';
  const original = test.trashFile.getMockImplementation()!;
  test.trashFile.mockImplementationOnce(async entry => {
    expect(entry).toBe(first);
    await original(entry);
    await test.app.fileManager.renameFile(rescued, restored);
  });
  await expect(test.repository.emptyProjectTrash(PROJECT_ROOT)).rejects.toThrow();
  expect(test.entries.get(restored)).toBe(rescued);
  expect(test.trashFile).toHaveBeenCalledTimes(1);
});

it.each(['replacement', 'same-size edit', 'new file', 'mtime'])('cancels stale deletion approval on %s', async change => {
  const test = createHarness();
  const file = test.addSheet(PROJECT_ROOT + '/Extras/Trash/A.md');
  const plan = new RemovalPlan([file]);
  if (change === 'replacement') test.entries.set(file.path, new TFile(file.path));
  if (change === 'same-size edit') noteVaultChange(file);
  if (change === 'new file') test.addSheet(PROJECT_ROOT + '/Extras/Trash/new.md');
  if (change === 'mtime') file.stat.mtime++;
  await expect(test.repository.emptyProjectTrash(PROJECT_ROOT, plan)).rejects.toThrow();
  expect(test.trashFile).not.toHaveBeenCalled();
});

it('never recursively removes files that arrive inside a previously empty folder', async () => {
  const test = createHarness();
  const file = test.addSheet(PROJECT_ROOT + '/Extras/Trash/Old/A.md');
  const incoming = PROJECT_ROOT + '/Extras/Trash/Old/New.md';
  const original = test.trashFile.getMockImplementation()!;
  test.trashFile.mockImplementationOnce(async () => {
    await original(file);
    test.addSheet(incoming);
  });
  await expect(test.repository.emptyProjectTrash(PROJECT_ROOT)).rejects.toThrow();
  expect(test.entries.has(incoming)).toBe(true);
  expect(test.trashFile).toHaveBeenCalledExactlyOnceWith(file);
});

it('stops a legacy order upgrade before overwriting a newer device order and rolls back only its own changes', async () => {
  const test = createHarness();
  const a = test.addSheet(PROJECT_ROOT + '/Chapters/A.md', {order: 10});
  const b = test.addSheet(PROJECT_ROOT + '/Chapters/B.md', {order: 10});
  const original = test.app.fileManager.processFrontMatter.getMockImplementation()!;
  test.app.fileManager.processFrontMatter.mockImplementationOnce(async (file, update) => {
    await original(file, update);
    test.properties.get(b)![PROP_SORT_INDEX] = 333;
  });
  await expect(test.repository.ensurePortableProjectOrders(PROJECT_ROOT)).rejects.toThrow();
  expect(test.properties.get(a)![PROP_SORT_INDEX]).toBe(10);
  expect(test.properties.get(b)![PROP_SORT_INDEX]).toBe(333);
});

it('publishes an independent copy in one write and leaves an immediate sync edit alone', async () => {
  const test = createHarness();
  const source = test.addSheet(PROJECT_ROOT + '/Chapters/A.md', { id:'first' });
  const create = test.app.vault.create.getMockImplementation()!;
  test.app.vault.create.mockImplementationOnce(async (path, text) => {
    const id = parseProperties(text)[PROP_ID];
    expect(id).toBeTruthy();
    expect(id).not.toBe('first');
    expect(text.endsWith('\n\r\n    code\r\n')).toBe(true);
    const file = await create(path, text);
    test.contents.set(file, 'new content');
    return file;
  });
  const copy = await test.repository.duplicateSheetToGroup(source, PROJECT_ROOT, PROJECT_ROOT + '/Chapters',
    undefined, '\uFEFF---\r\nwriter-id: first\r\n---\r\n\r\n    code\r\n');
  expect(test.contents.get(copy)).toBe('new content');
  expect(test.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
  expect(test.deleted).toEqual([]);
});

it('stops a copy when sync changes the source even with unchanged size and date', async () => {
  const test = createHarness();
  const source = test.addSheet(PROJECT_ROOT + '/Chapters/A.md');
  const copy = test.repository.duplicateSheetToGroup(source, PROJECT_ROOT, PROJECT_ROOT + '/Chapters');
  noteVaultChange(source);
  await expect(copy).rejects.toThrow('文稿已变化');
  expect(test.app.vault.create).not.toHaveBeenCalled();
});

it('stops the entire empty operation before deleting a first sheet if another has an unsaved draft', async () => {
  const test = createHarness();
  test.addSheet(PROJECT_ROOT + '/Extras/Trash/A.md');
  const file = test.addSheet(PROJECT_ROOT + '/Extras/Trash/B.md');
  const view = Object.assign(Object.create(MarkdownView.prototype), { file, getViewData: () => 'unsaved' });
  Object.assign(test.app, { workspace: { getLeavesOfType: () => [{view}] } });
  Object.assign(test.app.vault, { read: async () => 'disk' });
  await expect(test.repository.emptyProjectTrash(PROJECT_ROOT)).rejects.toThrow('尚未保存');
  expect(test.deleted).toEqual([]);
});

it('does not follow a project sheet moved by sync while metadata is being written', async () => {
  const test = createHarness();
  const source = test.addSheet(PROJECT_ROOT + '/Chapters/A.md');
  const path = PROJECT_ROOT + '/Chapters/Renamed.md';
  const original = test.app.fileManager.processFrontMatter.getMockImplementation()!;
  test.app.fileManager.processFrontMatter.mockImplementationOnce(async (file, update) => {
    await original(file, update);
    await test.app.fileManager.renameFile(file, path);
  });
  await expect(test.repository.moveSheetToTrash(source, PROJECT_ROOT)).rejects.toThrow();
  expect(test.entries.get(path)).toBe(source);
  expect(test.renamed).toHaveLength(1);
});

it.each([TRASH_ORIGIN, TRASH_GROUP_ORIGIN])('preserves a newer %s instead of restoring to a stale group', async key => {
  const test = createHarness();
  const file = test.addSheet(PROJECT_ROOT + '/Extras/Trash/A.md', {
    extra: { [TRASH_ORIGIN]: PROJECT_ROOT + '/Chapters' },
  });
  const original = test.app.fileManager.processFrontMatter.getMockImplementation()!;
  const synced = PROJECT_ROOT + '/Synced';
  test.app.fileManager.processFrontMatter.mockImplementationOnce(async (target, update) => {
    test.properties.get(target)![key] = synced;
    await original(target, update);
  });
  await expect(test.repository.restoreSheetFromTrash(file, PROJECT_ROOT)).rejects.toThrow();
  expect(test.properties.get(file)![key]).toBe(synced);
  expect(test.renamed).toEqual([]);
});

it('rejects restoring to a folder replaced while preparing the move', async () => {
  const test = createHarness();
  const folder = PROJECT_ROOT + '/Chapters';
  const file = test.addSheet(PROJECT_ROOT + '/Extras/Trash/A.md', { extra: { [TRASH_ORIGIN]: folder } });
  const original = test.app.fileManager.processFrontMatter.getMockImplementation()!;
  test.app.fileManager.processFrontMatter.mockImplementationOnce(async (source, update) => {
    test.entries.set(folder, new TFolder(folder));
    await original(source, update);
  });
  await expect(test.repository.restoreSheetFromTrash(file, PROJECT_ROOT)).rejects.toThrow();
  expect(test.properties.get(file)![TRASH_ORIGIN]).toBe(folder);
  expect(test.renamed).toEqual([]);
});

it('does not move a changed file when only the vault revision changed during a read', async () => {
  const test = createHarness();
  const file = test.addSheet(PROJECT_ROOT + '/Chapters/A.md');
  test.app.vault.cachedRead.mockImplementationOnce(async source => {
    noteVaultChange(source);
    return test.contents.get(source)!;
  });
  await expect(test.repository.moveSheetToTrash(file, PROJECT_ROOT)).rejects.toThrow();
  expect(test.renamed).toEqual([]);
  expect(test.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
});

it('stops before deleting a newly opened, dirty editor even without a change event', async () => {
  const test = createHarness();
  test.addSheet(PROJECT_ROOT + '/Extras/Trash/A.md');
  const file = test.addSheet(PROJECT_ROOT + '/Extras/Trash/B.md');
  const leaves: unknown[] = [];
  Object.assign(test.app, { workspace: { getLeavesOfType: () => leaves } });
  const original = test.trashFile.getMockImplementation()!;
  test.trashFile.mockImplementationOnce(async entry => {
    await original(entry);
    leaves.push({view: Object.assign(Object.create(MarkdownView.prototype), {file, getViewData: () => 'dirty'})});
  });
  await expect(test.repository.emptyProjectTrash(PROJECT_ROOT)).rejects.toThrow();
  expect(test.entries.get(file.path)).toBe(file);
  expect(test.deleted).toHaveLength(1);
});

it.each(['move', 'arrival', 'edit'])('aborts a group trash operation on a concurrent %s and rolls back safe markers', async event => {
  const test = createHarness();
  const group = PROJECT_ROOT + '/Chapters';
  const first = test.addSheet(group + '/A.md', {extra: {[TRASH_ORIGIN]: 'old'}});
  const second = test.addSheet(group + '/B.md');
  const original = test.app.fileManager.processFrontMatter.getMockImplementation()!;
  test.app.fileManager.processFrontMatter.mockImplementationOnce(async (source, update) => {
    await original(source, update);
    if (event === 'move') await test.app.fileManager.renameFile(second, PROJECT_ROOT + '/B.md');
    if (event === 'arrival') test.addNative(group + '/New.png', 'image');
    if (event === 'edit') noteVaultChange(second);
  });
  await expect(test.repository.moveGroupToTrash(group, PROJECT_ROOT)).rejects.toThrow();
  expect(test.entries.get(group)).toBe(first.parent);
  expect(test.properties.get(first)![TRASH_ORIGIN]).toBe('old');
  expect(test.properties.get(second)).not.toHaveProperty(TRASH_GROUP_ORIGIN);
  if (event === 'arrival') expect(test.entries.has(group + '/New.png')).toBe(true);
});

it('does not roll a synced recovery location back when a group move fails', async () => {
  const test = createHarness();
  const group = PROJECT_ROOT + '/Chapters';
  const file = test.addSheet(group + '/A.md');
  test.app.fileManager.renameFile.mockImplementationOnce(async () => {
    test.properties.get(file)![TRASH_ORIGIN] = 'Synced';
    throw new Error('offline');
  });
  await expect(test.repository.moveGroupToTrash(group, PROJECT_ROOT)).rejects.toThrow('未能回滚');
  expect(test.properties.get(file)![TRASH_ORIGIN]).toBe('Synced');
});

it.each(['confirmation', 'during move', 'replacement', 'lock'])('protects Notes and native files against stale moves (%s)', async change => {
  const test = createHarness();
  const file = test.addNative('Notes/Inbox/A.canvas');
  const removal = new RemovalPlan([file]);
  const path = 'Notes/Trash';
  let locked = false;
  const repository = new WritingRepository(test.app as never, () => ({rootFolder: 'Writing'} as never), {
    openSheets: () => () => undefined, allowed: () => !locked,
  });
  if (change === 'confirmation') noteVaultChange(file);
  const original = test.app.vault.createFolder.getMockImplementation()!;
  test.app.vault.createFolder.mockImplementationOnce(async target => {
    if (change === 'during move') await test.app.fileManager.renameFile(file, 'Notes/A.canvas');
    if (change === 'replacement') test.entries.set(file.path, new TFile(file.path));
    if (change === 'lock') locked = true;
    return original(target);
  });
  await expect(repository.moveDocument(file, path, removal, true)).rejects.toThrow();
  expect(test.entries.has(path + '/A.canvas')).toBe(false);
  if (change === 'confirmation') expect(test.app.vault.createFolder).not.toHaveBeenCalled();
});

it('totals 12000 sheets with at most twelve simultaneous reads and no sorted previews', async () => {
  const test = createHarness();
  const listing = vi.spyOn(test.repository, 'listSheets');
  for (let i = 0; i < 12000; i++) test.addNative(PROJECT_ROOT + '/Chapters/' + i + '.md', '正文 words.');
  test.addNative(PROJECT_ROOT + '/Extras/Trash/deleted.md', 'ignored');
  test.addSheet(PROJECT_ROOT + '/Chapters/reference.md', { kind: 'material', body: 'ignored' });
  let active = 0, peak = 0;
  test.app.vault.cachedRead.mockImplementation(async file => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return test.contents.get(file)!;
  });
  const stats = await test.repository.projectStatistics(PROJECT_ROOT, () => true);
  expect(stats).toMatchObject({count: 12000, words: 36000, paragraphs: 12000, sentences: 12000});
  expect(peak).toBeLessThanOrEqual(12);
  expect(test.app.vault.cachedRead).toHaveBeenCalledTimes(12001);
  expect(listing).not.toHaveBeenCalled();
}, 15000);

it.each(['cancel', 'lock', 'offline', 'moved'])('stops project statistics without returning partial numbers on %s', async event => {
  const test = createHarness();
  for (let i = 0; i < 40; i++) test.addSheet(PROJECT_ROOT + '/Chapters/' + i + '.md');
  let current = true, allowed = true;
  const repository = new WritingRepository(test.app as never, () => ({} as never), {
    openSheets: () => () => undefined, allowed: () => allowed,
  });
  test.app.vault.cachedRead.mockImplementationOnce(async file => {
    if (event === 'offline') throw new Error('offline');
    if (event === 'moved') file.path = 'Moved.md';
    if (event === 'cancel') current = false;
    if (event === 'lock') allowed = false;
    return 'Body';
  });
  const result = repository.projectStatistics(PROJECT_ROOT, () => current);
  if (event === 'cancel' || event === 'lock') await expect(result).resolves.toBeNull();
  else await expect(result).rejects.toThrow();
  expect(test.app.vault.cachedRead.mock.calls.length).toBeLessThanOrEqual(12);
});

it('uses unsaved text and kind together for project statistics without saving it', async () => {
  const test = createHarness();
  const draft = test.addSheet(PROJECT_ROOT + '/Chapters/A.md', { kind: 'material', body: 'Old' });
  const repository = new WritingRepository(test.app as never, () => ({} as never), {
    openSheets: () => file => file === draft ? serializeProperties({[PROP_KIND]: 'draft'}) + 'new text' : undefined,
    allowed: () => true,
  });
  expect(await repository.projectStatistics(PROJECT_ROOT, () => true)).toMatchObject({count: 1, words: 2});
  expect(test.app.vault.cachedRead).not.toHaveBeenCalled();
  expect(test.contents.get(draft)).toContain('Old');
});

it('does not trash a newer body arriving between the origin write and rename', async () => {
  const test = createHarness();
  const file = test.addSheet(PROJECT_ROOT + '/Chapters/A.md', {body: 'old'});
  const original = test.app.fileManager.processFrontMatter.getMockImplementation()!;
  test.app.fileManager.processFrontMatter.mockImplementationOnce(async (target, update) => {
    await original(target, update);
    test.contents.set(target, test.contents.get(target)!.replace(/old$/, 'new'));
    noteVaultChange(target);
  });
  await expect(test.repository.moveSheetToTrash(file, PROJECT_ROOT)).rejects.toThrow();
  expect(test.renamed).toEqual([]);
  expect(test.contents.get(file)).toMatch(/new$/);
});

it('blocks rewriting recovery metadata when an unsaved editor differs from the saved body', async () => {
  const test = createHarness();
  const file = test.addSheet(PROJECT_ROOT + '/Chapters/A.md', {body: 'saved'});
  const repository = new WritingRepository(test.app as never, () => ({rootFolder: 'Writing'} as never), {
    openSheets: () => () => 'unsaved', allowed: () => true,
  });
  await expect(repository.moveSheetToTrash(file, PROJECT_ROOT)).rejects.toThrow();
  expect(test.renamed).toEqual([]);
  expect(test.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
});

it('uses live Notes properties while the metadata cache still describes the previous revision', async () => {
  const t = createHarness();
  const notes = new NotesRepository(t.app as never, () => 'Notes', () => 'Writing');
  const file = t.addSheet('Notes/A.md', { kind: 'draft' });
  const live = serializeProperties({ [PROP_KIND]: 'material', [PROP_GOAL]: 500 }) + '新正文';
  expect(await notes.getNote(file, live)).toMatchObject({ kind: 'material', goalWords: 500 });
  expect(await notes.getNote(file)).toMatchObject({ kind: 'draft', goalWords: 0 });
});

it.each([1552, 9301, 41467])('preserves bodies and identities across random operations, seed %i', async seed => {
  const next = (n: number) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) * n);
  const t = createHarness();
  const root = PROJECT_ROOT;
  const groups = [root+'/Chapters', (await t.repository.createGroup(root,root,'草稿')).path];
  const files = Array.from({length: 8}, (_,i) => {
    const body = '第一段\n保留附件 ![[pic.png]]\n末行'+i;
    const id = 'original'+i;
    const file = t.addSheet(groups[i%2]+'/A'+Math.floor(i/2)+'.md', {body,id});
    return { file, body, id, group: file.parent!.path, trashed: false };
  });
  for (let step=0; step<300; step++) {
    const entry = files[next(files.length)]!;
    const {file, group, body} = entry;
    const target = groups.find(g=>g!==group)!;
    const op = next(4);
    if (entry.trashed) {
      await t.repository.restoreSheetFromTrash(file, root);
      entry.trashed = false;
    } else if (op===0) {
      await t.repository.moveSheetToTrash(file, root);
      entry.trashed = true;
    } else if (op===1 && files.length<28) {
      const copy = await t.repository.duplicateSheetToGroup(file, root, target);
      files.push({ file: copy, body, group: target, trashed: false, id: t.properties.get(copy)![PROP_ID] as string });
    } else if (op===2) {
      await t.app.fileManager.renameFile(file,group+'/稿'+step+'.md');
    } else {
      await t.repository.moveSheetToGroup(file, root, target);
      entry.group = target;
    }
    const ids = new Set<string>();
    for (const item of files) {
      const f = item.file;
      const id = t.properties.get(f)?.[PROP_ID];
      if (!id || id !== item.id || ids.has(id) || t.entries.get(f.path)!==f ||
        f.parent?.path !== (item.trashed ? root+'/Extras/Trash' : item.group) ||
        t.contents.get(f)?.replace(/^---\n[\s\S]*?\n---\n/, '') !== item.body) {
        throw new Error('Broken invariant after step '+step+' for '+f.path);
      }
      ids.add(id);
    }
  }
  expect(t.deleted).toEqual([]);
});

describe('native files use path moves without sheet metadata', () => {
  it.each(['canvas','base'])('keeps %s bytes and both same-name files through a trash round trip', async ext => {
    const t = createHarness();
    const group = PROJECT_ROOT + '/Drafts';
    const trash = PROJECT_ROOT + '/Extras/Trash';
    const file = t.addNative(group + '/Map.' + ext, 'original');
    const other = t.addNative(trash + '/Map.' + ext, 'unrelated');
    await t.repository.moveDocument(file, trash);
    expect(file.path).toBe(trash + '/Map 2.' + ext);
    await t.repository.moveDocument(file, group);
    expect(file.path).toBe(group + '/Map 2.' + ext);
    expect(t.contents.get(file)).toBe('original');
    expect(t.contents.get(other)).toBe('unrelated');
    expect(t.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
  });

  it('rejects cross-project moves and archived operations', async () => {
    const t = createHarness();
    const archived = 'Writing/Archive/Old';
    const file = t.addNative(PROJECT_ROOT + '/Drafts/Map.canvas');
    const old = t.addNative(archived + '/Extras/Trash/Map.base');
    await expect(t.repository.moveDocument(file, archived)).rejects.toThrow();
    await expect(t.repository.moveDocument(old, archived)).rejects.toThrow();
    await expect(t.repository.removeFromProjectTrash(old, archived)).rejects.toThrow();
    await expect(t.repository.emptyProjectTrash(archived)).rejects.toThrow();
    expect(t.renamed).toEqual([]);
    expect(t.deleted).toEqual([]);
  });

  it.each(['bases','canvas'])('stops permanent deletion if another %s view owns the file', async type => {
    const t = createHarness();
    const file = t.addNative(PROJECT_ROOT + '/Extras/Trash/Map.' + (type === 'bases' ? 'base' : type));
    const plan = new RemovalPlan([file]);
    await plan.checkEditors(t.app as never);
    Object.assign(t.app, { workspace: { getLeavesOfType: (name: string) => name === type ? [{view:{file}}] : [] } });
    expect(() => plan.checkBeforeDelete(t.app as never,file)).toThrow();
    await expect(t.repository.removeFromProjectTrash(file, PROJECT_ROOT)).rejects.toThrow();
    expect(t.deleted).toEqual([]);
  });
});

it('restores a pre-migration trash item to the matching project group after the root move', async () => {
  const t = createHarness();
  const root = 'Ulixes/Projects/Book';
  const repo = new WritingRepository(t.app as never, () => ({ rootFolder: 'Ulixes/Projects', migratedLibraryAt: 123 } as never));
  t.addFile(root+'/_project.md', { [PROP_TYPE]: WRITER_TYPE_PROJECT }, '');
  t.addSheet(root+'/Scenes/B.md');
  const file = t.addSheet(root+'/Extras/Trash/A.md', { extra: { [TRASH_ORIGIN]: 'Ulysses/Projects/Book/Scenes' } });
  await repo.restoreSheetFromTrash(file, root);
  expect(file.path).toBe(root+'/Scenes/A.md');
});

it('counts hidden attachments, subfolders and native documents in both languages', () => {
  const t = createHarness();
  const root = PROJECT_ROOT + '/Extras/Trash';
  t.addSheet(root + '/Draft.md');
  t.addNative(root + '/Group/Scene.canvas','{}');
  t.addNative(root + '/Group/Picture.png','image');
  t.addNative(root + '/Group/Paper.pdf','pdf');
  const plan = new RemovalPlan((t.entries.get(root) as TFolder).children);
  expect(plan.summary(zh => zh)).toContain('2 份文档 · 2 个附件或其他文件 · 1 个子文件夹');
  expect(plan.summary((_, en) => en)).toContain('2 documents · 2 attachments or other files · 1 subfolder');
});

it.each(['reject','no-op'])('stops on host trash %s without a permanent fallback', async mode => {
  const t = createHarness();
  const a = t.addSheet(PROJECT_ROOT + '/Extras/Trash/A.md');
  const b = t.addSheet(PROJECT_ROOT + '/Extras/Trash/B.md');
  t.trashFile.mockImplementation(async () => { if (mode === 'reject') throw Error('Unavailable'); });
  await expect(t.repository.emptyProjectTrash(PROJECT_ROOT)).rejects.toThrow(/Unavailable|删除已停止/);
  expect(t.trashFile).toHaveBeenCalledTimes(1);
  await expect(t.repository.removeFromProjectTrash(a, PROJECT_ROOT)).rejects.toThrow();
  expect(t.entries.get(a.path)).toBe(a);
  expect(t.entries.get(b.path)).toBe(b);
  expect(t.app.vault.delete).not.toHaveBeenCalled();
});

it.each(['ready','timeout','concurrent'])('guards newly created sheets before host trash (%s)',async mode=>{
  vi.useFakeTimers();
  vi.stubGlobal('window',{setTimeout,clearTimeout});
  try {
    const t=createHarness();
    const file=t.addSheet(PROJECT_ROOT+'/Extras/Trash/new.md');
    let notify!:(file:TFile)=>void;
    const offref=vi.fn();
    Object.assign(t.app.metadataCache,{getFileCache:()=>null,offref,
      on:(_:string,fn:typeof notify)=>{ notify=fn; return 'ref'; }});
    const removing=t.repository.removeFromProjectTrash(file,PROJECT_ROOT);
    expect(t.trashFile).not.toHaveBeenCalled();
    if(mode==='concurrent') noteVaultChange(file);
    if(mode==='timeout') vi.advanceTimersByTime(2600);
    else notify(file);
    if(mode==='ready') await expect(removing).resolves.toBeUndefined();
    else await expect(removing).rejects.toThrow();
    expect(t.trashFile).toHaveBeenCalledTimes(mode==='ready'?1:0);
    expect(t.app.vault.delete).not.toHaveBeenCalled();
    expect(offref).toHaveBeenCalledExactlyOnceWith('ref');
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it.each(['base','canvas'])('blocks a replacement if the old %s tab still owns its path',async ext=>{
  const t=createHarness();
  const file=t.addNative(PROJECT_ROOT+'/Extras/Trash/file.'+ext);
  const stale=new TFile(file.path);
  Object.assign(t.app,{workspace:{getLeavesOfType:(type:string)=>type===(ext==='base'?'bases':'canvas')?[{view:{file:stale}}]:[]}});
  await expect(t.repository.removeFromProjectTrash(file,PROJECT_ROOT)).rejects.toThrow();
  expect(t.trashFile).not.toHaveBeenCalled();
});

describe('Open project sheets and delayed editor reloads', () => {
  it.each(['reload', 'typing', 'same-size sync', 'another dirty view', 'stat change', 'replaced'])(
    'accepts only a verified marker echo for %s', mode => {
      const t = createHarness();
      const file = t.addSheet(PROJECT_ROOT + '/Drafts/Readback.md');
      const written = '---\nwriter-trash-origin: Drafts\n---\nBody';
      const view = (text: string) => ({ view: Object.assign(Object.create(MarkdownView.prototype),
        { file, getViewData: () => text }) });
      const leaves = [view(written.replace(/\n/g, '\r\n'))];
      Object.assign(t.app, {workspace: { getLeavesOfType: () => leaves }});
      const plan = new RemovalPlan([file]);
      plan.afterMetadataWrite(t.app, file);
      plan.confirmMarkerReadback(t.app, file, written);
      if (mode === 'another dirty view') leaves.push(view(written + '!'));
      if (mode === 'stat change') file.stat.mtime++;
      if (mode === 'replaced') t.entries.set(file.path, new TFile(file.path));
      if (mode === 'same-size sync' || mode === 'typing') noteVaultChange(file);
      noteVaultChange(file, true);
      const check = () => plan.check(t.app, file);
      if (mode === 'reload') {
        expect(check).not.toThrow();
        leaves.push(view(written + ' other'));
        expect(check).toThrow();
      } else expect(check).toThrow();
    },
  );

  it('refuses writes in archived Markdown projects including a stale prompt', async () => {
    const t = createHarness();
    const root = 'Writing/Archive/Old';
    const draft = t.addSheet(root + '/Drafts/A.md');
    await expect(t.repository.updateSheet(draft, {kind:'material'})).rejects.toThrow('只读');
    await expect(t.repository.updateProjectGoal(draft, 3000)).rejects.toThrow('只读');
    await expect(t.repository.createGroup(root, root, 'New')).rejects.toThrow('只读');
    await expect(t.repository.moveGroupToTrash(root + '/Drafts',root)).rejects.toThrow('只读');
    await expect(t.repository.moveSheetToTrash(draft,root)).rejects.toThrow('只读');
    await expect(t.repository.restoreSheetFromTrash(draft,root)).rejects.toThrow('只读');
    await expect(t.repository.duplicateSheetToGroup(draft,root,root)).rejects.toThrow();
    expect(t.app.fileManager.processFrontMatter).not.toHaveBeenCalled();
    expect(t.renamed).toEqual([]);
    expect(t.deleted).toEqual([]);
  });
});

it('rejects hidden project group names before moving the folder or its sheets', async () => {
  const test = createHarness();
  const group = PROJECT_ROOT + '/Chapters';
  const sheet = test.addSheet(group + '/Opening.md');
  for (const name of ['_assets', '_exports', '_Migration']) {
    await expect(test.repository.createGroup(PROJECT_ROOT, PROJECT_ROOT, name)).rejects.toThrow('Reserved Ulixes');
    await expect(test.repository.renameGroup(PROJECT_ROOT, group, name)).rejects.toThrow('Reserved Ulixes');
    expect(sheet.path).toBe(group + '/Opening.md');
    expect(test.entries.get(sheet.path)).toBe(sheet);
  }
});
