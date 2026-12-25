import { afterEach, describe, expect, it, vi } from 'vitest';
import { TFile, WorkspaceLeaf } from 'obsidian';
import { PROP_ID, PROP_ORDER, PROP_SORT_INDEX } from '../src/constants';
import Plugin from '../src/main';
import { WritingRepository } from '../src/repository';
import { WriterDashboardView, VIEW_TYPE_WRITER_DASHBOARD } from '../src/views/dashboard-view';
import { WriterLibraryView } from '../src/views/library-view';

afterEach(() => vi.unstubAllGlobals());

function deferred() {
  let release!: () => void;
  const pending = new Promise<void>(done => { release = done; });
  return { pending, release };
}

describe('the last sheet selected wins', () => {
  it.each(['inspector', 'editor'])('waits for the first %s operation without losing the second target', async stage => {
    const a = new TFile('Notes/A.md');
    const b = new TFile('Notes/B.md');
    const started = deferred();
    const delay = deferred();
    let editor = '';
    const leaf = {
      openFile: async (file: TFile) => {
        if (stage === 'editor' && file === a) {
          started.release();
          await delay.pending;
        }
        editor = file.path;
      },
    };
    vi.stubGlobal('window', { requestAnimationFrame: () => 0 });
    const app = {
      workspace: {
        revealLeaf: vi.fn(),
        getLeavesOfType: (type: string) => [{ view: type === VIEW_TYPE_WRITER_DASHBOARD ? dashboard : library }],
      },
      metadataCache: { getFileCache: () => ({}) },
      vault: {
        cachedRead: async (file: TFile) => {
          if (stage === 'inspector' && file === a) {
            started.release();
            await delay.pending;
          }
          return file.path;
        },
      },
    };
    const plugin = new Plugin(app as never);
    const dashboard = new WriterDashboardView(new WorkspaceLeaf(), plugin);
    Object.assign(dashboard['panel'], { renderCurrent: vi.fn() });
    const library = new WriterLibraryView(new WorkspaceLeaf(), plugin);
    const rows = [a, b].map(file => ({
      dataset: { sheetPath: file.path }, toggleClass: vi.fn(), setAttribute: vi.fn(),
      removeAttribute: vi.fn(), scrollIntoView: vi.fn(),
    }));
    Object.assign(library.contentEl, { querySelectorAll: () => rows });
    const status = vi.fn();
    Object.assign(plugin, {
      settings: { notesFolder: 'Notes' }, repository: { findProjectRoot: () => null },
      notesRepository: { listExternalRoots: () => [] },
      projectMode: { getProjectRoot: () => null, isActive: () => false },
      preferredWritingLeaf: () => leaf, isNotesLibraryPath: () => true, isOdysseyWritingFile: () => true,
      syncWritingLeafClasses: vi.fn(), scheduleWritingLeafClassSync: vi.fn(), updateStatusBar: status,
    });
    const read = vi.spyOn(app.vault, 'cachedRead');
    const first = plugin.openFile(a);
    await started.pending;
    // Even the first editor can open while its Inspector is blocked.
    if (stage === 'inspector') expect(editor).toBe(a.path);
    const second = plugin.openFile(b);
    // Waiting for metadata must not block the next native open.
    if (stage === 'inspector') await second;
    else await new Promise(resolve => setTimeout(resolve, 0));
    delay.release();
    await Promise.all([first, second]);
    expect(editor).toBe(b.path);
    expect(read.mock.calls.filter(([file]) => file === b)).toHaveLength(1);
    expect(dashboard['panel']).toMatchObject({ source: b });
    expect(library).toMatchObject({ activeSheetPath: b.path });
    expect(status).toHaveBeenCalledExactlyOnceWith(undefined, b);
  });
});

describe('Project order recovery', () => {
  function harness(concurrent = false) {
    const records = [-1000, 0, 900].map((order, i) => ({
      id: String(i), groupPath: 'Book/A', file: new TFile('Book/A/' + i + '.md'), order,
    }));
    const store = new Map(records.map(({ file, id, order }) => [
      file, { [PROP_ID]: id, [PROP_ORDER]: order, [PROP_SORT_INDEX]: order } as Record<string, unknown>,
    ]));
    const first = store.get(records[0]!.file)!;
    const moved = store.get(records[2]!.file)!;
    delete first[PROP_ORDER];
    moved[PROP_ORDER] = '1200';
    let writes = 0;
    const repo = new WritingRepository({
      vault: { getAbstractFileByPath: (path: string) => records.find(r => r.file.path === path)?.file },
      fileManager: {
        processFrontMatter: async (file: TFile, update: (p: Record<string, unknown>) => void) => {
          update(store.get(file)!);
          if (++writes === 3) {
            if (concurrent) moved[PROP_SORT_INDEX] = 8750;
            throw new Error('Test write failure');
          }
        },
      },
    } as never, () => ({ rootFolder: 'Projects' }) as never);
    Object.assign(repo, { findProjectRoot: () => 'Book', listSheets: async () => records });
    return { repo, records, store, moved };
  }

  it('restores negative, zero, missing and different raw keys after a partial write', async () => {
    const { repo, records, store } = harness();
    const before = structuredClone([...store.values()]);
    await expect(repo.reorderSheets(records as never, '2', 0)).rejects.toThrow('已恢复原顺序');
    expect([...store.values()]).toStrictEqual(before);
  });

  it('preserves a newer order and reports incomplete recovery', async () => {
    const { repo, records, moved } = harness(true);
    await expect(repo.reorderSheets(records as never, '2', 0)).rejects.toThrow('回滚未能恢复');
    expect(moved[PROP_SORT_INDEX]).toBe(8750);
  });
});
