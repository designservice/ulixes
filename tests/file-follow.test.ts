import { getActiveViewOfType } from './mocks/obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform, TFile, TFolder, WorkspaceLeaf } from 'obsidian';

import ManuscriptStudioPlugin from '../src/main';
import {
  VIEW_TYPE_WRITER_DASHBOARD,
  WriterDashboardView,
} from '../src/views/dashboard-view';
import { WriterLibraryView } from '../src/views/library-view';

type FileOpenCallback = (file: TFile | null) => void;

function createHarness(options: { projectMode?: boolean } = {}) {
  let fileOpen: FileOpenCallback | null = null;
  let activeFile: TFile | null = null;
  const reveal = vi.fn<(file: TFile) => Promise<boolean>>(async () => true);
  const refreshLibraryViews = vi.fn(async () => undefined);
  const handleFileOpen = vi.fn(async () => undefined);
  const enterProject = vi.fn(async () => true);
  const setDashboardSource = vi.fn(async () => undefined);
  const dashboard = Object.create(WriterDashboardView.prototype) as WriterDashboardView;
  dashboard.setSource = setDashboardSource;
  const plugin = new ManuscriptStudioPlugin() as ManuscriptStudioPlugin & Record<string, unknown>;

  plugin.app = {
    workspace: {
      on: vi.fn((event: string, callback: FileOpenCallback) => {
        if (event === 'file-open') fileOpen = callback;
        return {};
      }),
      getActiveFile: vi.fn(() => activeFile),
      getLeavesOfType: vi.fn((type: string) => (
        type === VIEW_TYPE_WRITER_DASHBOARD ? [{ view: dashboard }] : []
      )),
    },
    metadataCache: { on: vi.fn(() => ({})) },
    vault: { on: vi.fn(() => ({})) },
  } as never;
  plugin.repository = {
    rootPath: 'Writing',
    findProjectRoot: vi.fn((file: TFile) => file.path.startsWith('Writing/Novel/') ? 'Writing/Novel' : null),
  } as never;
  plugin.notesRepository = {
    listExternalRoots: () => [new TFolder('外部素材库')],
    externalRootFor: (path: string) => path.startsWith('外部素材库/') ? new TFolder('外部素材库') : null,
  } as never;
  plugin.notebookNavigator = { reveal } as never;
  plugin.projectMode = {
    isActive: vi.fn(() => options.projectMode === true),
    handleFileOpen,
    enter: enterProject,
  } as never;
  plugin.refreshLibraryViews = refreshLibraryViews;

  plugin.registerEvent = vi.fn();
  plugin.cancelScheduledStatusUpdate = vi.fn();
  plugin.exitFocusModeOutsideWriting = vi.fn();
  plugin.syncWritingLeafClasses = vi.fn();
  plugin.updateStatusBar = vi.fn(async () => undefined);
  plugin.registerWorkspaceEvents();

  return {
    emit(file: TFile | null) {
      activeFile = file;
      if (!fileOpen) throw new Error('file-open callback was not registered');
      fileOpen(file);
    },
    emitBeforeActiveFileSettles(file: TFile | null) {
      if (!fileOpen) throw new Error('file-open callback was not registered');
      fileOpen(file);
      activeFile = file;
    },
    async idle() {
      await plugin.fileFollowQueue;
    },
    handleFileOpen,
    enterProject,
    plugin,
    refreshLibraryViews,
    reveal,
    setDashboardSource,
  };
}

describe('Notes file following', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reveals an ordinary Notes file through Notebook Navigator', async () => {
    const harness = createHarness();
    const note = new TFile('外部素材库/第 02 集 · 海边.md');

    harness.emit(note);
    await harness.idle();

    expect(harness.reveal).toHaveBeenCalledOnce();
    expect(harness.reveal).toHaveBeenCalledWith(note);
    expect(harness.refreshLibraryViews).not.toHaveBeenCalled();
  });

  it('does not feed an outside-Writing file into the WriterLibraryView fallback', async () => {
    const harness = createHarness();
    harness.reveal.mockResolvedValue(false);
    const note = new TFile('外部素材库/ep01.md');

    harness.emit(note);
    await harness.idle();

    expect(harness.reveal).toHaveBeenCalledWith(note);
    expect(harness.refreshLibraryViews).not.toHaveBeenCalled();
  });

  it('does not bring back a second library when Navigator cannot reveal a writing file', async () => {
    const harness = createHarness();
    const sheet = new TFile('Writing/Novel/Chapters/01.md');

    harness.emit(sheet);
    await harness.idle();

    expect(harness.enterProject).toHaveBeenCalledWith('Writing/Novel');
    expect(harness.reveal).not.toHaveBeenCalled();
    expect(harness.refreshLibraryViews).not.toHaveBeenCalled();
  });

  it('keeps Project Mode in charge and handles null file events safely', async () => {
    const projectHarness = createHarness({ projectMode: true });
    const sheet = new TFile('Writing/Novel/Chapters/01.md');

    projectHarness.emit(sheet);
    await projectHarness.idle();

    expect(projectHarness.handleFileOpen).toHaveBeenCalledWith(sheet);
    expect(projectHarness.reveal).not.toHaveBeenCalled();

    const notesHarness = createHarness();
    notesHarness.emit(null);
    await notesHarness.idle();

    expect(notesHarness.reveal).not.toHaveBeenCalled();
    expect(notesHarness.refreshLibraryViews).not.toHaveBeenCalled();
  });

  it('feeds the file-open payload to Inspector before active-file state settles', async () => {
    const harness = createHarness();
    const previous = new TFile('外部素材库/previous.md');
    const next = new TFile('外部素材库/next.md');

    harness.emit(previous);
    await harness.idle();
    harness.setDashboardSource.mockClear();

    harness.emitBeforeActiveFileSettles(next);
    await vi.waitFor(() => expect(harness.setDashboardSource).toHaveBeenCalledWith(next));

    expect(harness.setDashboardSource).not.toHaveBeenCalledWith(previous);
  });

  it('does not refresh the fallback for an async file event that became stale', async () => {
    const harness = createHarness();
    let resolveFirst!: (revealed: boolean) => void;
    const firstReveal = new Promise<boolean>((resolve) => { resolveFirst = resolve; });
    harness.reveal
      .mockImplementationOnce(() => firstReveal)
      .mockResolvedValueOnce(false);
    const oldSheet = new TFile('Writing/Loose/old.md');
    const currentNote = new TFile('外部素材库/current.md');

    harness.emit(oldSheet);
    await vi.waitFor(() => expect(harness.reveal).toHaveBeenCalledWith(oldSheet));
    harness.emit(currentNote);
    resolveFirst(false);
    await harness.idle();

    expect(harness.reveal).toHaveBeenLastCalledWith(currentNote);
    expect(harness.refreshLibraryViews).not.toHaveBeenCalled();
  });

  it('falls back to a refresh only when a Canvas or Base is not already visible', async () => {
    const plugin = {
      projectMode: { isActive: () => false },
      settings: { notesFolder: 'Notes' },
      notesRepository: { listExternalRoots: () => [] },
    };
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin as never);
    const refresh = vi.spyOn(view, 'refresh').mockResolvedValue();

    await view.followNote(new TFile('Notes/_canvas/Story.canvas'));
    await view.followNote(new TFile('Notes/_bases/Characters.base'));

    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

describe('phone launch navigation', () => {
  it.each(['Writing/Novel/Chapter.md', '外部素材库/Note.md', 'Writing/Novel/Plot.canvas', '外部素材库/Table.base', null])('opens Library over %s and ignores repeated restoration', async path => {
    const harness = createHarness();
    const { plugin, enterProject, reveal } = harness;
    const home = { showHome: vi.fn() };
    const restored = path ? new TFile(path) : null;
    const original = Platform.isPhone;
    try {
      Object.assign(Platform, { isPhone: true });
      Object.assign(plugin, {
        settings: { notesFolder: 'Notes' }, phoneLaunchPending: true,
        activateProjectNavigator: vi.fn(async () => home),
      });
      harness.emit(restored);
      await plugin.openPhoneLibraryAtStartup();
      const late = restored ?? new TFile('Writing/Novel/Delayed.md');
      harness.emit(late);
      await harness.idle();
      expect(home.showHome).toHaveBeenCalledOnce();
      expect(enterProject).not.toHaveBeenCalled();
      expect(reveal).not.toHaveBeenCalled();
      plugin.leavePhoneStartup();
      harness.emit(new TFile('Writing/Novel/Chapter.md'));
      expect(enterProject).toHaveBeenCalledOnce();
      await plugin.openPhoneLibraryAtStartup();
      expect(home.showHome).toHaveBeenCalledOnce();
    } finally {
      Object.assign(Platform, { isPhone: original });
    }
  });

  it.each([true, false])('respects non-library documents when phone=%s', async isPhone => {
    const { plugin, emit } = createHarness();
    const original = Platform.isPhone;
    try {
      Object.assign(Platform, { isPhone });
      Object.assign(plugin, { phoneLaunchPending: true, activateProjectNavigator: vi.fn(), settings: { notesFolder: 'Notes' } });
      emit(new TFile(isPhone ? 'Other/Unrelated.md' : 'Writing/Novel/Chapter.md'));
      await plugin.openPhoneLibraryAtStartup();
      expect(plugin.activateProjectNavigator).not.toHaveBeenCalled();
    } finally {
      Object.assign(Platform, { isPhone: original });
    }
  });
});

it('ignores a late file-open from a previous request after an empty folder wins', async () => {
  const h=createHarness();
  const file=new TFile('Writing/Novel/Old.md');
  const plugin=h.plugin as any;
  plugin.navigationRequest=2;
  plugin.explicitNavigationPath=null;
  plugin.openingTargets.set(1,file);
  h.emit(file);
  await h.idle();
  expect(h.enterProject).not.toHaveBeenCalled();
  expect(h.setDashboardSource).not.toHaveBeenCalled();
  plugin.openingTargets.delete(1);
  h.emit(file);
  await h.idle();
  expect(h.enterProject).toHaveBeenCalledOnce();
});

it('recognizes a deferred phone editor without opening the native file again', async () => {
  const { plugin } = createHarness();
  const original = Platform.isPhone;
  const file = new TFile('Writing/Novel/Plan.canvas');
  const home = { showHome: vi.fn() };
  try {
    Object.assign(Platform, { isPhone: true });
    Object.assign(plugin, { phoneLaunchPending: true, activateProjectNavigator: vi.fn(async () => home) });
    Object.assign(plugin.app.workspace, { getActiveViewOfType, activeLeaf: {
      view: { getViewType: () => 'canvas' }, getViewState: () => ({ state: { file: file.path } }),
    } });
    Object.assign(plugin.app.vault, { getAbstractFileByPath: () => file });
    await plugin.openPhoneLibraryAtStartup();
    expect(home.showHome).toHaveBeenCalledOnce();
    expect(plugin.isPhoneRestoration(file)).toBe(true);
  } finally { Object.assign(Platform, { isPhone: original }); }
});
