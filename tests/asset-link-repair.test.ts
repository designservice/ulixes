import { MarkdownView, TFile, TFolder } from 'obsidian';
import { describe, expect, it } from 'vitest';
import { hasUnresolvedAssetReference, repairImportedAssetLinks } from '../src/importer/asset-link-repair';

/**
 * Notes imported before the angle-bracket fix kept a textbundle-relative
 * "assets/…" path. The asset itself was copied into `_assets/<writer-id>/`
 * correctly, so the repair only rewrites the note text — it never moves,
 * re-copies or re-imports anything.
 */

function harness(markdown: string, options: { writerId?: string; assets?: string[] } = {}) {
  const notePath = 'Notes/EXHIBIT/Batch-001/Imported Entries.md';
  const entries = new Map<string, TFile | TFolder>();
  for (const path of [notePath, ...(options.assets ?? [])]) {
    let parent: TFolder | null = null;
    let key = '';
    for (const name of path.split('/')) {
      key = key ? key + '/' + name : name;
      if (!entries.has(key)) {
        const item = key === path ? new TFile(key) : new TFolder(key);
        entries.set(key, item);
        if (parent) {
          item.parent = parent;
          parent.children.push(item);
        }
      }
      parent = entries.get(key) as TFolder;
    }
  }
  const note = entries.get(notePath) as TFile;
  const written = new Map<string, string>();
  const app = {
    workspace: { getLeavesOfType: () => [] as {view:MarkdownView}[] },
    vault: {
      getMarkdownFiles: () => { throw Error('unexpected global Markdown scan'); },
      getFiles: () => { throw Error('full scan'); },
      getAbstractFileByPath: (path:string) => entries.get(path) ?? null,
      read: async () => markdown,
      process: async (target: TFile, transform: (text: string) => string) => {
        written.set(target.path, transform(markdown));
      },
    },
    metadataCache: {
      getFileCache: () => ({
        frontmatter: options.writerId === undefined
          ? { 'writer-id': '1a2b3c4d' }
          : { 'writer-id': options.writerId },
      }),
    },
  };
  return { app, written, notePath, note, entries };
}

const NAME = 'Sample Report (2000-01-01).58d0.pdf';

describe('repairing imported asset links', () => {
  it('points a parenthesised embed at the asset that was actually copied', async () => {
    const { app, written, notePath } = harness(`Pdf file:\n![](<assets/${NAME}>)\n`, {
      assets: [`Notes/_assets/1a2b3c4d/${NAME}`],
    });

    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result).toEqual({ repaired: 1, unchanged: 0, failed: 0 });
    expect(written.get(notePath)).toBe(`Pdf file:\n![](<Notes/_assets/1a2b3c4d/${NAME}>)\n`);
  });

  it('leaves a note whose links already resolve untouched', async () => {
    const { app, written } = harness(`![](<Notes/_assets/1a2b3c4d/${NAME}>)`, {
      assets: [`Notes/_assets/1a2b3c4d/${NAME}`],
    });

    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result.repaired).toBe(0);
    expect(written.size).toBe(0);
  });

  it('does nothing when the note carries no writer id to locate its assets', async () => {
    const { app, written } = harness(`![](<assets/${NAME}>)`, {
      writerId: '',
      assets: [`Notes/_assets/1a2b3c4d/${NAME}`],
    });

    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result.repaired).toBe(0);
    expect(written.size).toBe(0);
  });

  it('does nothing when the asset is genuinely absent', async () => {
    const { app, written } = harness(`![](<assets/${NAME}>)`, { assets: [] });

    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result.repaired).toBe(0);
    expect(written.size).toBe(0);
  });
});

describe('which notes the repair recognises', () => {
  it('recognises every destination form the rewriter handles', () => {
    for (const markdown of [
      '![](assets/a.png)',
      '![](<assets/a (1).png>)',
      '![[assets/a.png]]',
      '<img src="assets/a.png">',
      '[ref]: assets/a.png',
    ]) {
      expect(hasUnresolvedAssetReference(markdown), markdown).toBe(true);
    }
  });

  it('does not claim a note whose links already resolve', () => {
    expect(hasUnresolvedAssetReference('![](Notes/_assets/x/a.png)')).toBe(false);
    expect(hasUnresolvedAssetReference('See the assets/ folder in prose.')).toBe(false);
  });

  it('maps an asset kept in its own sub-folder', async () => {
    const { app, written, notePath } = harness('![](<assets/sub/a (1).png>)', {
      assets: ['Notes/_assets/1a2b3c4d/sub/a (1).png'],
    });

    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result.repaired).toBe(1);
    expect(written.get(notePath)).toBe('![](<Notes/_assets/1a2b3c4d/sub/a (1).png>)');
  });
});

describe('percent-encoded destinations written by earlier importer versions', () => {
  const ENCODED = 'Image%203-4-21%2C%2012-57%20AM.0123456789abcdef0123456789abcdef.jpeg';
  const LITERAL = 'Image 3-4-21, 12-57 AM.0123456789abcdef0123456789abcdef.jpeg';

  it('decodes an angle-bracketed embed whose decoded file exists', async () => {
    const { app, written, notePath } = harness(`![](<Notes/_assets/1a2b3c4d/${ENCODED}>)`, {
      assets: [`Notes/_assets/1a2b3c4d/${LITERAL}`],
    });
    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result.repaired).toBe(1);
    expect(written.get(notePath)).toBe(`![](<Notes/_assets/1a2b3c4d/${LITERAL}>)`);
  });

  it('decodes a relative angle destination even without a resolver', async () => {
    const { app, written, notePath } = harness(`![](<../../_assets/5e6f7a8b/${ENCODED}>)`, {});

    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result.repaired).toBe(1);
    expect(written.get(notePath)).toBe(`![](<../../_assets/5e6f7a8b/${LITERAL}>)`);
  });

  it('decodes a percent-encoded wikilink embed and keeps its subpath', async () => {
    const { app, written, notePath } = harness('![[../_assets/id/Reference%20Copy.pdf#page=3]]', {});

    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result.repaired).toBe(1);
    expect(written.get(notePath)).toBe('![[../_assets/id/Reference Copy.pdf#page=3]]');
  });

  it('leaves an external URL with encoding untouched', async () => {
    const markdown = '[a](<https://example.com/a%20b>)';
    const { app, written } = harness(markdown, {});

    const result = await repairImportedAssetLinks(app as never, ['Notes']);

    expect(result.repaired).toBe(0);
    expect(written.size).toBe(0);
  });
});

it.each(['unsaved editor','replaced note','moved attachment','new body','lock'])('skips link repair during %s', async reason => {
  const path = 'Notes/_assets/1a2b3c4d/photo.png';
  const markdown = '![](<assets/photo.png>)';
  const { app, note, entries, written } = harness(markdown, {assets:[path]});
  let allowed = true, attempted = false;
  app.vault.process = async (target, update) => {
    attempted = true;
    if (reason === 'unsaved editor') app.workspace.getLeavesOfType = () => [{
      view: Object.assign(Object.create(MarkdownView.prototype), { file: note, getViewData: () => 'unsaved' }),
    }];
    if (reason === 'replaced note') entries.set(note.path, new TFile(note.path));
    if (reason === 'moved attachment') entries.delete(path);
    if (reason === 'lock') allowed = false;
    written.set(target.path, update(reason === 'new body' ? 'new' : markdown));
  };
  expect(await repairImportedAssetLinks(app as never, ['Notes'], () => allowed)).toMatchObject({failed:1, repaired:0});
  expect(attempted).toBe(true);
  expect(written.size).toBe(0);
});
