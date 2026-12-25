import * as obsidian from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import {
  importCandidatesToNotes,
  importCandidatesToProject,
  planDestinationGroups,
  planNotesDestinationGroups,
  restoreImportedFileDates,
} from '../src/importer/vault-importer';
import { summarizeCandidateSelection, type ImportCandidate } from '../src/importer/textbundle';

function candidate(overrides: Partial<ImportCandidate> = {}): ImportCandidate {
  return {
    title: 'Opening',
    sourcePath: 'Novel.zip!/Opening.textbundle',
    groupPath: 'Part One',
    markdown: '# Opening\n\n![](./assets/rain%20night.png)',
    assets: [{
      name: 'rain night.png',
      originalPath: 'assets/rain night.png',
      data: new Uint8Array([1, 2, 3]).buffer,
    }],
    kind: 'draft',
    order: 0,
    hash: 'a'.repeat(64),
    warnings: [],
    ...overrides,
  };
}

function harness(failAssets = false) {
  const created: Array<{
    path: string;
    content?: string;
    options?: { ctime?: number; mtime?: number };
  }> = [];
  const metadataDates: unknown[] = [];
  const modified: Array<{
    path: string;
    content: string;
    options?: { ctime?: number; mtime?: number };
  }> = [];
  const deleted: string[] = [];
  const properties: Record<string, unknown>[] = [];
  const project = {
    id: 'project',
    name: 'Novel',
    rootPath: 'Writing/Novel',
    file: { path: 'Writing/Novel/_project.md' },
    goalWords: 0,
  };
  const repository = {
    listProjects: async () => [project],
    getImportedHashes: async () => new Set<string>(),
    ensureFolder: async () => ({ path: 'folder' }),
    getAssetsFolder: (root: string, id: string) => `${root}/_assets/${id}`,
    uniqueFilePath: (path: string) => path,
    listSheets: async () => [],
  };
  const app = {
    vault: {
      getAbstractFileByPath: () => null,
      cachedRead: async () => '',
      create: async (
        path: string,
        content: string,
        options?: { ctime?: number; mtime?: number },
      ) => {
        created.push({ path, content, options });
        return { path };
      },
      createBinary: async (path: string) => {
        if (failAssets) throw new Error('disk full');
        created.push({ path });
        return { path };
      },
      read: async (file: { path: string }) => (
        created.find((entry) => entry.path === file.path)?.content ?? ''
      ),
      modify: async (
        file: { path: string },
        content: string,
        options?: { ctime?: number; mtime?: number },
      ) => {
        modified.push({ path: file.path, content, options });
      },
      delete: async (file: { path: string }) => { deleted.push(file.path); },
    },
    fileManager: {
      processFrontMatter: async (_file: unknown, callback: (value: Record<string, unknown>) => void, dates?: unknown) => {
        metadataDates.push(dates);
        const value: Record<string, unknown> = {};
        callback(value);
        properties.push(value);
      },
    },
    metadataCache: {
      getFileCache: () => null,
    },
  };
  return { app, repository, project, created, modified, metadataDates, deleted, properties };
}

describe('vault import transaction', () => {
  it('refuses a stale Project target before creating any files', async () => {
    const test = harness();
    test.repository.listProjects = async () => [];

    await expect(importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [candidate()],
    )).rejects.toThrow('目标项目已被删除、改名或移出项目文件夹');
    expect(test.created).toEqual([]);
  });

  it('tracks equal-hash rows independently while counting one actionable import', () => {
    const first = candidate({ sourcePath: 'First.zip!/Scene.md' });
    const second = candidate({ sourcePath: 'Second.zip!/Scene.md' });
    const selected = new Set([first, second]);

    expect(summarizeCandidateSelection([first, second], selected, new Set())).toMatchObject({
      selectedCandidates: [first, second],
      actionableCount: 1,
      skippedCount: 1,
    });
    selected.delete(first);
    expect(summarizeCandidateSelection([first, second], selected, new Set())).toMatchObject({
      selectedCandidates: [second],
      actionableCount: 1,
      skippedCount: 0,
    });
  });

  it('maps sanitized, case-folded, and reserved group names without merging them', () => {
    const candidates = [
      candidate({ groupPath: 'A:B', sourcePath: 'one', hash: '1'.repeat(64) }),
      candidate({ groupPath: 'A?B', sourcePath: 'two', hash: '2'.repeat(64) }),
      candidate({ groupPath: '_assets', sourcePath: 'three', hash: '3'.repeat(64) }),
      candidate({ groupPath: 'PART', sourcePath: 'four', hash: '4'.repeat(64) }),
      candidate({ groupPath: 'part', sourcePath: 'five', hash: '5'.repeat(64) }),
    ];

    expect(Object.fromEntries(planDestinationGroups('Writing/Novel', candidates))).toEqual({
      'A:B': 'Writing/Novel/A B',
      'A?B': 'Writing/Novel/A B 2',
      _assets: 'Writing/Novel/_assets imported',
      PART: 'Writing/Novel/PART',
      part: 'Writing/Novel/part 2',
    });
  });

  it('preserves arbitrary Project groups without duplicating structural roots', () => {
    const candidates = [
      candidate({ groupPath: '', sourcePath: 'root', hash: '1'.repeat(64) }),
      candidate({ groupPath: 'Part One', sourcePath: 'part', hash: '2'.repeat(64) }),
      candidate({ groupPath: 'Chapters', sourcePath: 'chapters', hash: '3'.repeat(64) }),
      candidate({ groupPath: 'Chapters/Part Two', sourcePath: 'part-two', hash: '4'.repeat(64) }),
      candidate({ groupPath: 'Extras', sourcePath: 'extras', hash: '5'.repeat(64) }),
      candidate({ groupPath: 'Extras/Research Notes', sourcePath: 'research', hash: '6'.repeat(64) }),
    ];

    expect(Object.fromEntries(planDestinationGroups('Writing/Novel', candidates))).toEqual({
      '': 'Writing/Novel',
      'Part One': 'Writing/Novel/Part One',
      Chapters: 'Writing/Novel/Chapters',
      'Chapters/Part Two': 'Writing/Novel/Chapters/Part Two',
      Extras: 'Writing/Novel/Extras',
      'Extras/Research Notes': 'Writing/Novel/Extras/Research Notes',
    });
  });

  it('maps Notes roots to Inbox while preserving non-empty source hierarchy', () => {
    const candidates = [
      candidate({ groupPath: '', sourcePath: 'root', hash: '1'.repeat(64) }),
      candidate({ groupPath: 'Part One', sourcePath: 'part', hash: '2'.repeat(64) }),
      candidate({ groupPath: 'Chapters/Part Two', sourcePath: 'chapters', hash: '3'.repeat(64) }),
      candidate({ groupPath: 'Extras/Research Notes', sourcePath: 'extras', hash: '4'.repeat(64) }),
      candidate({ groupPath: 'A:B', sourcePath: 'safe-one', hash: '5'.repeat(64) }),
      candidate({ groupPath: 'A?B', sourcePath: 'safe-two', hash: '6'.repeat(64) }),
    ];

    expect(Object.fromEntries(planNotesDestinationGroups('Notes', candidates))).toEqual({
      '': 'Notes/Inbox',
      'Part One': 'Notes/Part One',
      'Chapters/Part Two': 'Notes/Chapters/Part Two',
      'Extras/Research Notes': 'Notes/Extras/Research Notes',
      'A:B': 'Notes/A B',
      'A?B': 'Notes/A B 2',
    });
  });

  it.each(['zh', 'en'])('reports saved unlinked attachments without a warning in %s', async lang => {
    const h = harness();
    const t = (zh: string, en: string) => lang === 'zh' ? zh : en;
    const sheet = candidate({ markdown: '# Opening' });
    const run = () => importCandidatesToProject(h.app as never, h.repository as never, h.project as never, [sheet], {}, t);
    const result = await run();
    expect(result).toMatchObject({imported: 1, warnings: 0, failed: 0, rows: [{status: 'imported'}]});
    const report = h.created.at(-1)?.content;
    expect(report).toContain(t('其中 1 个未在正文中引用', 'including 1 not linked in the text'));
    expect(report).not.toMatch(/原文件未改动|Original files were left unchanged/);
    expect(h.created.some(file => file.path.endsWith('rain night.png'))).toBe(true);
    sheet.markdown += '\n![](assets/missing.png)';
    const partial = await run();
    expect(partial).toMatchObject({warnings: 1, rows: [{status: 'warning'}]});
    expect(partial.rows[0]?.detail).toContain(t('图片引用','image reference'));
    expect(partial.rows[0]?.detail).toContain(t('未在正文中引用','not linked in the text'));
  });

  it.each(['asset', 'metadata'])('does not report success on %s failure', async stage => {
    const h = harness(stage === 'asset');
    if (stage === 'metadata') h.app.fileManager.processFrontMatter = async () => { throw Error('disk full'); };
    const result = await importCandidatesToProject(h.app as never, h.repository as never, h.project as never,
      [candidate({ markdown: '# Opening' })]);
    expect(result).toMatchObject({imported: 0, failed: 1, rows: [{status: 'failed'}]});
    expect(result.rows[0]?.detail).not.toContain('未在正文中引用');
    expect(h.deleted).toEqual([]);
  });

  it('writes portable asset links, metadata, attachment, and report', async () => {
    const test = harness();
    const result = await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [candidate()],
    );

    expect(result).toMatchObject({ imported: 1, skipped: 0, warnings: 0, failed: 0 });
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.path).toBe('Writing/Novel/Part One/Opening.md');
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.content).toMatch(/!\[\]\(<\.\.\/_assets\/[a-f0-9-]+\/rain night\.png>\)/);
    expect(test.created.some((file) => /_assets\/.+\/rain night\.png$/.test(file.path))).toBe(true);
    expect(test.created.at(-1)?.path).toMatch(/_migration\/import-report-/);
    expect(test.properties[0]).toMatchObject({
      'writer-type': 'sheet',
      'writer-kind': 'draft',
      'writer-order': 1000,
      sort_index: 1000,
      'ulixes-import-hash': 'a'.repeat(64),
    });
  });

  it('writes validated Ulixes sheet metadata while generating its own writer id', async () => {
    const test = harness();
    await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [candidate({
        sourceId: 'ulysses-sheet-1234',
        originalSourcePath: 'Projects/Novel/Extras/Research/Opening',
        contentHash: 'c'.repeat(64),
        kind: 'material',
        order: 4200,
        sourceOrder: 4200,
        favorite: true,
        goalWords: 1800,
        keywords: ['research', '人物'],
        note: 'Imported annotation.\nSecond line.',
        notes: ['Imported annotation.', 'Second line.'],
        creationDate: '2024-01-02T03:04:05.000Z',
        modificationDate: '2025-02-03T04:05:06.000Z',
      })],
    );

    expect(test.properties[0]).toMatchObject({
      'writer-type': 'sheet',
      'writer-kind': 'material',
      'writer-order': 4200,
      sort_index: 4200,
      'writer-favorite': true,
      'writer-goal-words': 1800,
      'ulixes-source-name': 'Novel.zip!/Opening.textbundle',
      'ulixes-source-id': 'ulysses-sheet-1234',
      'ulixes-source-path': 'Projects/Novel/Extras/Research/Opening',
      'ulixes-content-hash': 'c'.repeat(64),
      'ulixes-keywords': ['research', '人物'],
      'ulixes-note': 'Imported annotation.\nSecond line.',
      'ulixes-notes': ['Imported annotation.', 'Second line.'],
      'ulixes-created-at': '2024-01-02T03:04:05.000Z',
      'ulixes-modified-at': '2025-02-03T04:05:06.000Z',
    });
    expect(test.properties[0]?.['writer-id']).not.toBe('ulysses-sheet-1234');
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.options).toEqual({
      ctime: Date.parse('2024-01-02T03:04:05.000Z'),
      mtime: Date.parse('2025-02-03T04:05:06.000Z'),
    });
    expect(test.modified).toHaveLength(0);
    expect(test.metadataDates[0]).toEqual({
      ctime: Date.parse('2024-01-02T03:04:05.000Z'),
      mtime: Date.parse('2025-02-03T04:05:06.000Z'),
    });
  });

  it('repairs file dates for earlier imports from their preserved Ulysses properties', async () => {
    const imported = new TFile('Notes/Inbox/Opening.md');
    imported.stat.ctime = Date.parse('2026-07-15T00:00:00.000Z');
    imported.stat.mtime = Date.parse('2026-07-15T00:00:00.000Z');
    const root = new TFolder('Notes');
    const inbox = new TFolder('Notes/Inbox');
    root.children.push(inbox);
    inbox.children.push(imported);
    const content = [
      '---',
      'ulysses-created-at: 2024-01-02T03:04:05.000Z',
      'ulysses-modified-at: 2025-02-03T04:05:06.000Z',
      '---',
      '# Opening',
      '',
    ].join('\n');
    const modified: Array<{ path: string; options: unknown; content: string }> = [];
    const app = {
      workspace: { getLeavesOfType: () => [] },
      vault: {
        getAbstractFileByPath: (path: string) => path === 'Notes' ? root : path === imported.path ? imported : null,
        read: async () => content,
        append: async (file: TFile, nextContent: string, options: unknown) => {
          modified.push({ path: file.path, content: nextContent, options });
          Object.assign(file.stat, options);
        },
      },
      metadataCache: { getFileCache: () => ({frontmatter:{'ulysses-created-at':'2010-01-01'}}) },
    };
    const info = vi.spyOn(obsidian, 'getFrontMatterInfo').mockReturnValue({ exists:true, frontmatter:content, contentStart:0 });
    const parse = vi.spyOn(obsidian, 'parseYaml').mockReturnValue({
      'ulysses-created-at': '2024-01-02T03:04:05.000Z',
      'ulysses-modified-at': '2025-02-03T04:05:06.000Z',
    });
    const result = await restoreImportedFileDates(app as never, ['Notes', 'Notes'])
      .finally(() => {info.mockRestore();parse.mockRestore();});

    expect(result).toEqual({ scanned: 1, restored: 1, skipped: 0, unchanged: 0, failed: 0 });
    expect(modified).toEqual([{
      path: imported.path,
      content: '',
      options: {
        ctime: Date.parse('2024-01-02T03:04:05.000Z'),
        mtime: Date.parse('2025-02-03T04:05:06.000Z'),
      },
    }]);
  });

  it('writes a root-level source sheet into the Project root, as Ulysses shows it', async () => {
    const test = harness();

    await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [candidate({ groupPath: '' })],
    );

    // A sheet loose in the Ulysses Main group belongs at the Project root. The
    // old 'Content' folder had no counterpart in the source library.
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.path).toBe('Writing/Novel/Opening.md');
  });

  it('keeps imported CJK and emoji filenames within UTF-8 component limits with a collision suffix', async () => {
    const test = harness();
    const title = `${'章'.repeat(100)}${'🧭'.repeat(40)}`;
    let desiredPath = '';
    const collisionSuffix = ' 12345678901234567890';
    test.repository.uniqueFilePath = (path: string) => {
      if (!desiredPath) desiredPath = path;
      return path.replace(/\.md$/, `${collisionSuffix}.md`);
    };

    await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [candidate({ title, markdown: `# ${title}\n\n正文。`, assets: [] })],
    );

    const encoder = new TextEncoder();
    const desiredName = desiredPath.split('/').at(-1) ?? '';
    const desiredStem = desiredName.replace(/\.md$/, '');
    const finalName = test.created.find(entry => entry.path.endsWith('.md'))?.path.split('/').at(-1) ?? '';
    expect(encoder.encode(desiredStem).byteLength).toBeLessThanOrEqual(220);
    expect(encoder.encode(finalName).byteLength).toBeLessThanOrEqual(255);
    expect(finalName.endsWith(`${collisionSuffix}.md`)).toBe(true);
    expect(finalName).not.toContain('\uFFFD');
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.content).toContain(`# ${title}`);
  });

  it('never leaves a split emoji surrogate in an imported filename', async () => {
    const test = harness();
    const title = `${'a'.repeat(119)}🧭`;

    await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [candidate({ title, markdown: `# ${title}`, assets: [] })],
    );

    const finalName = test.created.find(entry => entry.path.endsWith('.md'))?.path.split('/').at(-1) ?? '';
    const encodedName = new TextEncoder().encode(finalName);
    const decodedName = new TextDecoder('utf-8', { fatal: true }).decode(encodedName);
    expect(decodedName).not.toContain('\uFFFD');
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.content).toContain(`# ${title}`);
  });

  it('writes Notes as ordinary Markdown with migration metadata but no Project sheet type', async () => {
    const test = harness();
    const result = await importCandidatesToNotes(
      test.app as never,
      test.repository as never,
      'Notes',
      [candidate({ groupPath: '' })],
    );

    expect(result).toMatchObject({ imported: 1, skipped: 0, warnings: 0, failed: 0 });
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.path).toBe('Notes/Inbox/Opening.md');
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.content).toMatch(/!\[\]\(<\.\.\/_assets\/[a-f0-9-]+\/rain night\.png>\)/);
    expect(test.created.some((file) => /Notes\/_assets\/.+\/rain night\.png$/.test(file.path))).toBe(true);
    expect(test.created.at(-1)?.path).toMatch(/Notes\/_migration\/import-report-/);
    expect(test.properties[0]).toMatchObject({
      'writer-order': 1000,
      sort_index: 1000,
      'ulixes-source-name': 'Novel.zip!/Opening.textbundle',
      'ulixes-import-hash': 'a'.repeat(64),
    });
    expect(typeof test.properties[0]?.['writer-id']).toBe('string');
    expect(test.properties[0]).not.toHaveProperty('writer-type');
    expect(test.properties[0]).not.toHaveProperty('writer-kind');
  });

  it('returns English details and writes an English-only report when given an English translator', async () => {
    const test = harness();
    const english = (_chinese: string, value: string): string => value;
    const result = await importCandidatesToNotes(
      test.app as never,
      test.repository as never,
      'Notes',
      [candidate({ assets: [], markdown: '# Opening' })],
      {
        skipped: ['ignored.rtf'],
        warnings: ['archive.zip!/Broken.textbundle is missing info.json.'],
      },
      english,
    );

    expect(result.rows[0]?.detail).toBe(
      'Check the file format and contents.',
    );
    expect(result.rows[1]).toMatchObject({
      sourcePath: 'Import check',
      detail: 'Some sheet details could not be read. Review the imported sheets.',
    });
    expect(result.rows[2]?.detail).toBe('Sheet imported.');

    const report = test.created.at(-1)?.content ?? '';
    expect(report).toContain('# Import Results');
    expect(report).toContain('| Status | Source | Destination | Details |');
    expect(report).toContain('| Imported |');
    expect(report).toContain('- Destination: Notes: Notes');
    expect(report).not.toMatch(/导入结果|状态|已导入|来源文件/);
  });

  it('keeps source order and Ulysses metadata on Notes without adding Project properties', async () => {
    const test = harness();
    await importCandidatesToNotes(
      test.app as never,
      test.repository as never,
      'Notes',
      [candidate({
        sourceId: 'note-source-1',
        originalSourcePath: 'Notes/SPECIMENS/Opening',
        order: 75,
        sourceOrder: 75,
        favorite: true,
        goalWords: 1000,
        keywords: ['personal'],
      })],
    );

    expect(test.properties[0]).toMatchObject({
      'writer-order': 75,
      sort_index: 75,
      'ulixes-source-name': 'Novel.zip!/Opening.textbundle',
      'ulixes-source-id': 'note-source-1',
      'ulixes-source-path': 'Notes/SPECIMENS/Opening',
      'ulixes-keywords': ['personal'],
    });
    expect(test.properties[0]).not.toHaveProperty('writer-type');
    expect(test.properties[0]).not.toHaveProperty('writer-kind');
    expect(test.properties[0]).not.toHaveProperty('writer-favorite');
    expect(test.properties[0]).not.toHaveProperty('writer-goal-words');
  });

  it('rechecks Notes hashes and order at write time', async () => {
    const test = harness();
    const notes = new TFolder('Notes');
    const existing = new TFile('Notes/Existing.md');
    notes.children.push(existing);
    test.app.vault.getAbstractFileByPath = (path: string) => path === 'Notes' ? notes : null;
    test.app.metadataCache.getFileCache = (file: TFile) => file === existing
      ? { frontmatter: { 'ulysses-import-hash': 'a'.repeat(64), sort_index: 5000 } }
      : null;

    const result = await importCandidatesToNotes(
      test.app as never,
      test.repository as never,
      'Notes',
      [
        candidate(),
        candidate({ title: 'Second', sourcePath: 'second', hash: 'b'.repeat(64), assets: [] }),
      ],
      { groupMap: new Map([['Part One', 'Elsewhere']]) },
    );

    expect(result).toMatchObject({ imported: 1, skipped: 1, failed: 0 });
    expect(test.created.find(entry => entry.path.endsWith('.md'))?.path).toBe('Notes/Part One/Second.md');
    expect(test.properties[0]?.['writer-order']).toBe(6000);
    expect(test.properties[0]).not.toHaveProperty('writer-type');
  });

  it('assigns one collision-free manual order across imported project folders', async () => {
    const test = harness();
    await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [
        candidate({ groupPath: 'Chapters', sourcePath: 'one', hash: '1'.repeat(64) }),
        candidate({ groupPath: 'Extras/Research Notes', sourcePath: 'two', hash: '2'.repeat(64) }),
      ],
    );

    expect(test.properties.slice(0, 2).map((value) => value.sort_index)).toEqual([1000, 2000]);
    expect(test.properties.slice(0, 2).map((value) => value['writer-order'])).toEqual([1000, 2000]);
    expect(test.created.filter((value) => value.path.endsWith('/Opening.md')).map((value) => value.path)).toEqual([
      'Writing/Novel/Chapters/Opening.md',
      'Writing/Novel/Extras/Research Notes/Opening.md',
    ]);
  });

  it('shifts source orders above existing Project sheets without losing their relative gaps', async () => {
    const test = harness();
    test.repository.listSheets = async () => [{ order: 1000 }];

    await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [
        candidate({
          title: 'First',
          sourcePath: 'first',
          hash: '1'.repeat(64),
          assets: [],
          order: 1000,
          sourceOrder: 1000,
        }),
        candidate({
          title: 'Second',
          sourcePath: 'second',
          hash: '2'.repeat(64),
          assets: [],
          order: 2000,
          sourceOrder: 2000,
        }),
      ],
    );

    expect(test.properties.slice(0, 2).map((value) => value.sort_index)).toEqual([2000, 3000]);
    expect(test.properties.slice(0, 2).map((value) => value['writer-order'])).toEqual([2000, 3000]);
  });

  it('keeps enhanced Notes orders unique for duplicate metadata and mixed standard candidates', async () => {
    const test = harness();
    const notes = new TFolder('Notes');
    const existing = new TFile('Notes/Existing.md');
    notes.children.push(existing);
    test.app.vault.getAbstractFileByPath = (path: string) => path === 'Notes' ? notes : null;
    test.app.metadataCache.getFileCache = (file: TFile) => file === existing
      ? { frontmatter: { sort_index: 1000 } }
      : null;

    await importCandidatesToNotes(
      test.app as never,
      test.repository as never,
      'Notes',
      [
        candidate({ title: 'First', sourcePath: 'first', hash: '1'.repeat(64), assets: [], sourceOrder: 1000 }),
        candidate({ title: 'Duplicate', sourcePath: 'duplicate', hash: '2'.repeat(64), assets: [], sourceOrder: 1000 }),
        candidate({ title: 'Second', sourcePath: 'second', hash: '3'.repeat(64), assets: [], sourceOrder: 2000 }),
        candidate({ title: 'Standard', sourcePath: 'standard', hash: '4'.repeat(64), assets: [] }),
      ],
    );

    expect(test.properties.slice(0, 4).map((value) => value.sort_index)).toEqual([2000, 2001, 3000, 4000]);
    expect(new Set(test.properties.slice(0, 4).map((value) => value.sort_index)).size).toBe(4);
  });

  it('recomputes destination groups from the authoritative project at write time', async () => {
    const test = harness();
    await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [candidate()],
      { groupMap: new Map([['Part One', 'Writing/Old Project/Part One']]) },
    );

    expect(test.created.find(entry => entry.path.endsWith('.md'))?.path).toBe('Writing/Novel/Part One/Opening.md');
  });

  it('never publishes the new Markdown file when an attachment write fails', async () => {
    const test = harness(true);
    const result = await importCandidatesToProject(
      test.app as never,
      test.repository as never,
      test.project as never,
      [candidate()],
    );

    expect(result).toMatchObject({ imported: 0, failed: 1 });
    expect(test.deleted).toEqual([]);
    expect(test.created).toHaveLength(1);
    expect(test.created.at(-1)?.path).toMatch(/_migration\/import-report-/);
  });

  it('never publishes a new Note when an attachment write fails', async () => {
    const test = harness(true);
    const result = await importCandidatesToNotes(
      test.app as never,
      test.repository as never,
      'Notes',
      [candidate()],
    );

    expect(result).toMatchObject({ imported: 0, failed: 1 });
    expect(test.deleted).toEqual([]);
    expect(test.created).toHaveLength(1);
    expect(test.created.at(-1)?.path).toMatch(/Notes\/_migration\/import-report-/);
  });
});

describe('reserved Extras zone', () => {
  it('does not merge a user group named Extras into the system folder', () => {
    // The Main group's children are now promoted to the Project root, so a
    // Ulysses group the author happened to call "Extras" arrives with the same
    // path as the reserved zone. Only the scan knows which is which.
    const map = planDestinationGroups('Writing/Novel', [
      candidate({ groupPath: 'Extras/Templates', zone: 'extras' }),
      // Promoted out of the Ulysses Main group, so the scan tags it 'main'.
      candidate({ groupPath: 'Extras', zone: 'main' }),
    ]);

    expect(map.get('Extras/Templates')).toBe('Writing/Novel/Extras/Templates');
    expect(map.get('Extras')).not.toBe('Writing/Novel/Extras');
    expect(map.get('Extras')).toMatch(/^Writing\/Novel\/Extras/);
  });

  it('still recognises a plain folder scan with no zone information', () => {
    // A folder import has no scanner to tag the zone, so the name still decides.
    const map = planDestinationGroups('Writing/Novel', [
      candidate({ groupPath: 'Extras/Templates' }),
    ]);

    expect(map.get('Extras/Templates')).toBe('Writing/Novel/Extras/Templates');
  });
});

it('keeps a synced manuscript and its attachments after a late import failure and reports their paths', async () => {
  const test = harness();
  test.app.fileManager.processFrontMatter = async () => {
    test.created.find(entry => entry.path.endsWith('Opening.md'))!.content = 'edited elsewhere';
    throw new Error('offline');
  };
  const result = await importCandidatesToNotes(test.app as never, test.repository as never, 'Notes', [candidate()]);
  expect(result.failed).toBe(1);
  expect(test.deleted).toEqual([]);
  expect(test.created.find(entry => entry.path.endsWith('Opening.md'))?.content).toBe('edited elsewhere');
  expect(test.created.at(-1)?.content).toContain('Notes/Part One/Opening.md');
  expect(test.created.at(-1)?.content).toContain('rain night.png');
});

const locales116 = ['zh','en'] as const;
describe.each(locales116)('private import reports (%s)', lang => {
  const t = (zh:string,en:string)=>lang==='zh'?zh:en;
  it.each(['EACCES: permission denied /SYNTHETIC/secret.png', 'ENOSPC writing C:\\Hidden\\private', 'Unknown parser excerpt: SecretPhrase', 'Verification failed. Do not use /SecretPhrase'])('never saves raw attachment failure %s', async reason=>{
    const h=harness();
    h.app.vault.createBinary=async()=>{throw Error(reason)};
    const result=await importCandidatesToProject(h.app as never,h.repository as never,h.project as never,
      [candidate({sourcePath:'/SYNTHETIC/Book/Hidden.textbundle'})],{},t);
    expect(result.failed).toBe(1);
    const saved=h.created.find(f=>f.path===result.reportPath)?.content;
    expect(saved).toBeTruthy();
    for (const text of [saved,JSON.stringify(result.rows)]) {
      expect(text).not.toMatch(/EACCES|ENOSPC|SecretPhrase|SYNTHETIC|Hidden|parser excerpt/);
      if(reason.startsWith('EACCES'))expect(text).toMatch(/权限|permission/i);
      if(reason.startsWith('ENOSPC'))expect(text).toMatch(/空间|space/i);
    }
  });
  it('protects warnings and untrusted table cells while preserving relative destinations', async()=>{
    const h=harness();
    const result=await importCandidatesToProject(h.app as never,h.repository as never,h.project as never,
      [candidate({sourcePath:'![[photo.png]]',warnings:['Example contains invalid Ulixes metadata; odyssey was ignored.','Broken has invalid info.json: SecretPhrase']})],
      {warnings:['Content.xml could not be parsed: SecretPhrase', 'foreign text SecretPhrase'],skipped:['C:\\SecretPhrase\\item','../SecretPhrase','file:///SecretPhrase']},t);
    const saved=h.created.find(f=>f.path===result.reportPath)?.content;
    expect(saved).toContain('Writing/Novel/Part One/Opening.md');
    expect(saved).not.toContain('![[photo.png]]');
    expect(saved).not.toMatch(/SecretPhrase|Content.xml|info.json|odyssey|foreign text/);
    expect(saved).toMatch(/文稿信息|sheet details/i);
  });
  it('does not expose storage errors when the report itself fails', async()=>{
    const h=harness();
    h.app.vault.create=async()=>{throw Error('SecretPhrase')};
    const r=await importCandidatesToProject(h.app as never,h.repository as never,h.project as never,[],{},t);
    expect(r.reportPath).toBeUndefined();
    expect(r.warnings).toBe(1);
    expect(JSON.stringify(r.rows)).not.toContain('SecretPhrase');
  });
});

it.each(['zh','en'])('uses a readable group and backup title in %s, keeping the original source identity',async lang=>{
  const h=harness();
  const t=(zh:string,en:string)=>lang==='zh'?zh:en;
  const sourcePath='Test.ulbackup/Data/SecretToken.ulysses';
  const r=await importCandidatesToProject(h.app as never,h.repository as never,h.project as never,
    [candidate({sourcePath,groupPath:'Extras',zone:'main',title:'Birds',markdown:'Hello',assets:[]})],{},t);
  expect(r.imported).toBe(1);
  const doc=h.created.find(f=>f.path===r.reportPath)?.content;
  expect(doc).not.toMatch(/SecretToken|safely mapped|映射为/);
  expect(doc).toContain('Birds');
  expect(doc).toContain(t('已导入到「','Imported into “'));
  expect(h.properties[0]?.['ulixes-source-name']).toBe(sourcePath);
});

it('copies an ordinary document directly to Other Folders with relative assets and no Inbox', async()=>{
  const test=harness();
  const result=await importCandidatesToNotes(test.app as never,test.repository as never,'Imports',
    [candidate({groupPath:''})],{},zh=>zh,true);
  expect(result).toMatchObject({imported:1,failed:0});
  expect(test.created.some(c=>c.path==='Imports/Opening.md')).toBe(true);
  expect(test.created.every(c=>c.path.startsWith('Imports/') && !c.path.includes('/Inbox/'))).toBe(true);
  expect(test.created.find(c=>c.path==='Imports/Opening.md')?.content).toContain('_assets/');
});
