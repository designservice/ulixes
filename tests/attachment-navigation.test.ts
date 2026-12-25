import { getActiveViewOfType } from './mocks/obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileView, MockElement, Platform, TFile, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { VIEW_TYPE_WRITER_LIBRARY, VIEW_TYPE_WRITER_SHEET_LIST } from '../src/constants';
import { ProjectModeController } from '../src/project-mode';
import { WriterLibraryView } from '../src/views/library-view';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function setup(project = true) {
  const root = 'Projects/Book';
  const source = new TFile((project ? root : 'Notes') + '/Chapters/A.md');
  const events: Record<string, (...args: any[]) => void> = {};
  const register = (key: string, cb: (...args: any[]) => void) => { events[key] = cb; };
  const leaf = { view: new FileView() };
  const list = { view: {}, parent: {} };
  const lib = new WriterLibraryView(new WorkspaceLeaf(), {} as any);
  Object.assign(lib, { activeSheetPath: source.path, selectedGroupPath: 'Chapters', refresh: vi.fn(), followNote: vi.fn() });
  const library = { view: lib };
  const leaves: Record<string, unknown[]> = {
    [VIEW_TYPE_WRITER_LIBRARY]: [library], [VIEW_TYPE_WRITER_SHEET_LIST]: [list],
  };
  const workspace = {
    on: register, getActiveViewOfType, activeLeaf: leaf, getActiveFile: () => leaf.view.file,
    rightSplit: { collapsed: true }, getLeavesOfType: (type: string) => leaves[type] ?? [],
    iterateAllLeaves: (fn: any) => fn(leaf), revealLeaf: vi.fn(),
  };
  const plugin = new Plugin({
    workspace, metadataCache: { on: register, getFileCache: () => null },
    vault: { on: register, getAbstractFileByPath: (path: string) => path === source.path ? source : null },
  } as never) as any;
  const mode = new ProjectModeController(plugin);
  if (project) Object.assign(mode, { activeProjectRoot: root });
  Object.assign(plugin, {
    settings: { notesFolder: 'Notes' },
    projectMode: mode, notebookNavigator: { reveal: vi.fn() }, notesRepository: { invalidateNote: vi.fn(), listExternalRoots: () => [] },
    repository: { invalidateSheet: vi.fn(), rootPath: 'Projects', findProjectRoot: (f: TFile) => f?.path.startsWith(root + '/') ? root : null },
    updateStatusBar: vi.fn(), exitFocusModeOutsideWriting: vi.fn(), exitFocusMode: vi.fn(), scheduleWritingLeafClassSync: vi.fn(),
    openNotesLibrary: vi.fn(async () => true), followProjectFile: vi.fn(), openFile: vi.fn(), t: (zh: string) => zh,
  });
  const sync = plugin.syncWritingLeafClasses.bind(plugin);
  plugin.syncWritingLeafClasses = vi.fn();
  plugin.registerWorkspaceEvents();
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout, requestAnimationFrame: (fn: any) => fn() });
  const emit = (f: TFile | null) => { leaf.view.file = f; events['file-open']!(f); };
  return { source, mode, plugin, events, sync, leaf, lib, list, leaves, workspace, emit };
}

describe('attachments are previews, not sheet navigation', () => {
  it.each(['Resources/paper.pdf', 'Projects/Book/_assets/cover.png', 'Other/sample.mp3', 'Notes/Film.MP4'])(
    'keeps the manuscript and its group while previewing %s', async path => {
      const { plugin, mode, events, source, emit, lib } = setup();
      emit(source);
      plugin.followProjectFile.mockClear();
      emit(null);
      emit(new TFile(path));
      events['active-leaf-change']!(null);
      events.modify!(source);
      expect(plugin.repository.invalidateSheet).toHaveBeenCalledWith(source.path);
      await vi.advanceTimersByTimeAsync(1300);
      expect(mode.getProjectRoot()).toBe('Projects/Book');
      expect(plugin.openNotesLibrary).not.toHaveBeenCalled();
      expect(plugin.followProjectFile).not.toHaveBeenCalled();
      expect(lib.refresh).toHaveBeenCalledWith(undefined, undefined);
    });
  it('does not enter another project or reveal a media file in Notebook Navigator', async () => {
    const { emit, mode, plugin, lib } = setup(false);
    const enter = vi.spyOn(mode, 'enter').mockResolvedValue(true);
    emit(new TFile('Projects/Book/_assets/picture.jpg'));
    emit(new TFile('Notes/Audio/recording.m4a'));
    await plugin.fileFollowQueue;
    expect(enter).not.toHaveBeenCalled();
    expect(plugin.notebookNavigator.reveal).not.toHaveBeenCalled();
    expect(lib.followNote).not.toHaveBeenCalled();
  });
  it('keeps the desktop frame, mounts a single return action, and opens the original sheet', async () => {
    const { emit, plugin, source, sync, leaf } = setup();
    emit(source);
    emit(new TFile('Resources/1.pdf'));
    emit(new TFile('Resources/2.png'));
    const body = new MockElement();
    vi.stubGlobal('document', { body });
    const host = leaf.view.containerEl;
    host.createDiv({ cls: 'view-header' });
    sync();
    sync();
    expect(body.hasClass('manuscript-studio-document-active')).toBe(true);
    const action = host.querySelector('.ms-return-to-sheet');
    expect(action).toBeTruthy();
    action!.trigger('click');
    await vi.advanceTimersByTimeAsync(1);
    expect(plugin.openFile).toHaveBeenCalledExactlyOnceWith(source);
    expect(host.querySelector('.ms-writing-tracker')).toBeNull();
  });
  it('rebuilds a missing list without passing the PDF into the folder selection', async () => {
    const { source, emit, leaves, plugin, lib } = setup();
    const previous = Platform.isPhone;
    try {
      Platform.isPhone = false;
      emit(source);
      leaves[VIEW_TYPE_WRITER_SHEET_LIST] = [];
      plugin.activateSheetList = vi.fn(async () => ({}));
      emit(new TFile('Resources/paper.pdf'));
      await vi.advanceTimersByTimeAsync(100);
      expect(plugin.activateSheetList).toHaveBeenCalledOnce();
      expect(lib.refresh).toHaveBeenCalledWith(undefined, undefined);
    } finally { Platform.isPhone = previous; }
  });
  it('repairs a covered list without closing the attachment tab', async () => {
    const { leaf, list, lib, workspace, source, emit } = setup();
    Object.assign(leaf, { parent: list.parent, detach: vi.fn() });
    const detach = vi.fn();
    Object.assign(list, { detach });
    const setViewState = vi.fn(async () => undefined);
    const split = vi.fn(() => ({ setViewState }));
    Object.assign(workspace, { createLeafBySplit: split });
    emit(source);
    emit(new TFile('Resources/image.jpg'));
    await vi.advanceTimersByTimeAsync(50);
    expect(split).toHaveBeenCalledWith(leaf, 'vertical', true);
    expect(setViewState).toHaveBeenCalledWith({ type: VIEW_TYPE_WRITER_SHEET_LIST, active: false });
    expect(detach).toHaveBeenCalledOnce();
    expect((leaf as any).detach).not.toHaveBeenCalled();
    expect(lib.refresh).toHaveBeenCalledWith(undefined, undefined);
  });
  it('coalesces list-close and file-open repairs and leaves the phone drawer alone', async () => {
    const { leaves, plugin, emit, source } = setup();
    const previous = Platform.isPhone;
    try {
      emit(source);
      leaves[VIEW_TYPE_WRITER_SHEET_LIST] = [];
      plugin.activateSheetList = vi.fn(async () => {
        leaves[VIEW_TYPE_WRITER_SHEET_LIST] = [{ view: {} }];
      });
      Platform.isPhone = true;
      emit(new TFile('Other/sound.mp3'));
      expect(plugin.activateSheetList).not.toHaveBeenCalled();
      Platform.isPhone = false;
      plugin.handleSheetListViewClosed({});
      emit(new TFile('Other/picture.png'));
      await vi.advanceTimersByTimeAsync(50);
      expect(plugin.activateSheetList).toHaveBeenCalledOnce();
    } finally { Platform.isPhone = previous; }
  });
  it('still exits a project for an actual Notes document', async () => {
    const { mode, emit } = setup();
    emit(new TFile('Notes/Essay.md'));
    expect(mode.isActive()).toBe(false);
  });
});
