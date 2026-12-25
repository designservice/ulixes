import { afterEach, describe, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';

import { NotebookNavigatorBridge } from '../src/notebook-navigator';

const DEPENDENCY_TIMEOUT_MS = 1_000;
const STILL_PENDING = Symbol('still-pending');

afterEach(() => vi.useRealTimers());

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

async function outcomeAfterDependencyTimeout<T>(operation: Promise<T>): Promise<T | typeof STILL_PENDING> {
  await vi.advanceTimersByTimeAsync(DEPENDENCY_TIMEOUT_MS);
  return Promise.race([operation, Promise.resolve(STILL_PENDING)]);
}

function createHarness(options: { leaves?: object[] } = {}) {
  const navigatorLeaf = {};
  const reveal = vi.fn(async () => true);
  const navigateToFolder = vi.fn(async () => true);
  const revealLeaf = vi.fn(async () => undefined);
  const api = {
    getVersion: vi.fn(() => '2.0.0'),
    whenReady: vi.fn(async () => undefined),
    metadata: {
      getFolderMeta: vi.fn(() => null),
      setFolderMeta: vi.fn(async () => undefined),
    },
    navigation: { reveal, navigateToFolder },
    menus: {
      registerFileMenu: vi.fn(() => vi.fn()),
      registerFolderMenu: vi.fn(() => vi.fn()),
    },
  };
  const root = new TFolder('');
  const folders = new Map<string, TFolder>([['', root]]);
  const app = {
    plugins: { plugins: { 'notebook-navigator': { api } } },
    vault: {
      getRoot: vi.fn(() => root),
      getAbstractFileByPath: vi.fn((path: string) => folders.get(path) ?? null),
    },
    workspace: {
      getLeavesOfType: vi.fn(() => options.leaves ?? [navigatorLeaf]),
      revealLeaf,
    },
  };
  const bridge = new NotebookNavigatorBridge(app as never, {
    findProjectRoot: vi.fn(() => null),
    enterProject: vi.fn(async () => undefined),
  });

  return { api, bridge, folders, navigateToFolder, navigatorLeaf, reveal, revealLeaf, root };
}

describe('Notebook Navigator foreground behavior', () => {
  it('focuses an existing Navigator leaf when the v2 readiness promise never settles', async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    harness.api.whenReady.mockReturnValue(never());

    const result = harness.bridge.openNotes(null);

    await expect(outcomeAfterDependencyTimeout(result)).resolves.toBe(true);
    expect(harness.navigateToFolder).not.toHaveBeenCalled();
    expect(harness.revealLeaf).toHaveBeenCalledWith(harness.navigatorLeaf);
  });

  it('focuses an existing Navigator leaf when root navigation never settles', async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    harness.navigateToFolder.mockReturnValue(never());

    const result = harness.bridge.openNotes(null);

    await expect(outcomeAfterDependencyTimeout(result)).resolves.toBe(true);
    expect(harness.navigateToFolder).toHaveBeenCalledWith(harness.root);
    expect(harness.revealLeaf).toHaveBeenCalledWith(harness.navigatorLeaf);
  });

  it('stops decorating a project when a metadata write never settles', async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    const project = new TFolder('Writing/Novel');
    harness.folders.set(project.path, project);
    harness.api.metadata.setFolderMeta.mockReturnValue(never());

    const result = harness.bridge.decorateProject(project.path);

    await expect(outcomeAfterDependencyTimeout(result)).resolves.toBe(false);
    expect(harness.api.metadata.setFolderMeta).toHaveBeenCalledTimes(1);
  });

  it('reveals the Navigator sidebar after opening Notes at the active file', async () => {
    const harness = createHarness();
    const file = new TFile('Notes/idea.md');

    await expect(harness.bridge.openNotes(file)).resolves.toBe(true);

    expect(harness.reveal).toHaveBeenCalledWith(file);
    expect(harness.navigateToFolder).not.toHaveBeenCalled();
    expect(harness.revealLeaf).toHaveBeenCalledWith(harness.navigatorLeaf);
  });

  it('opens the configured Notes root instead of exposing Projects', async () => {
    const harness = createHarness();
    const notes = new TFolder('Notes');
    harness.folders.set(notes.path, notes);

    await expect(harness.bridge.openNotes(new TFile('Projects/Novel/Scene.md'), 'Notes')).resolves.toBe(true);

    expect(harness.reveal).not.toHaveBeenCalled();
    expect(harness.navigateToFolder).toHaveBeenCalledWith(notes);
    expect(harness.revealLeaf).toHaveBeenCalledWith(harness.navigatorLeaf);
  });

  it('falls back to the vault root and still brings Navigator forward', async () => {
    const harness = createHarness();
    harness.reveal.mockResolvedValue(false);

    await expect(harness.bridge.openNotes(new TFile('Hidden/idea.md'))).resolves.toBe(true);

    expect(harness.navigateToFolder).toHaveBeenCalledWith(harness.root);
    expect(harness.revealLeaf).toHaveBeenCalledWith(harness.navigatorLeaf);
  });

  it('reports failure when navigation succeeds but no Navigator leaf exists', async () => {
    const harness = createHarness({ leaves: [] });

    await expect(harness.bridge.openNotes()).resolves.toBe(false);

    expect(harness.navigateToFolder).toHaveBeenCalledWith(harness.root);
    expect(harness.revealLeaf).not.toHaveBeenCalled();
  });

  it('keeps navigation and appearance available when optional menu hooks are absent', async () => {
    const harness = createHarness();
    delete (harness.api as { menus?: unknown }).menus;

    await expect(harness.bridge.openNotes()).resolves.toBe(true);
    await expect(harness.bridge.setFolderAppearance(harness.root, { icon: 'folder', color: null })).resolves.toBe(true);
  });

  it('keeps passive file following from stealing sidebar focus', async () => {
    const harness = createHarness();

    await expect(harness.bridge.reveal(new TFile('Notes/idea.md'))).resolves.toBe(true);

    expect(harness.revealLeaf).not.toHaveBeenCalled();
  });

  it('uses Notebook Navigator metadata as the single source for folder appearance', async () => {
    const harness = createHarness();
    const folder = new TFolder('Writing/Novel');
    harness.folders.set(folder.path, folder);
    harness.api.metadata.getFolderMeta.mockReturnValue({ icon: 'feather', color: '#0a84ff' });

    expect(harness.bridge.getFolderAppearance(folder)).toEqual({ icon: 'feather', color: '#0a84ff' });
    await expect(harness.bridge.setFolderAppearance(folder, { icon: 'book-open', color: null })).resolves.toBe(true);

    expect(harness.api.metadata.setFolderMeta).toHaveBeenCalledWith(folder, {
      icon: 'book-open',
      color: null,
    });
  });

  it('resolves vault paths to TFolder before calling the metadata API', async () => {
    const harness = createHarness();
    const folder = new TFolder('Writing/Novel/Chapters');
    harness.folders.set(folder.path, folder);
    harness.api.metadata.getFolderMeta.mockReturnValue({ icon: 'feather', color: null });

    expect(harness.bridge.getFolderAppearance(folder.path)).toEqual({ icon: 'feather', color: null });
    await expect(harness.bridge.setFolderAppearance(folder.path, { icon: 'book-open', color: null })).resolves.toBe(true);

    expect(harness.api.metadata.getFolderMeta).toHaveBeenCalledWith(folder);
    expect(harness.api.metadata.setFolderMeta).toHaveBeenCalledWith(folder, { icon: 'book-open', color: null });
  });

  it('preserves user colors even when they match former defaults', async () => {
    const harness = createHarness();
    const project = new TFolder('Writing/Novel');
    const chapters = new TFolder('Writing/Novel/Chapters');
    harness.folders.set(project.path, project);
    harness.folders.set(chapters.path, chapters);
    harness.api.metadata.getFolderMeta.mockImplementation((folder: TFolder) => {
      if (folder.path === project.path) return { icon: 'feather', color: '#5b5ce2' };
      if (folder.path === chapters.path) return { icon: null, color: '#123456' };
      return null;
    });

    await harness.bridge.decorateProject(project.path);

    expect(harness.api.metadata.setFolderMeta).toHaveBeenCalledTimes(1);
    expect(harness.api.metadata.setFolderMeta).toHaveBeenCalledWith(chapters, { icon: 'notebook-tabs' });
  });

  it('never clears a matching user color on repeated decoration', async () => {
    const harness = createHarness();
    const project = new TFolder('Writing/Novel');
    harness.folders.set(project.path, project);
    harness.api.metadata.getFolderMeta.mockReturnValue({ icon: 'feather', color: '#5b5ce2' });

    await harness.bridge.decorateProject(project.path);

    expect(harness.api.metadata.setFolderMeta).not.toHaveBeenCalledWith(project, { color: null });
  });
});
