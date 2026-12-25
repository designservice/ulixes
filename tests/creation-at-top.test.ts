import { describe, expect, it } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import { NotesRepository } from '../src/notes/notes-repository';

/**
 * Creation-at-top has regressed several times, always the same way: the order
 * key steps BELOW the current minimum, so the fourth new document holds 0 and
 * the fifth -1000 — and every sorter that read `order > 0 ? order : LAST`
 * mistook those legitimate keys for "no order" and sank them to the bottom.
 *
 * These tests pin the contract at the boundary rather than at the happy path:
 * a document whose key is zero or negative is FIRST, and only a document with
 * no key at all is last.
 */

function attach(parent: TFolder, child: TFile | TFolder): void {
  child.parent = parent;
  parent.children.push(child);
}

function repositoryFor(
  files: Map<string, TFile | TFolder>,
  orders: Map<string, number | undefined>,
): NotesRepository {
  return new NotesRepository({
    vault: {
      getAbstractFileByPath: (path: string) => files.get(path) ?? null,
      cachedRead: async (file: TFile) => `${file.basename}\n\nBody.`,
    },
    metadataCache: {
      getFileCache: (file: TFile) => {
        const order = orders.get(file.path);
        return order === undefined ? null : { frontmatter: { sort_index: order } };
      },
    },
  } as never, () => 'Notes');
}

describe('creation-at-top survives the order key crossing zero', () => {
  const build = (entries: Array<[string, number | undefined, number]>) => {
    const root = new TFolder('Notes');
    const files = new Map<string, TFile | TFolder>([[root.path, root]]);
    const orders = new Map<string, number | undefined>();
    for (const [name, order, mtime] of entries) {
      const file = new TFile(`Notes/${name}`);
      file.stat.mtime = mtime;
      attach(root, file);
      files.set(file.path, file);
      orders.set(file.path, order);
    }
    return repositoryFor(files, orders);
  };

  it('puts a zero order key first, not last', async () => {
    const repository = build([
      ['Older.md', 1000, 10],
      ['Newest.md', 0, 20],
    ]);

    const documents = await repository.listDocuments('Notes', true);

    expect(documents.map((document) => document.file.basename)).toEqual(['Newest', 'Older']);
  });

  it('keeps a run of new documents in creation order as the keys go negative', async () => {
    const repository = build([
      ['First.md', 1000, 10],
      ['Second.md', 0, 20],
      ['Third.md', -1000, 30],
      ['Fourth.md', -2000, 40],
    ]);

    const documents = await repository.listDocuments('Notes', true);

    expect(documents.map((document) => document.file.basename))
      .toEqual(['Fourth', 'Third', 'Second', 'First']);
  });

  it('still sorts a document with no order key at all last', async () => {
    const repository = build([
      ['Keyed.md', -3000, 10],
      ['Unkeyed.md', undefined, 99],
    ]);

    const documents = await repository.listDocuments('Notes', true);

    expect(documents.map((document) => document.file.basename)).toEqual(['Keyed', 'Unkeyed']);
  });

  it('sorts a Canvas with no remembered key last, behind keyed Markdown', async () => {
    const root = new TFolder('Notes');
    const note = new TFile('Notes/Sheet.md');
    const canvas = new TFile('Notes/Map.canvas');
    note.stat.mtime = 10;
    canvas.stat.mtime = 99;
    attach(root, note);
    attach(root, canvas);
    const files = new Map<string, TFile | TFolder>(
      [root, note, canvas].map((file) => [file.path, file]),
    );
    const repository = repositoryFor(files, new Map([[note.path, -5000]]));

    const documents = await repository.listDocuments('Notes', true);

    expect(documents.map((document) => document.file.basename)).toEqual(['Sheet', 'Map']);
  });
});
