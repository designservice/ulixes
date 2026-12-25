import { afterEach, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import { NotesRepository } from '../src/notes/notes-repository';
import { WritingRepository } from '../src/repository';

afterEach(() => vi.unstubAllGlobals());

function library(root: string, size: number, cold = 0) {
  vi.stubGlobal('window', { setTimeout });
  const folder = new TFolder(root);
  const files = new Map<string, TFolder | TFile>([[root, folder]]);
  const body = '# Test\n\n' + '正文 123 abc '.repeat(30);
  let reads = 0, parallel = 0, peak = 0, output = '';
  for (let i = 0; i < size; i++) {
    const file = new TFile(root + '/' + i + '.md');
    file.parent = folder;
    files.set(file.path, file);
    folder.children.push(file);
  }
  const internal = new TFolder(root + '/_assets');
  internal.children.push(new TFile(internal.path + '/-1.md'));
  folder.children.push(internal);
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => files.get(path),
      cachedRead: async () => {
        reads++;
        peak = Math.max(peak, ++parallel);
        await Promise.resolve();
        parallel--;
        return body;
      },
      create: async (path: string, content: string) => {
        output = content;
        return new TFile(path);
      },
    },
    metadataCache: {
      getFileCache: (file: TFile) => {
        const index = Number(file.basename);
        if (index < 0) throw Error('Internal folder scanned');
        if (index < cold) return null;
        return {frontmatter:{sort_index: index === size-1 ? -4000 : index, 'writer-order': 42}};
      },
    },
  };
  const create = () => root === 'Notes'
    ? new NotesRepository(app as never, () => root).createNote(root, 'Fresh')
    : new WritingRepository(app as never, () => ({rootFolder:'Projects'} as never)).createSheet(root, root, 'Fresh');
  return {create, counters: () => ({reads, peak, output}), app, files};
}

it.each(['Notes','Projects/Book'])('creates at the top in a 12,000-sheet %s library without opening indexed bodies', async root => {
  const {create, counters} = library(root, 12000);
  const before = performance.now();
  await create();
  const {reads, output} = counters();
  console.log(root, '12k sheets, new sheet', Math.round(performance.now()-before), 'ms, reads', reads);
  expect(output).toContain('sort_index: -5000');
  expect(reads).toBe(0);
}, 15000);

it('bounds cold reads and keeps unknown order separate from zero', async () => {
  const {create,counters} = library('Notes', 1000, 57);
  await create();
  expect(counters().reads).toBe(57);
  expect(counters().peak).toBeLessThanOrEqual(12);
  expect(counters().output).toContain('writer-order: -5000');
});

it('does not recreate a missing destination after a sync while scanning', async () => {
  const {app,files,create,counters} = library('Notes', 2, 1);
  app.vault.cachedRead = async () => {files.delete('Notes');return '';};
  await expect(create()).rejects.toThrow();
  expect(counters().output).toBe('');
});

it('does not read or rewrite 12,000 project bodies during a healthy Navigator startup with zero and negative ranks', async () => {
  const {app, counters} = library('Projects/Book', 12000);
  const repo = new WritingRepository(app as never, () => ({rootFolder:'Projects'} as never));
  expect(await repo.ensurePortableProjectOrders('Projects/Book')).toBe(0);
  expect(counters().reads).toBe(0);
});
