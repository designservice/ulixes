import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import { NotesRepository } from '../src/notes/notes-repository';

function attach(parent: TFolder, child: TFile | TFolder): void {
  child.parent = parent;
  parent.children.push(child);
}

describe('native Ulixes Notes repository', () => {
  it('keeps nested Notes groups while excluding Ulixes internal folders', async () => {
    const root = new TFolder('Notes');
    const inbox = new TFolder('Notes/Inbox');
    const personal = new TFolder('Notes/Personal');
    const archive = new TFolder('Notes/Personal/Archive');
    const assets = new TFolder('Notes/_assets');
    attach(root, inbox);
    attach(root, personal);
    attach(personal, archive);
    attach(root, assets);
    const files = new Map([root, inbox, personal, archive, assets].map((file) => [file.path, file]));
    const repository = new NotesRepository({
      vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
    } as never, () => 'Notes');

    await expect(repository.listGroups()).resolves.toMatchObject([
      { path: 'Notes', depth: 0 },
      { path: 'Notes/Inbox', depth: 1 },
      { path: 'Notes/Personal', depth: 1 },
      { path: 'Notes/Personal/Archive', depth: 2 },
    ]);
  });

  it('lists ordinary Markdown without requiring Project metadata', async () => {
    const root = new TFolder('Notes');
    const inbox = new TFolder('Notes/Inbox');
    const note = new TFile('Notes/Inbox/Opening.md');
    note.stat.mtime = 100;
    attach(root, inbox);
    attach(inbox, note);
    const files = new Map([root, inbox, note].map((file) => [file.path, file]));
    const repository = new NotesRepository({
      vault: {
        getAbstractFileByPath: (path: string) => files.get(path) ?? null,
        cachedRead: async () => 'Opening night\n\nA quiet first line.\nSecond line.',
      },
      metadataCache: { getFileCache: () => ({ frontmatter: { sort_index: 1200 } }) },
    } as never, () => 'Notes');

    await expect(repository.listNotes('Notes', true)).resolves.toMatchObject([{
      title: 'Opening night',
      excerpt: 'A quiet first line.\nSecond line.',
      order: 1200,
      groupPath: 'Notes/Inbox',
    }]);
  });

  it('stores and clears a Notes writing goal without Project metadata', async () => {
    const note = new TFile('Notes/Inbox/Opening.md');
    const properties: Record<string, unknown> = {};
    const repository = new NotesRepository({
      vault: { getAbstractFileByPath: () => note, read: async () => '' },
      workspace: { getLeavesOfType: () => [] },
      metadataCache: { getFileCache: () => ({ frontmatter: properties }) },
      fileManager: {
        processFrontMatter: async (_file: TFile, change: (value: Record<string, unknown>) => void) => change(properties),
      },
    } as never, () => 'Notes');

    await repository.updateGoal(note, 1200);
    expect(properties['writer-goal-words']).toBe(1200);
    await repository.updateGoal(note, 0);
    expect(properties).not.toHaveProperty('writer-goal-words');

    await repository.updateSheet(note, { favorite: true, kind: 'material' });
    expect(properties['writer-favorite']).toBe(true);
    expect(properties['writer-kind']).toBe('material');
  });

  it('renames an ordinary Notes group but keeps the configured library root stable', async () => {
    const root = new TFolder('Ulysses/Notes');
    const group = new TFolder('Ulysses/Notes/Ideas');
    attach(root, group);
    const files = new Map([root, group].map((file) => [file.path, file]));
    const renameFile = vi.fn(async (folder: TFolder, destination: string) => {
      files.delete(folder.path);
      folder.path = destination;
      folder.name = destination.split('/').pop() ?? destination;
      files.set(destination, folder);
    });
    const repository = new NotesRepository({
      vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
      fileManager: { renameFile },
    } as never, () => 'Ulysses/Notes');

    await expect(repository.renameGroup(
      'Ulysses/Notes/Ideas',
      'Ulysses/Notes',
      'Inspiration',
    )).resolves.toMatchObject({ path: 'Ulysses/Notes/Inspiration' });
    expect(renameFile).toHaveBeenCalledWith(group, 'Ulysses/Notes/Inspiration');
    await expect(repository.renameGroup(
      'Ulysses/Notes',
      'Ulysses/Notes',
      'Notebook',
    )).rejects.toThrow('设置');
  });

  it('scopes Other Folders to the library and moves the whole tree without replacing an older copy', async () => {
    const ulysses = new TFolder('Ulysses');
    const root = new TFolder('Ulysses/Notes');
    const group = new TFolder('Ulysses/Ideas');
    const nested = new TFolder('Ulysses/Ideas/Fragments');
    const note = new TFile('Ulysses/Ideas/Fragments/Opening.md');
    const trash = new TFolder('Ulysses/Trash');
    attach(ulysses, root);
    attach(ulysses, group);
    for (const name of ['Projects','_assets','_migration','.private']) attach(ulysses,new TFolder('Ulysses/'+name));
    const old=new TFolder('Ulysses/Trash/Ideas');
    attach(trash,old);
    attach(group, nested);
    attach(nested, note);
    attach(ulysses, trash);
    const files = new Map([ulysses, root, group, nested, note, trash, old]
      .map((file) => [file.path, file]));
    const renameFile = vi.fn(async (folder: TFolder, destination: string) => {
      const oldPath = folder.path;
      const descendants = [...files.values()]
        .filter((entry) => entry.path === oldPath || entry.path.startsWith(`${oldPath}/`));
      for (const entry of descendants) files.delete(entry.path);
      for (const entry of descendants) {
        entry.path = `${destination}${entry.path.slice(oldPath.length)}`;
        entry.name = entry.path.split('/').pop() ?? entry.path;
        files.set(entry.path, entry);
      }
    });
    const repository = new NotesRepository({
      vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
      fileManager: { renameFile },
    } as never, () => 'Ulysses/Notes', () => 'Ulysses/Projects');

    expect(repository.listExternalRoots()).toEqual([group]);
    expect(repository.externalRootFor(note.path)).toBe(group);
    expect(repository.externalRootFor('Ideas/A.md')).toBeNull();
    await expect(repository.moveGroupToTrash(group.path, group.path))
      .resolves.toMatchObject({ path: 'Ulysses/Trash/Ideas 2' });
    expect(files.get('Ulysses/Trash/Ideas 2/Fragments/Opening.md')).toBe(note);
    expect(files.get(old.path)).toBe(old);
    expect(repository.listExternalRoots()).toEqual([]);
    await expect(repository.moveGroupToTrash(root.path, root.path)).rejects.toThrow('根目录');
  });

  it('moves an ordinary Notes group intact to the shared Ulixes Trash', async () => {
    const ulysses = new TFolder('Ulysses');
    const root = new TFolder('Ulysses/Notes');
    const group = new TFolder('Ulysses/Notes/Ideas');
    const nested = new TFolder('Ulysses/Notes/Ideas/Fragments');
    const note = new TFile('Ulysses/Notes/Ideas/Fragments/Opening.md');
    const trash = new TFolder('Ulysses/Trash');
    attach(ulysses, root);
    attach(root, group);
    attach(group, nested);
    attach(nested, note);
    attach(ulysses, trash);
    const files = new Map([ulysses, root, group, nested, note, trash]
      .map((file) => [file.path, file]));
    const renameFile = vi.fn(async (folder: TFolder, destination: string) => {
      const oldPath = folder.path;
      const descendants = [...files.values()]
        .filter((entry) => entry.path === oldPath || entry.path.startsWith(`${oldPath}/`));
      for (const entry of descendants) files.delete(entry.path);
      for (const entry of descendants) {
        entry.path = `${destination}${entry.path.slice(oldPath.length)}`;
        entry.name = entry.path.split('/').pop() ?? entry.path;
        files.set(entry.path, entry);
      }
    });
    const repository = new NotesRepository({
      vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
      fileManager: { renameFile },
    } as never, () => 'Ulysses/Notes', () => 'Ulysses/Projects');

    await expect(repository.moveGroupToTrash(group.path, root.path))
      .resolves.toMatchObject({ path: 'Ulysses/Trash/Ideas' });
    expect(files.has('Ulysses/Trash/Ideas/Fragments/Opening.md')).toBe(true);
    await expect(repository.moveGroupToTrash(root.path, root.path)).rejects.toThrow('根目录');
  });

  it('reuses unchanged note records during large library refreshes', async () => {
    const root = new TFolder('Notes');
    const note = new TFile('Notes/Opening.md');
    note.stat.mtime = 42;
    note.stat.size = 15;
    attach(root, note);
    const read = vi.fn(async () => 'Opening\n\nBody');
    const repository = new NotesRepository({
      vault: {
        getAbstractFileByPath: (path: string) => path === root.path ? root : null,
        cachedRead: read,
      },
      metadataCache: { getFileCache: () => null },
    } as never, () => 'Notes');

    await repository.listNotes('Notes', true);
    await repository.listNotes('Notes', true);
    expect(read).toHaveBeenCalledOnce();
  });

  it('lists Markdown, Canvas, and Base documents without treating native files as sheets', async () => {
    const root = new TFolder('Notes');
    const inbox = new TFolder('Notes/Inbox');
    const note = new TFile('Notes/Inbox/Opening.md');
    const canvas = new TFile('Notes/Inbox/Story map.canvas');
    const base = new TFile('Notes/Inbox/Characters.base');
    const pdf = new TFile('Notes/Inbox/Reference.pdf');
    note.stat.mtime = 40;
    canvas.stat.mtime = 30;
    base.stat.mtime = 20;
    attach(root, inbox);
    attach(inbox, note);
    attach(inbox, canvas);
    attach(inbox, base);
    attach(inbox, pdf);
    const files = new Map([root, inbox, note, canvas, base, pdf].map((file) => [file.path, file]));
    const repository = new NotesRepository({
      vault: {
        getAbstractFileByPath: (path: string) => files.get(path) ?? null,
        cachedRead: async () => 'Opening\n\nA first scene.',
      },
      metadataCache: { getFileCache: () => null },
    } as never, () => 'Notes');

    const documents = await repository.listDocuments('Notes', true);

    expect(documents.map((document) => document.documentType)).toEqual(['markdown', 'canvas', 'base']);
    expect(documents[0]).toMatchObject({ title: 'Opening', words: 4 });
    expect(documents[0]?.sheet?.file).toBe(note);
    expect(documents[1]).toMatchObject({ title: 'Story map', sheet: null, words: 0 });
    expect(documents.some((document) => document.file === pdf)).toBe(false);
  });

  it('discovers trusted top-level external roots and permits document creation inside them', async () => {
    const vaultRoot = new TFolder('');
    const notes = new TFolder('Notes');
    const projects = new TFolder('Projects');
    const harbourNotes = new TFolder('Harbour Notes');
    const muse = new TFolder('外部素材库');
    const hidden = new TFolder('.obsidian');
    const internal = new TFolder('_assets');
    for (const folder of [notes, projects, harbourNotes, muse, hidden, internal]) attach(vaultRoot, folder);
    const files = new Map([vaultRoot, notes, projects, harbourNotes, muse, hidden, internal]
      .map((file) => [file.path, file]));
    const created = new Map<string, string>();
    const repository = new NotesRepository({
      vault: {
        getRoot: () => vaultRoot,
        getAbstractFileByPath: (path: string) => files.get(path) ?? null,
        create: async (path: string, content: string) => {
          const file = new TFile(path);
          const parent = files.get(path.slice(0, path.lastIndexOf('/')));
          if (!(parent instanceof TFolder)) throw new Error('missing parent');
          attach(parent, file);
          files.set(path, file);
          created.set(path, content);
          return file;
        },
      },
      metadataCache: { getFileCache: () => null },
    } as never, () => 'Notes', () => 'Projects');

    expect(repository.listExternalRoots().map((folder) => folder.path)).toEqual(expect.arrayContaining([
      'Harbour Notes',
      '外部素材库',
    ]));
    expect(repository.listExternalRoots()).toHaveLength(2);
    await expect(repository.listGroups('Harbour Notes')).resolves.toMatchObject([
      { name: 'Harbour Notes', path: 'Harbour Notes', depth: 0 },
    ]);
    await expect(repository.createDocument('Harbour Notes', 'Beat board', 'canvas'))
      .resolves.toMatchObject({ path: 'Harbour Notes/Beat board.canvas' });
    await expect(repository.createDocument('外部素材库', '收藏夹', 'base'))
      .resolves.toMatchObject({ path: '外部素材库/收藏夹.base' });
    expect(created.get('Harbour Notes/Beat board.canvas')).toContain('"nodes"');
    const baseContent = created.get('外部素材库/收藏夹.base');
    expect(baseContent).toContain('file.inFolder(this.file.folder)');
    expect(baseContent).toContain('file.path != this.file.path');
    expect(baseContent).not.toContain('外部素材库');
    await expect(repository.createDocument('Projects', 'Not allowed', 'canvas'))
      .rejects.toThrow('trusted external');
  });
});

it('invalidates equal-size edits and ignores late reads from before invalidation', async () => {
  const note = new TFile('Notes/Opening.md');
  let release!: (value: string) => void;
  const old = new Promise<string>(resolve => { release = resolve; });
  const read = vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce('Blue').mockResolvedValueOnce('Gold');
  const repository = new NotesRepository({
    vault: { cachedRead: read }, metadataCache: { getFileCache: () => null },
  } as never, () => 'Notes');
  const pending = repository.getNote(note);
  repository.invalidateNote(note.path);
  expect((await repository.getNote(note)).title).toBe('Blue');
  release('Pink');
  await pending;
  expect((await repository.getNote(note)).title).toBe('Blue');
  repository.invalidateNote(note.path);
  expect((await repository.getNote(note)).title).toBe('Gold');
  expect(read).toHaveBeenCalledTimes(3);
});

it('counts only Inbox documents without reading manuscript bodies', () => {
  const inbox = new TFolder('Notes/Inbox');
  for (const name of ['a.md', 'b.canvas', 'c.base', 'd.png']) attach(inbox, new TFile(inbox.path + '/' + name));
  const child = new TFolder(inbox.path + '/Group');
  attach(inbox, child);
  attach(child, new TFile(child.path + '/nested.md'));
  const repository = new NotesRepository({
    vault: { getAbstractFileByPath: () => inbox },
  } as never, () => 'Notes');
  expect(repository.countDirectDocuments(inbox.path)).toBe(3);
});

it('uses the latest default word goal for new Notes sheets only', async()=>{
  const notes=new TFolder('Notes');
  const external=new TFolder('Other');
  const create=vi.fn(async(path:string,_text:string)=>new TFile(path));
  const root = new TFolder('');
  attach(root, notes);
  attach(root, external);
  const vault={create,getRoot:()=>root,getAbstractFileByPath:(path:string)=>path==='Notes'?notes:path==='Other'?external:null};
  let goal=1234;
  const repo=new NotesRepository({vault} as never,()=> 'Notes',()=> 'Projects',()=>goal);
  await repo.createDocument('Notes','One','markdown');
  expect(create.mock.calls[0]![1]).toMatch(/writer-goal-words.*1234/);
  await repo.createDocument('Other','Two','markdown');
  expect(create.mock.calls[1]![1]).not.toContain('writer-goal-words');
  goal=0;
  await repo.createDocument('Notes','Three','markdown');
  expect(create.mock.calls[2]![1]).not.toContain('writer-goal-words');
});

it.each(['Ulixes','Library/Writer'])('browses vault and %s siblings without importing or merging same-name folders',async base=>{
  const root=new TFolder('/');
  const files=new Map<string,TFolder>();
  function add(path:string,parent=root) {
    const child=new TFolder(path);
    attach(parent,child); files.set(path,child); return child;
  }
  const container=base.split('/').reduce((parent,name)=>add(parent===root?name:parent.path+'/'+name,parent),root);
  const notes=add(base+'/Notes',container), projects=add(base+'/Projects',container);
  add(base+'/Trash',container);add(base+'/Imports',container);add('Imports');
  const study=add('Study');add('Study/Lessons',study);
  for (const n of ['_Ulixes History','_Ulixes Filters','_Odyssey Filters','.obsidian','_backups']) add(n);
  const repo=new NotesRepository({vault:{getRoot:()=>root,getAbstractFileByPath:(p:string)=>files.get(p)}} as never,()=>notes.path,()=>projects.path);
  const paths=()=>repo.listExternalRoots().map(f=>f.path).sort();
  expect(paths()).toEqual(['Imports','Study',base+'/Imports'].sort());
  expect(repo.otherFolderContainer()).toBe(container);
  expect((await repo.listGroups('Study')).map(g=>g.path)).toEqual(['Study','Study/Lessons']);
  for (const p of paths()) expect(repo.externalRootFor(p+'/Sub/a.md')).toBe(files.get(p));
  for (const p of [notes.path,projects.path,base+'/Trash','.obsidian','_Ulixes History',base]) expect(repo.externalRootFor(p+'/a.md')).toBeNull();
  const extra=add('Idea collection');
  expect(paths()).toContain(extra.path);
  root.children=root.children.filter(f=>f!==extra);files.delete(extra.path);
  expect(paths()).not.toContain(extra.path);
  expect(repo.externalRootFor(extra.path+'/a.md')).toBeNull();
});
