import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TFile, TFolder, WorkspaceLeaf } from 'obsidian';

vi.mock('../src/modals/prompts', () => ({
  promptForConfirmation: vi.fn(async () => true),
}));

import { promptForConfirmation } from '../src/modals/prompts';
import { WriterLibraryView } from '../src/views/library-view';
import type { GroupRecord, LibraryDocumentRecord } from '../src/types';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');

function sourceBetween(start: string, end: string): string {
  const startIndex = librarySource.indexOf(start);
  const endIndex = librarySource.indexOf(end, startIndex + start.length);
  expect(startIndex, `missing source boundary: ${start}`).toBeGreaterThanOrEqual(0);
  expect(endIndex, `missing source boundary: ${end}`).toBeGreaterThan(startIndex);
  return librarySource.slice(startIndex, endIndex);
}

type PrivateLibraryView = WriterLibraryView & {
  activeSheetPath: string | null;
  searchTerm: string;
  currentVisibleDocuments: LibraryDocumentRecord[];
  currentSheetRerender: (() => void) | null;
  rerenderCurrentSheets(): void;
  openVisibleDocument(file: TFile): void;
  commitStagedRender(staging: HTMLElement, token: number): void;
  commitLocalSheetRender(container: HTMLElement, staging: HTMLElement): void;
  renderSearchAndFilters(container: HTMLElement, onChange: () => void): void;
  trashLibraryDocument(document: LibraryDocumentRecord): Promise<void>;
  emptyNotesTrash(): Promise<void>;
  trashExternalFolder(group: GroupRecord): Promise<void>;
};

function plugin(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    canEmptyLibraryTrash: () => true,
    projectMode: { isActive: () => false },
    repository: { listProjects: vi.fn(async () => []) },
    notesRepository: { listExternalRoots: () => [], trashPath: 'Notes/Trash' },
    closeNativeForDeletion: vi.fn(async () => undefined),
    settings: { notesFolder: 'Notes', rootFolder: 'Projects', showMaterialsInLibrary: true },
    // A row tap pushes the phone to the manuscript before it opens the file.
    showManuscriptOnPhone: vi.fn(),
    t: (_chinese: string, english: string) => english,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('0.7.3 library rendering regressions', () => {
  it('builds Notes off-screen without a duplicate identity header and keeps Projects in the library', () => {
    const render = sourceBetween(
      '  private async render(projects: ProjectRecord[], token: number): Promise<void>',
      '  private commitStagedRender',
    );
    const notesLibrary = sourceBetween(
      '  private async renderNotesLibrary',
      '  private renderNotesGroups',
    );
    const notesGroups = sourceBetween(
      '  private renderNotesGroups',
      '  private renderNoteTree',
    );

    expect(render).toContain("const staging = createDetachedEl(this.owner, 'div')");
    expect(render).toContain('this.commitStagedRender(staging, token');
    /* The body classes that decide this pane's geometry ride along with the
       swap; flipping them before the await restyled the navigator that was
       still mounted for the whole render. */
    expect(render).not.toContain("document.body.addClass('manuscript-studio-notes-mode')");
    expect(render).not.toContain("document.body.removeClass('manuscript-studio-notes-mode')");
    expect(render).not.toContain('this.contentEl.empty()');
    expect(librarySource).not.toContain('renderNotesHeader');
    expect(notesLibrary).not.toContain('renderProjectHeader');
    expect(notesLibrary).not.toContain('ms-library-header');
    expect(notesLibrary).toContain('projects');
    expect(notesGroups).toMatch(/['"]Projects['"]/);
    expect(notesGroups).toContain('projectMode.enter');
  });

  it('keeps one durable bidirectional collapse control in the bottom workspace corner', () => {
    const noteSheets = sourceBetween('  private renderNoteSheets(', '  private rerenderNoteSheets');
    const projectSheets = sourceBetween('  private renderSheets(', '  private rerenderProjectSheets');
    const structureToggle = sourceBetween('  private structureToggleButton(', '  private updateStructureToggleButton');
    const structureCorner = sourceBetween('  private renderStructureCornerToggle(', '  private updateStructureToggleButton');

    expect(noteSheets).not.toContain('headingTitle.append(this.structureToggleButton())');
    expect(projectSheets).not.toContain('headingTitle.append(this.structureToggleButton())');
    expect(structureCorner).toContain("toggle.addClass('ms-structure-corner-toggle')");
    expect(structureToggle).toContain('this.setStructureCollapsed(!this.structureCollapsed');
  });

  it('loads Projects for the main library even when Project mode is inactive', async () => {
    const listProjects = vi.fn(async () => [{ rootPath: 'Projects/Novel' }]);
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({
      repository: { listProjects },
    }) as never);
    const render = vi.spyOn(view as never, 'render').mockResolvedValue(undefined);

    await view.refresh();

    expect(listProjects).toHaveBeenCalledOnce();
    expect(render).toHaveBeenCalledWith([{ rootPath: 'Projects/Novel' }], 1);
  });

  it('atomically swaps a staged navigator without emptying the mounted UI first', () => {
    const replaceChildren = vi.fn();
    const empty = vi.fn();
    const contentEl = {
      empty,
      querySelector: vi.fn(() => null),
      replaceChildren,
    };
    const nextTree = { id: 'next-tree' };
    const staging = { childNodes: [nextTree], querySelector: vi.fn(() => null) };
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as PrivateLibraryView;
    Object.defineProperty(view, 'contentEl', { value: contentEl });
    vi.stubGlobal('window', {
      requestAnimationFrame(callback: () => void) {
        callback();
        return 1;
      },
    });

    view.commitStagedRender(staging as never, 0);

    expect(empty).not.toHaveBeenCalled();
    expect(replaceChildren).toHaveBeenCalledOnce();
    expect(replaceChildren).toHaveBeenCalledWith(nextTree);
  });

  it('does not carry middle-column scroll into a different group with the same active file', () => {
    let swapped = false;
    const currentGroups = { scrollTop: 14 };
    const currentSheets = { scrollTop: 93, dataset: { msListKey: 'notes:Folder A::all:0' } };
    const nextGroups = { scrollTop: 0 };
    const nextSheets = { scrollTop: 0, dataset: { msListKey: 'notes:Folder B::all:0' } };
    const contentEl = {
      querySelector: vi.fn((selector: string) => {
        if (selector === '.ms-groups') return swapped ? nextGroups : currentGroups;
        if (selector === '.ms-sheets') return swapped ? nextSheets : currentSheets;
        if (selector === '.ms-document-row.is-active') return { dataset: { sheetPath: 'Notes/Old.md' } };
        return null;
      }),
      replaceChildren: vi.fn(() => { swapped = true; }),
    };
    const staging = {
      childNodes: [{}],
      querySelector: vi.fn((selector: string) => selector === '.ms-sheets' ? nextSheets : null),
    };
    vi.stubGlobal('window', {
      requestAnimationFrame(callback: () => void) {
        callback();
        return 1;
      },
    });
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as PrivateLibraryView;
    Object.defineProperty(view, 'contentEl', { value: contentEl });
    view.activeSheetPath = 'Notes/Old.md';

    view.commitStagedRender(staging as never, 0);

    expect(nextGroups.scrollTop).toBe(14);
    expect(nextSheets.scrollTop).toBe(0);
  });

  it('follows a visible Notes document by changing row state without a repository refresh', async () => {
    const first = row('Notes/Inbox/First.md');
    const second = row('Notes/Inbox/Second.canvas');
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as PrivateLibraryView;
    Object.defineProperty(view, 'contentEl', {
      value: { querySelectorAll: vi.fn(() => [first, second]) },
    });
    view.searchTerm = 'unfinished query';
    const refresh = vi.spyOn(view, 'refresh').mockResolvedValue(undefined);

    await view.followNote(new TFile('Notes/Inbox/Second.canvas'));

    expect(refresh).not.toHaveBeenCalled();
    expect(view.searchTerm).toBe('unfinished query');
    expect(first.toggleClass).toHaveBeenCalledWith('is-active', false);
    expect(second.toggleClass).toHaveBeenCalledWith('is-active', true);
    expect(second.setAttribute).toHaveBeenCalledWith('aria-current', 'page');
    expect(second.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('follows a visible Project document locally when it belongs to the open Project', async () => {
    const first = row('Projects/Novel/Chapters/First.md');
    const second = row('Projects/Novel/Chapters/Second.base');
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as PrivateLibraryView & {
      selectedProjectRoot: string | null;
    };
    Object.defineProperty(view, 'contentEl', {
      value: { querySelectorAll: vi.fn(() => [first, second]) },
    });
    view.selectedProjectRoot = 'Projects/Novel';
    const refresh = vi.spyOn(view, 'refresh').mockResolvedValue(undefined);

    await view.followProjectFile('Projects/Novel', new TFile('Projects/Novel/Chapters/Second.base'));

    expect(refresh).not.toHaveBeenCalled();
    expect(second.toggleClass).toHaveBeenCalledWith('is-active', true);
    expect(second.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('moves the visible selection before the editor finishes opening the clicked sheet', () => {
    const first = row('Notes/Inbox/First.md');
    const second = row('Notes/Inbox/Second.md');
    const openFile = vi.fn(async () => undefined);
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({ openFile }) as never) as PrivateLibraryView;
    Object.defineProperty(view, 'contentEl', {
      value: { querySelectorAll: vi.fn(() => [first, second]) },
    });
    view.activeSheetPath = 'Notes/Inbox/First.md';

    view.openVisibleDocument(new TFile('Notes/Inbox/Second.md'));

    expect(view.activeSheetPath).toBe('Notes/Inbox/Second.md');
    expect(first.toggleClass).toHaveBeenCalledWith('is-active', false);
    expect(second.toggleClass).toHaveBeenCalledWith('is-active', true);
    expect(second.setAttribute).toHaveBeenCalledWith('aria-current', 'page');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({
      path: 'Notes/Inbox/Second.md',
    }));
  });

  it('debounces search into the supplied local rerender callback instead of refreshing the library', () => {
    let timeoutCallback: (() => void) | null = null;
    const inputListeners = new Map<string, () => void>();
    const input = {
      value: '',
      isConnected: true,
      addEventListener: vi.fn((event: string, callback: () => void) => inputListeners.set(event, callback)),
      focus: vi.fn(),
      setSelectionRange: vi.fn(),
    };
    const scopeButton = {
      createSpan: vi.fn(() => ({})),
      addEventListener: vi.fn(),
    };
    const searchWrap = {
      createEl: vi.fn((tag: string) => tag === 'button' ? scopeButton : input),
    };
    const controls = {
      createDiv: vi.fn(() => searchWrap),
      createEl: vi.fn(() => input),
    };
    const container = { createDiv: vi.fn(() => controls) };
    vi.stubGlobal('window', {
      setTimeout(callback: () => void) {
        timeoutCallback = callback;
        return 7;
      },
      clearTimeout: vi.fn(),
      requestAnimationFrame: vi.fn(),
    });
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as PrivateLibraryView;
    const refresh = vi.spyOn(view, 'refresh').mockResolvedValue(undefined);
    const rerender = vi.fn();

    view.renderSearchAndFilters(container as never, rerender);
    input.value = 'canvas';
    inputListeners.get('input')?.();

    expect(rerender).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(timeoutCallback).not.toBeNull();
    (timeoutCallback as unknown as () => void)();
    expect(rerender).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(view.searchTerm).toBe('canvas');
  });

  it('keeps the mounted search controls while replacing only search results', () => {
    const currentHeading = { replaceWith: vi.fn() };
    const toolbarAction = {};
    const nextActions = {
      querySelectorAll: vi.fn(() => [toolbarAction]),
    };
    const nextHeading = {
      after: vi.fn(),
      querySelector: vi.fn(() => nextActions),
    };
    const currentControls = { remove: vi.fn() };
    const nextControls = {};
    const currentList = { replaceWith: vi.fn() };
    const nextList = { after: vi.fn() };
    const currentSection = {
      dataset: { msListKey: 'notes:Inbox:canvas:all:0' },
      querySelector: vi.fn((selector: string) => ({
        ':scope > .ms-section-heading': currentHeading,
        ':scope > .ms-library-controls': currentControls,
        ':scope > .ms-sheet-list': currentList,
        ':scope > .ms-sheet-pagination': null,
      })[selector] ?? null),
    };
    const nextSection = {
      dataset: { msListKey: 'notes:Inbox:canvas:all:0' },
      querySelector: vi.fn((selector: string) => ({
        ':scope > .ms-section-heading': nextHeading,
        ':scope > .ms-library-controls': nextControls,
        ':scope > .ms-sheet-list': nextList,
        ':scope > .ms-sheet-pagination': null,
      })[selector] ?? null),
    };
    const toolbar = { replaceChildren: vi.fn() };
    const mountedColumn = {
      querySelector: vi.fn(() => toolbar),
    };
    const container = {
      querySelector: vi.fn(() => currentSection),
      replaceChildren: vi.fn(),
      closest: vi.fn(() => mountedColumn),
    };
    const staging = { querySelector: vi.fn(() => nextSection) };
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as PrivateLibraryView;

    view.commitLocalSheetRender(container as never, staging as never);

    expect(container.replaceChildren).not.toHaveBeenCalled();
    expect(currentHeading.replaceWith).toHaveBeenCalledWith(nextHeading);
    expect(currentControls.remove).not.toHaveBeenCalled();
    expect(currentList.replaceWith).toHaveBeenCalledWith(nextList);
    expect(nextHeading.after).not.toHaveBeenCalledWith(nextControls);
    expect(nextActions.querySelectorAll)
      .toHaveBeenCalledWith(':scope > .ms-sheet-toolbar-action');
    expect(toolbar.replaceChildren).toHaveBeenCalledWith(toolbarAction);
  });

  it('routes staged search controls through the latest visible sheet rerender', () => {
    const noteSheets = sourceBetween('  private renderNoteSheets(', '  private rerenderNoteSheets');
    const projectSheets = sourceBetween('  private renderSheets(', '  private rerenderProjectSheets');
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin() as never) as PrivateLibraryView;
    const detachedRerender = vi.fn();
    const visibleRerender = vi.fn();

    view.currentSheetRerender = detachedRerender;
    view.currentSheetRerender = visibleRerender;
    view.rerenderCurrentSheets();

    expect(detachedRerender).not.toHaveBeenCalled();
    expect(visibleRerender).toHaveBeenCalledOnce();
    expect(noteSheets).toContain('this.rerenderCurrentSheets()');
    expect(noteSheets.match(/this\.rerenderNoteSheets\(container, sourceDocuments\)/g)).toHaveLength(1);
    expect(projectSheets).toContain('this.rerenderCurrentSheets()');
    expect(projectSheets.match(/this\.rerenderProjectSheets\(container, sourceDocuments, project\)/g))
      .toHaveLength(1);
  });
});

describe('0.7.3 native document deletion regression', () => {
  it('keeps empty Notes Trash directories out of native recursive deletion', async () => {
    const trash = new TFolder('Ulysses/Trash');
    const nested = new TFolder('Ulysses/Trash/Old drafts');
    nested.parent = trash;
    trash.children.push(nested);
    const trashFile = vi.fn(async () => undefined);
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({
      settings: {notesFolder:'Ulysses/Notes', rootFolder:'Ulysses/Projects'},
      notesRepository: { trashPath: trash.path, listExternalRoots: () => [] },
    }) as never) as PrivateLibraryView;
    Object.defineProperty(view, 'app', {
      value: {
        vault: { getAbstractFileByPath: (candidate: string) => candidate === trash.path ? trash : candidate === nested.path ? nested : null },
        fileManager: { getTrashOption: () => 'local', trashFile },
      },
    });
    vi.spyOn(view, 'refresh').mockResolvedValue(undefined);

    await view.emptyNotesTrash();

    expect(trashFile).not.toHaveBeenCalled();
    expect(nested.children).toHaveLength(0);
  });

  it('does not recursively trash an empty external root', async () => {
    const folder = new TFolder('External Notes');
    const trashFile = vi.fn(async () => undefined);
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({notesRepository:{externalRootFor:()=>folder}}) as never) as PrivateLibraryView;
    Object.defineProperty(view, 'app', {
      value: {
        vault: { getAbstractFileByPath: (candidate: string) => candidate === folder.path ? folder : null },
        fileManager: { getTrashOption: () => 'local', trashFile },
      },
    });
    vi.spyOn(view, 'refresh').mockResolvedValue(undefined);

    await view.trashExternalFolder({
      name: folder.name,
      path: folder.path,
      depth: 0,
      projectRoot: folder.path,
    });

    expect(trashFile).not.toHaveBeenCalled();
    expect(folder.children).toHaveLength(0);
  });

  it('never sends a live Inbox file directly to Obsidian trash', async () => {
    const trashFile = vi.fn();
    const closeNativeForDeletion = vi.fn();
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({ closeNativeForDeletion }) as never) as PrivateLibraryView;
    Object.defineProperty(view, 'app', { value: { fileManager: { getTrashOption: () => 'local', trashFile } } });
    await view.trashLibraryDocument(nativeRecord('Notes/Inbox/Story.canvas'));
    expect(promptForConfirmation).not.toHaveBeenCalled();
    expect(closeNativeForDeletion).not.toHaveBeenCalled();
    expect(trashFile).not.toHaveBeenCalled();
  });

  it.each(['canvas', 'base'] as const)(
    'keeps the original %s path when Obsidian mutates TFile.path during trashing',
    async (documentType) => {
      const nativeFile = new TFile(`Notes/Trash/Story.${documentType}`);
      const fallback = new TFile('Notes/Trash/Next.md');
      const nativeRow = removableRow(nativeFile.path);
      const fallbackRow = removableRow(fallback.path);
      const rows = [nativeRow, fallbackRow];
      const countLabel = {
        dataset: { msSheetName: 'Trash' },
        setAttribute: vi.fn(),
        setText: vi.fn(),
      };
      const contentEl = {
        querySelectorAll: vi.fn((selector: string) => (
          selector === '.ms-document-row' ? rows.filter((candidate) => !candidate.removed) : []
        )),
        querySelector: vi.fn((selector: string) => (
          selector === '[data-ms-sheet-count]' ? countLabel : null
        )),
      };
      const openFile = vi.fn(async () => undefined);
      const app = {
        fileManager: {
        getTrashOption: () => 'local',
          trashFile: vi.fn(async (file: TFile) => {
            file.path = `.trash/Story.${documentType}`;
          }),
        },
        workspace: { getActiveFile: () => nativeFile },
        vault: { readBinary: async () => new ArrayBuffer(0), getAbstractFileByPath: (path: string) => path === fallback.path ? fallback : path === nativeFile.path ? nativeFile : null },
      };
      const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({ openFile }) as never) as PrivateLibraryView;
      Object.defineProperty(view, 'contentEl', { value: contentEl });
      Object.defineProperty(view, 'app', { value: app });
      view.activeSheetPath = `Notes/Trash/Story.${documentType}`;
      const document: LibraryDocumentRecord = {
        id: `story-${documentType}`,
        title: 'Story',
        excerpt: '',
        file: nativeFile,
        groupPath: 'Notes/Trash',
        documentType,
        order: 0,
        words: 0,
        sheet: null,
      };

      await view.trashLibraryDocument(document);

      expect(app.fileManager.trashFile).toHaveBeenCalledWith(nativeFile);
      expect(nativeFile.path).toBe(`.trash/Story.${documentType}`);
      expect(nativeRow.remove).toHaveBeenCalledOnce();
      expect(view.activeSheetPath).toBeNull();
      expect(openFile).toHaveBeenCalledWith(fallback, undefined, 'preview');
      expect(countLabel.setText).toHaveBeenCalledWith('Trash');
      expect(countLabel.dataset.msSheetCount).toBe('1');
      expect(countLabel.setAttribute).toHaveBeenCalledWith('aria-label', 'Trash · 1');
    },
  );

  it('does not roll back a successful trash when fallback navigation fails', async () => {
    const nativeFile = new TFile('Notes/Trash/Story.canvas');
    const fallback = new TFile('Notes/Trash/Next.md');
    const nativeRow = removableRow(nativeFile.path);
    const fallbackRow = removableRow(fallback.path);
    const rows = [nativeRow, fallbackRow];
    const openFile = vi.fn(async () => { throw new Error('view unavailable'); });
    const app = {
      fileManager: {
        getTrashOption: () => 'local',
        trashFile: vi.fn(async (file: TFile) => { file.path = '.trash/Story.canvas'; }),
      },
      workspace: { getActiveFile: () => nativeFile },
      vault: { readBinary: async () => new ArrayBuffer(0), getAbstractFileByPath: (path: string) => path === fallback.path ? fallback : path === nativeFile.path ? nativeFile : null },
    };
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({ openFile }) as never) as PrivateLibraryView;
    Object.defineProperty(view, 'contentEl', {
      value: {
        querySelectorAll: vi.fn((selector: string) => (
          selector === '.ms-document-row' ? rows.filter((candidate) => !candidate.removed) : []
        )),
        querySelector: vi.fn(() => null),
      },
    });
    Object.defineProperty(view, 'app', { value: app });
    view.activeSheetPath = nativeFile.path;

    await view.trashLibraryDocument({ ...nativeRecord(nativeFile.path), file: nativeFile });

    expect(nativeRow.remove).toHaveBeenCalledOnce();
    expect(nativeRow.removeClass).not.toHaveBeenCalledWith('is-pending');
    expect(view.activeSheetPath).toBeNull();
  });

  it('uses the full filtered model for fallback and rerenders across page boundaries', async () => {
    const records = Array.from({ length: 201 }, (_, index) => nativeRecord(`Notes/Trash/${index + 1}.canvas`));
    const document = records[200];
    const fallback = records[199].file;
    const row = removableRow(document.file.path);
    const rerender = vi.fn();
    const openFile = vi.fn(async () => undefined);
    const app = {
      fileManager: {
        getTrashOption: () => 'local',
        trashFile: vi.fn(async (file: TFile) => { file.path = '.trash/201.canvas'; }),
      },
      workspace: { getActiveFile: () => document.file },
      vault: { readBinary: async () => new ArrayBuffer(0), getAbstractFileByPath: (path: string) => path === fallback.path ? fallback : path === document.file.path ? document.file : null },
    };
    const view = new WriterLibraryView(new WorkspaceLeaf(), plugin({ openFile }) as never) as PrivateLibraryView;
    Object.defineProperty(view, 'contentEl', {
      value: {
        querySelectorAll: vi.fn((selector: string) => selector === '.ms-document-row' ? [row] : []),
        querySelector: vi.fn(() => null),
      },
    });
    Object.defineProperty(view, 'app', { value: app });
    view.activeSheetPath = document.file.path;
    view.currentVisibleDocuments = records;
    view.currentSheetRerender = rerender;

    await view.trashLibraryDocument(document);

    expect(rerender).toHaveBeenCalledOnce();
    expect(openFile).toHaveBeenCalledWith(fallback, undefined, 'preview');
  });
});

function row(path: string) {
  return {
    dataset: { sheetPath: path },
    toggleClass: vi.fn(),
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    scrollIntoView: vi.fn(),
  };
}

function removableRow(path: string) {
  const result = {
    dataset: { sheetPath: path },
    removed: false,
    addClass: vi.fn(),
    removeClass: vi.fn(),
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    remove: vi.fn(() => { result.removed = true; }),
  };
  return result;
}

function nativeRecord(path: string): LibraryDocumentRecord {
  const file = new TFile(path);
  return {
    id: path,
    title: file.basename,
    excerpt: '',
    file,
    groupPath: 'Notes/Inbox',
    documentType: 'canvas',
    order: 0,
    words: 0,
    sheet: null,
  };
}
