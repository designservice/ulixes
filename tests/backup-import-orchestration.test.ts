import { TFile, TFolder } from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ManuscriptStudioPlugin from '../src/main';
import type { BackupImportPlan } from '../src/importer/ulysses-backup';
import type { ImportCandidate } from '../src/importer/textbundle';
import {
  importCandidatesToNotes,
  importCandidatesToProject,
} from '../src/importer/vault-importer';
import { DEFAULT_SETTINGS, type ImportRunResult, type ProjectRecord } from '../src/types';

vi.mock('../src/importer/vault-importer', () => ({
  importCandidatesToNotes: vi.fn(),
  importCandidatesToProject: vi.fn(),
}));

const importNotes = vi.mocked(importCandidatesToNotes);
const importProject = vi.mocked(importCandidatesToProject);

function candidate(groupPath: string, hashCharacter: string, title = 'Sheet'): ImportCandidate {
  return {
    title,
    sourcePath: `Backup.ulbackup!/${title}`,
    groupPath,
    markdown: `# ${title}`,
    assets: [],
    kind: 'draft',
    order: 1000,
    hash: hashCharacter.repeat(64),
    warnings: [],
  };
}

function plan(overrides: Partial<BackupImportPlan> = {}): BackupImportPlan {
  return {
    notes: [],
    projects: [],
    groupAppearances: [],
    warnings: [],
    skipped: [],
    source: {
      rootPath: 'Backup.ulbackup',
      orderedStorages: ['Notes'],
      isManualBackup: true,
    },
    safety: { sourceReadOnly: true, activeLibraryRead: false },
    ...overrides,
  };
}

function result(overrides: Partial<ImportRunResult> = {}): ImportRunResult {
  return {
    imported: 0,
    skipped: 0,
    warnings: 0,
    failed: 0,
    rows: [],
    ...overrides,
  };
}

function project(name: string, rootPath = `Ulixes/Projects/${name}`, goalWords = 0): ProjectRecord {
  return {
    id: rootPath,
    name,
    rootPath,
    file: new TFile(`${rootPath}/_project.md`),
    goalWords,
  };
}

function createHarness(existingProjects: ProjectRecord[] = []) {
  const createdReports: Array<{ path: string; content: string }> = [];
  const createdProject = project('Book');
  const availableFolders = new Set([
    'Ulixes/Notes/Inbox',
    'Ulixes/Notes/SPECIMENS',
    'Ulixes/Projects/Book',
    'Ulixes/Projects/Book/BatchGreen',
  ]);
  const repository = {
    ensureFolder: vi.fn(async () => undefined),
    listProjects: vi.fn(async () => existingProjects),
    createProject: vi.fn(async () => createdProject),
    getImportedHashes: vi.fn(async () => new Set<string>()),
    listDocuments: vi.fn(async () => []),
    updateProjectGoal: vi.fn(async () => undefined),
    uniqueFilePath: vi.fn((path: string) => path),
  };
  const plugin = new ManuscriptStudioPlugin() as ManuscriptStudioPlugin & {
    refreshLibraryViews: ReturnType<typeof vi.fn>;
  };
  plugin.settings = {
    ...DEFAULT_SETTINGS,
    language: 'en',
    importedThemes: [],
    folderAppearances: {},
  };
  plugin.repository = repository as never;
  plugin.notesRepository = { trashPath: 'Ulixes/Trash' } as never;
  plugin.app = {
    vault: {
      getAbstractFileByPath: vi.fn((path: string) => (
        availableFolders.has(path) ? new TFolder(path) : null
      )),
      create: vi.fn(async (path: string, content: string) => {
        createdReports.push({ path, content });
        return new TFile(path);
      }),
    },
  } as never;
  const setFolderAppearance = vi.fn(async () => true);
  Object.defineProperty(plugin, 'notebookNavigator', {
    value: { setFolderAppearance },
    configurable: true,
  });
  plugin.saveSettings = vi.fn(async () => undefined);
  plugin.refreshLibraryViews = vi.fn(async () => undefined);
  return {
    createdProject,
    createdReports,
    plugin,
    repository,
    setFolderAppearance,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  importNotes.mockResolvedValue(result());
  importProject.mockResolvedValue(result());
});

describe('whole Ulysses backup import orchestration', () => {
  it('normalizes the Notes hierarchy and automatically creates every planned Project', async () => {
    const test = createHarness();
    const notes = [
      candidate('Groups/SPECIMENS/A004', '1', 'Personal'),
      candidate('Groups', '2', 'Groups Root'),
      candidate('Unfiled', '3', 'Loose'),
      candidate('Trash/Old', '4', 'Deleted'),
    ];
    const projectCandidate = candidate('Part One', '5', 'Chapter One');
    importNotes
      .mockResolvedValueOnce(result({
        imported: 3,
        rows: notes.slice(0, 3).map((item) => ({
          sourcePath: item.sourcePath,
          status: 'imported' as const,
          detail: 'Imported.',
        })),
      }))
      .mockResolvedValueOnce(result({
        imported: 1,
        rows: notes.slice(3).map((item) => ({
        sourcePath: item.sourcePath,
        status: 'imported' as const,
        detail: 'Imported.',
        })),
      }));
    importProject.mockResolvedValue(result({
      imported: 1,
      rows: [{ sourcePath: projectCandidate.sourcePath, status: 'imported', detail: 'Imported.' }],
    }));

    const backup = plan({
      notes,
      projects: [{ name: 'Book', goalWords: 12_000, candidates: [projectCandidate] }],
      warnings: ['One recoverable warning.'],
      skipped: ['Unused storage.'],
    });
    const output = await test.plugin.runBackupMigration(backup);

    expect(importNotes).toHaveBeenCalledTimes(2);
    const normalizedNotes = importNotes.mock.calls[0]?.[3] ?? [];
    expect(normalizedNotes.map((item) => item.groupPath)).toEqual([
      'SPECIMENS/A004',
      '',
      '',
    ]);
    expect(importNotes.mock.calls[0]?.[2]).toBe('Ulixes/Notes');
    expect(importNotes.mock.calls[0]?.[4]).toEqual({
      warnings: ['One recoverable warning.'],
      skipped: ['Unused storage.'],
    });
    const normalizedTrash = importNotes.mock.calls[1]?.[3] ?? [];
    expect(normalizedTrash.map((item) => item.groupPath)).toEqual(['Old']);
    expect(importNotes.mock.calls[1]?.[2]).toBe('Ulixes/Trash');
    expect(importNotes.mock.calls[1]?.[4]).toEqual({});

    expect(test.repository.createProject).toHaveBeenCalledWith('Book', 12_000);
    expect(importProject).toHaveBeenCalledWith(
      test.plugin.app,
      test.repository,
      test.createdProject,
      [projectCandidate],
      {},
      expect.any(Function),
    );
    expect(output).toMatchObject({ imported: 5, skipped: 0, warnings: 0, failed: 0 });
    expect(output.reportPath).toMatch(/^Ulixes\/Notes\/_Ulixes Import\/Ulixes Backup /);
    expect(test.createdReports[0]?.content).toContain('- Projects: 1');
    expect(test.plugin.refreshLibraryViews).toHaveBeenCalledOnce();
  });

  it('reuses a same-name Project only when an imported hash proves it belongs to the backup', async () => {
    const existing = project('Book', 'Ulixes/Projects/Book', 0);
    const test = createHarness([existing]);
    const sheet = candidate('Drafts', 'a', 'Opening');
    test.repository.getImportedHashes.mockResolvedValue(new Set([sheet.hash]));
    test.repository.listDocuments.mockResolvedValue([{ file: new TFile('Ulixes/Projects/Book/Drafts/Opening.md') }]);

    await test.plugin.runBackupMigration(plan({
      projects: [{ name: 'Book', goalWords: 1800, candidates: [sheet] }],
      warnings: ['Project diagnostic.'],
    }));

    expect(test.repository.createProject).not.toHaveBeenCalled();
    expect(test.repository.updateProjectGoal).toHaveBeenCalledWith(existing.file, 1800, 0);
    expect(importProject).toHaveBeenCalledWith(
      test.plugin.app,
      test.repository,
      existing,
      [sheet],
      { warnings: ['Project diagnostic.'], skipped: [] },
      expect.any(Function),
    );
  });

  it('does not merge a backup into an unrelated populated same-name Project', async () => {
    const unrelated = project('Book', 'Ulixes/Projects/Book');
    const test = createHarness([unrelated]);
    const uniqueProject = project('Book 2', 'Ulixes/Projects/Book 2');
    const sheet = candidate('Drafts', 'b', 'Opening');
    test.repository.createProject.mockResolvedValue(uniqueProject);
    test.repository.getImportedHashes.mockResolvedValue(new Set());
    test.repository.listDocuments.mockResolvedValue([{ file: new TFile('Ulixes/Projects/Book/Own Draft.md') }]);

    await test.plugin.runBackupMigration(plan({
      projects: [{ name: 'Book', goalWords: 0, candidates: [sheet] }],
    }));

    expect(test.repository.createProject).toHaveBeenCalledWith('Book', 0);
    expect(importProject.mock.calls[0]?.[2]).toBe(uniqueProject);
    expect(importProject.mock.calls[0]?.[2]).not.toBe(unrelated);
  });

  it('restores Ulysses group icons into portable Ulixes folder appearances', async () => {
    const test = createHarness();

    await test.plugin.runBackupMigration(plan({
      projects: [{ name: 'Book', goalWords: 0, candidates: [] }],
      groupAppearances: [
        {
          scope: 'notes',
          groupPath: 'Groups/SPECIMENS',
          ulyssesIconName: 'Scribble',
        },
        {
          scope: 'notes',
          groupPath: 'Unfiled',
          ulyssesIconName: 'Inbox',
        },
        {
          scope: 'project',
          projectName: 'Book',
          groupPath: '',
          ulyssesIconName: 'BookClosed',
        },
        {
          scope: 'project',
          projectName: 'Book',
          groupPath: 'BatchGreen',
          ulyssesIconName: 'Sheets',
        },
      ],
    }));

    expect(test.plugin.settings.folderAppearances).toMatchObject({
      'Ulixes/Notes/SPECIMENS': { icon: 'signature', color: null },
      'Ulixes/Notes/Inbox': { icon: 'inbox', color: null },
      'Ulixes/Projects/Book': { icon: 'book-closed', color: null },
      'Ulixes/Projects/Book/BatchGreen': { icon: 'files', color: null },
    });
    expect(test.plugin.settings.folderAppearanceArchive).toMatchObject(
      test.plugin.settings.folderAppearances,
    );
    expect(test.setFolderAppearance).toHaveBeenCalledTimes(4);
    expect(test.plugin.saveSettings).toHaveBeenCalledOnce();
  });

  it('keeps earlier Notes results and writes a report when one Project fails', async () => {
    const test = createHarness();
    const note = candidate('Groups/Ideas', 'c', 'Idea');
    const chapter = candidate('Drafts', 'd', 'Chapter');
    importNotes.mockResolvedValue(result({ imported: 1 }));
    importProject.mockRejectedValue(new Error('Project destination unavailable'));

    const output = await test.plugin.runBackupMigration(plan({
      notes: [note],
      projects: [{ name: 'Book', goalWords: 0, candidates: [chapter] }],
    }));

    expect(output).toMatchObject({ imported: 1, failed: 1 });
    expect(output.rows).toContainEqual(expect.objectContaining({
      sourcePath: 'Backup.ulbackup/Book',
      status: 'failed',
    }));
    expect(output.reportPath).toMatch(/^Ulixes\/Notes\/_Ulixes Import\/Ulixes Backup /);
    expect(test.createdReports[0]?.content).toContain('- Failed: 1');
    expect(test.plugin.refreshLibraryViews).toHaveBeenCalledOnce();
  });
});

it('leaves archived projects and their goals untouched when restoring a backup', async () => {
  const book = {...project('Book'), archived:true, ulyssesSourceId:'origin'};
  const test = createHarness([book]);
  const result = await test.plugin.runBackupMigration(plan({
    projects: [{name:'Book', sourceId:'origin', goalWords:5000, candidates:[candidate('Group','c')]}],
  }));
  expect(result.skipped).toBe(1);
  expect(result.rows[0]?.detail).toContain('archived');
  expect(importProject).not.toHaveBeenCalled();
  expect(test.repository.createProject).not.toHaveBeenCalled();
  expect(test.repository.updateProjectGoal).not.toHaveBeenCalled();
});

describe.each(['en','zh-CN'] as const)('backup report %s',lang=>{
  it('localizes the summary and protects unassigned diagnostics',async()=>{
    const h=createHarness();
    h.plugin.settings.language=lang;
    const p=plan({warnings:['Content.xml could not be parsed: SecretPhrase','Unknown diagnostic SecretPhrase']});
    p.source.rootPath='/SecretPhrase/Book.ulbackup';
    const result=await h.plugin.runBackupMigration(p);
    const doc=h.createdReports[0]!.content;
    expect(doc).toContain(lang==='en'?'Import Results':'导入结果');
    expect(doc).toContain(lang==='en'?'Warnings: 2':'提示：2');
    expect(doc+JSON.stringify(result.rows)).not.toMatch(/Content.xml|SecretPhrase|unknown diagnostic/i);
    if(lang==='zh-CN')expect(doc).not.toMatch(/Results|Warnings|Skipped|Imported|warning/);
  });
  it('hides unknown project errors and rejects raw details at the summary boundary',async()=>{
    const h=createHarness();
    h.plugin.settings.language=lang;
    importProject.mockRejectedValue(new Error('SecretPhrase'));
    await h.plugin.runBackupMigration(plan({projects:[{name:'Book',goalWords:0,candidates:[candidate('Draft','a')]}]}));
    expect(h.createdReports[0]!.content).not.toContain('SecretPhrase');
    await (h.plugin as any).writeBackupImportSummary(plan(),result({warnings:1,rows:[
      {sourcePath:'Folder',status:'warning',detail:'Content.xml could not be parsed: SecretPhrase'},
      {sourcePath:'Folder',status:'failed',detail:'SecretPhrase'},
    ]}));
    expect(h.createdReports[1]!.content).not.toMatch(/Content.xml|SecretPhrase/);
  });
});
