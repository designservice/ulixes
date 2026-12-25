import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';

import { ProjectModeController } from '../src/project-mode';

const PROJECT_ROOT = 'Writing/Novel';

function createHarness(options: {
  empty?: boolean;
  failList?: boolean;
  failOpen?: boolean;
  hangDecoration?: boolean;
  notesOpen?: boolean;
  outsideDuringOpen?: boolean;
} = {}) {
  const folder = new TFolder(PROJECT_ROOT);
  const sheet = new TFile(`${PROJECT_ROOT}/Chapters/Opening.md`);
  let activeFile: TFile | null = new TFile('Notes/idea.md');
  let controller!: ProjectModeController;
  let rootObservedDuringOpen: string | null = null;

  const activateLibrary = vi.fn(async () => undefined);
  const activateProjectNavigator = vi.fn(async () => undefined);
  const openNotesLibrary = vi.fn(async () => options.notesOpen !== false);
  const refreshLibraryViews = vi.fn(async () => undefined);
  const decorateProject = vi.fn(() => options.hangDecoration
    ? new Promise<boolean>(() => undefined)
    : Promise.resolve(true));
  const listSheets = vi.fn(async () => {
    if (options.failList) throw new Error('cannot list sheets');
    return options.empty ? [] : [{ file: sheet, kind: 'draft' as const }];
  });
  const setViewState = vi.fn(async () => {
    await controller.handleFileOpen(null);
  });
  const openFile = vi.fn(async (file: TFile) => {
    rootObservedDuringOpen = controller.getProjectRoot();
    if (options.failOpen) throw new Error('cannot open file');
    if (options.outsideDuringOpen) {
      await controller.handleFileOpen(new TFile('Notes/interrupted.md'));
      return;
    }
    activeFile = file;
    await controller.handleFileOpen(file);
  });

  const plugin = {
    app: {
      workspace: {
        getActiveFile: vi.fn(() => activeFile),
        getLeaf: vi.fn(() => ({ setViewState })),
      },
      vault: {
        getAbstractFileByPath: vi.fn((path: string) => path === PROJECT_ROOT ? folder : null),
      },
    },
    repository: {
      findProjectRoot: vi.fn((file: TFile | TFolder | null) => (
        file?.path === PROJECT_ROOT || file?.path.startsWith(`${PROJECT_ROOT}/`)
          ? PROJECT_ROOT
          : null
      )),
      getSheet: vi.fn(async () => null),
      listGroups: async () => [{ path: PROJECT_ROOT }],
      listSheets,
    },
    notebookNavigator: {
      decorateProject,
    },
    activateLibrary,
    activateProjectNavigator,
    exitFocusMode: vi.fn(),
    openFile,
    openNotesLibrary,
    refreshLibraryViews,
    syncWritingLeafClasses: vi.fn(),
    t: (_chinese: string, english: string) => english,
  };
  controller = new ProjectModeController(plugin as never);

  return {
    activateLibrary,
    activateProjectNavigator,
    controller,
    decorateProject,
    listSheets,
    openFile,
    openNotesLibrary,
    refreshLibraryViews,
    plugin,
    rootObservedDuringOpen: () => rootObservedDuringOpen,
    setViewState,
    sheet,
  };
}

describe('Ulixes navigation state', () => {
  beforeEach(() => {
    vi.stubGlobal('document', {
      body: {
        addClass: vi.fn(),
        removeClass: vi.fn(),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['base', 'canvas'])('keeps a directly opened %s when entering its project', async extension => {
    const harness = createHarness({ failList: true });
    const file = new TFile(PROJECT_ROOT + '/Chapters/Map.' + extension);
    harness.plugin.app.workspace.getActiveFile.mockReturnValue(file);
    await expect(harness.controller.enter(PROJECT_ROOT)).resolves.toBe(true);
    expect(harness.activateProjectNavigator).toHaveBeenCalledWith(PROJECT_ROOT, file.path);
    expect(harness.listSheets).not.toHaveBeenCalled();
    expect(harness.openFile).not.toHaveBeenCalled();
    expect(harness.setViewState).not.toHaveBeenCalled();
  });

  it('navigates in the phone drawer without opening or clearing an editor', async () => {
    const harness = createHarness({ failList: true });
    const refresh = vi.fn(async () => undefined);
    await expect(harness.controller.enter(PROJECT_ROOT, { refresh })).resolves.toBe(true);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(PROJECT_ROOT);
    expect(harness.controller.getProjectRoot()).toBe(PROJECT_ROOT);
    expect(harness.listSheets).not.toHaveBeenCalled();
    expect(harness.openFile).not.toHaveBeenCalled();
    expect(harness.setViewState).not.toHaveBeenCalled();
    expect(harness.activateProjectNavigator).not.toHaveBeenCalled();
  });

  it('marks the project active before opening its first sheet', async () => {
    const harness = createHarness();

    await expect(harness.controller.enter(PROJECT_ROOT)).resolves.toBe(true);

    expect(harness.listSheets).toHaveBeenCalledWith(PROJECT_ROOT, false, undefined, expect.any(Function));
    expect(harness.rootObservedDuringOpen()).toBe(PROJECT_ROOT);
    expect(harness.openFile).toHaveBeenCalledWith(harness.sheet, undefined, 'preview');
    expect(harness.activateProjectNavigator).toHaveBeenCalledWith(PROJECT_ROOT, harness.sheet.path);
    expect(harness.controller.getProjectRoot()).toBe(PROJECT_ROOT);
  });

  it('does not wait for Notebook Navigator decoration before entering a Project', async () => {
    const harness = createHarness({ hangDecoration: true });

    const entering = harness.controller.enter(PROJECT_ROOT);
    await vi.waitFor(() => expect(harness.activateProjectNavigator).toHaveBeenCalledOnce());

    await expect(entering).resolves.toBe(true);
    expect(harness.decorateProject).toHaveBeenCalledWith(PROJECT_ROOT);
    expect(harness.controller.getProjectRoot()).toBe(PROJECT_ROOT);
  });

  it('returns from a Project to the Ulixes Library exactly once', async () => {
    const harness = createHarness();
    await harness.controller.enter(PROJECT_ROOT);
    harness.activateLibrary.mockClear();

    await harness.controller.exit();
    await harness.controller.exit();

    expect(harness.controller.getProjectRoot()).toBeNull();
    expect(harness.activateLibrary).toHaveBeenCalledOnce();
    expect(harness.openNotesLibrary).not.toHaveBeenCalled();
  });

  it('follows the mounted sheet directly across projects without another preview', async () => {
    const h = createHarness();
    await h.controller.enter(PROJECT_ROOT);
    const root = 'Writing/Stories';
    const file = new TFile(root + '/Drafts/Second.md');
    h.plugin.app.workspace.getActiveFile.mockReturnValue(file);
    h.plugin.app.vault.getAbstractFileByPath.mockReturnValue(new TFolder(root));
    h.plugin.repository.findProjectRoot.mockReturnValue(root);
    await h.controller.handleFileOpen(file);
    expect(h.controller.getProjectRoot()).toBe(root);
    expect(h.activateProjectNavigator).toHaveBeenLastCalledWith(root, file.path);
    expect(h.openNotesLibrary).not.toHaveBeenCalled();
    expect(h.openFile).toHaveBeenCalledTimes(1);
  });

  it('hands an explicitly opened outside file back to Notes', async () => {
    const harness = createHarness();
    await harness.controller.enter(PROJECT_ROOT);
    harness.activateLibrary.mockClear();

    await harness.controller.handleFileOpen(new TFile('Notes/outside.md'));

    expect(harness.controller.getProjectRoot()).toBeNull();
    expect(harness.openNotesLibrary).toHaveBeenCalledWith({ quiet: true, revealActiveFile: undefined });
    expect(harness.activateLibrary).not.toHaveBeenCalled();
    // Exactly one render: openNotesLibrary already finishes with a full
    // navigator refresh, and a second one cost ~300ms and showed as the list
    // relaying itself out right after it had drawn.
    expect(harness.refreshLibraryViews).not.toHaveBeenCalled();
  });

  it('falls back to the Ulixes Library when Notes cannot open', async () => {
    const harness = createHarness({ notesOpen: false });
    await harness.controller.enter(PROJECT_ROOT);
    harness.activateLibrary.mockClear();

    await harness.controller.handleFileOpen(new TFile('Notes/outside.md'));

    expect(harness.openNotesLibrary).toHaveBeenCalledWith({ quiet: true, revealActiveFile: undefined });
    expect(harness.activateLibrary).toHaveBeenCalledOnce();
  });

  it('ignores null file events while the Project view changes focus', async () => {
    const harness = createHarness({ empty: true });

    await expect(harness.controller.enter(PROJECT_ROOT)).resolves.toBe(true);
    await harness.controller.handleFileOpen(null);

    expect(harness.setViewState).toHaveBeenCalledOnce();
    expect(harness.controller.getProjectRoot()).toBe(PROJECT_ROOT);
  });

  it('falls back to the Library when entering a Project fails', async () => {
    const harness = createHarness({ failOpen: true });

    await expect(harness.controller.enter(PROJECT_ROOT)).resolves.toBe(false);

    expect(harness.controller.getProjectRoot()).toBeNull();
    expect(harness.activateLibrary).toHaveBeenCalledOnce();
  });

  it('contains repository failures instead of leaking a rejected transition', async () => {
    const harness = createHarness({ failList: true });

    await expect(harness.controller.enter(PROJECT_ROOT)).resolves.toBe(false);

    expect(harness.controller.getProjectRoot()).toBeNull();
    expect(harness.activateLibrary).toHaveBeenCalledOnce();
  });

  it('lets an outside file cancel a Project while it is entering', async () => {
    const harness = createHarness({ outsideDuringOpen: true });

    await expect(harness.controller.enter(PROJECT_ROOT)).resolves.toBe(false);

    expect(harness.controller.getProjectRoot()).toBeNull();
    expect(harness.openNotesLibrary).toHaveBeenCalledWith({ quiet: true, revealActiveFile: undefined });
  });

  it('does not reopen a Project after its Library view is closed mid-load', async () => {
    const harness = createHarness();
    let releaseSheets!: (value: Array<{ file: TFile; kind: 'draft' }>) => void;
    harness.listSheets.mockImplementationOnce(() => new Promise((resolve) => { releaseSheets = resolve; }));
    const entering = harness.controller.enter(PROJECT_ROOT);
    await vi.waitFor(() => expect(harness.listSheets).toHaveBeenCalledOnce());

    harness.controller.handleWriterViewClosed();
    releaseSheets([{ file: harness.sheet, kind: 'draft' }]);

    await expect(entering).resolves.toBe(false);
    expect(harness.activateProjectNavigator).not.toHaveBeenCalled();
  });

  it('cleans Project state if the Ulixes view is manually closed', async () => {
    const harness = createHarness();
    await harness.controller.enter(PROJECT_ROOT);

    harness.controller.handleWriterViewClosed();

    expect(harness.controller.getProjectRoot()).toBeNull();
  });
});
