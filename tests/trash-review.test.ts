import { afterEach, expect, it, vi } from 'vitest';
import { TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import Plugin from '../src/main';
import { WriterLibraryView } from '../src/views/library-view';
import { NotesRepository } from '../src/notes/notes-repository';
import { DEFAULT_SETTINGS } from '../src/types';
import * as prompts from '../src/modals/prompts';

afterEach(() => vi.restoreAllMocks());

async function setup(prefix = 'Ulixes', saved?: number) {
  const bin = new TFolder(prefix + '/Trash');
  const group = new TFolder(bin.path + '/Drafts');
  const file = new TFile(group.path + '/A.md');
  const base = new TFile(bin.path + '/B.base');
  const asset = new TFile(group.path + '/image.png');
  const notes = new TFolder(prefix + '/Notes');
  const projects = new TFolder(prefix + '/Projects');
  const tree = new Map([bin, group, file, base, asset, notes, projects].map(entry => [entry.path, entry]));
  bin.children.push(group, base);
  group.children.push(file, asset);
  const state = { created: 12, contents: 1, destination: 'local', extra: false };
  const adapter = {
    stat: vi.fn(async () => ({ type: 'folder', ctime: state.created })),
    list: vi.fn(async (path: string) => {
      const children = (tree.get(path) as TFolder).children;
      const files = children.filter(e => e instanceof TFile).map(e => e.path);
      if (state.extra && path === bin.path) files.push(bin.path + '/.unindexed');
      return { files, folders: children.filter(e => e instanceof TFolder).map(e => e.path) };
    }),
    readBinary: vi.fn(async () => Uint8Array.of(state.contents).buffer),
  };
  const remove = vi.fn(async (entry: TFile) => {
    tree.delete(entry.path);
    for (const parent of [bin, group]) parent.children = parent.children.filter(e => e !== entry);
  });
  const app = {
    vault: { adapter, getAbstractFileByPath: (path: string) => tree.get(path) },
    fileManager: { getTrashOption: () => state.destination, trashFile: remove },
    workspace: { getLeavesOfType: () => [], getActiveFile: () => null },
    loadLocalStorage: () => saved ? { path: bin.path, ctime: saved } : null,
    saveLocalStorage: vi.fn(),
  };
  const plugin = new Plugin(app as never, {} as never) as any;
  Object.assign(plugin, {
    settings: { ...structuredClone(DEFAULT_SETTINGS), rootFolder: projects.path, notesFolder: notes.path },
    lock: { isLocked: () => false }, t: (_: string, en: string) => en, closeNativeForDeletion: vi.fn(),
  });
  plugin.notesRepository = new NotesRepository(app as never, () => notes.path, () => projects.path);
  const view = new WriterLibraryView(new WorkspaceLeaf(), plugin) as any;
  Object.assign(view, { app, refresh: vi.fn(), currentSheetRerender: vi.fn(),
    sheetContentRoot: () => ({ querySelectorAll: () => [] }) });
  const ask = vi.spyOn(prompts, 'promptForConfirmation').mockResolvedValue(true);
  await plugin.observeTrash();
  return { view, plugin, app, ask, remove, bin, group, file, base, asset, notes, projects, tree, state };
}

it.each(['Ulixes', 'Ulysses'])('reviews a populated %s bin once per action, including non-sheet entries', async prefix => {
  const { view, ask, app, state, bin, plugin, remove, file, asset, base } = await setup(prefix);
  state.destination = 'none';
  expect(plugin.canEmptyLibraryTrash()).toBe(false);
  await view.emptyNotesTrash();
  expect(ask).toHaveBeenCalledTimes(2);
  const [review, confirm] = ask.mock.calls;
  expect(review[1]).toBe('Review Trash');
  expect(review[2]).toContain('even those not shown in the list');
  expect(review[3]).toBe('Continue');
  expect(review[5]).toBe('primary');
  for (const call of [review, confirm]) {
    expect(call[2]).toContain(bin.path);
    expect(call[2]).toContain('2 documents · 1 attachment or other file · 1 subfolder');
  }
  expect(confirm[3]).toBe('Delete Permanently');
  expect(confirm[2]).toContain('This cannot be undone.');
  expect(remove.mock.calls.map(([f]) => f)).toEqual([file, asset, base]);
  expect(plugin.canEmptyLibraryTrash()).toBe(false);
  expect(app.saveLocalStorage).not.toHaveBeenCalled();
});

it('counts nested attachments but never prompts again for the empty directories left behind', async () => {
  const { view, bin, group, ask, remove, asset } = await setup();
  bin.children = [group];
  group.children = [asset];
  expect(view.notesTrashHasFiles()).toBe(true);
  await view.emptyNotesTrash();
  expect(remove).toHaveBeenCalledExactlyOnceWith(asset);
  expect(bin.children).toEqual([group]);
  expect(view.notesTrashHasFiles()).toBe(false);
  ask.mockClear();
  await view.emptyNotesTrash();
  expect(ask).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledOnce();
});

it('keeps one confirmation when this device has already verified the same directory', async () => {
  const { view, ask, remove } = await setup('Ulixes', 12);
  await view.emptyNotesTrash();
  expect(ask).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0][1]).toBe('Empty Trash?');
  expect(remove).toHaveBeenCalledTimes(3);
});

it.each(['markdown', 'base'])('reviews only the selected %s path on each attempt', async documentType => {
  const { view, ask, remove, file, base, plugin, app } = await setup();
  const target = documentType === 'base' ? base : file;
  const action = () => view.trashLibraryDocument({ file: target, id: 'A', documentType });
  ask.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await action();
  expect(remove).not.toHaveBeenCalled();
  expect(plugin.closeNativeForDeletion).not.toHaveBeenCalled();
  await action();
  expect(ask).toHaveBeenCalledTimes(4);
  for (const call of ask.mock.calls) {
    expect(call[2]).toContain(target.path);
    expect(call[2]).not.toContain('subfolder');
    expect(call[2]).not.toContain('not shown');
  }
  expect(remove).toHaveBeenCalledExactlyOnceWith(target);
  expect(plugin.closeNativeForDeletion).toHaveBeenCalledTimes(documentType === 'base' ? 1 : 0);
  expect(app.saveLocalStorage).not.toHaveBeenCalled();
});

it.each([1, 2])('cancels at step %s without saving trust', async step => {
  const { view, ask, remove, app, plugin } = await setup();
  ask.mockImplementation(async () => ask.mock.calls.length !== step);
  await view.emptyNotesTrash();
  expect(ask).toHaveBeenCalledTimes(step);
  expect(remove).not.toHaveBeenCalled();
  expect(plugin.canEmptyLibraryTrash()).toBe(false);
  expect(app.saveLocalStorage).not.toHaveBeenCalled();
});

for (const step of [1, 2]) {
  it.each(['identity', 'creation', 'lock', 'roots', 'settings', 'binding', 'added', 'unlisted', 'bytes', 'route', 'replace', 'close'])(
    'stops after step ' + step + ' on %s changes', async reason => {
      const { view, plugin, ask, bin, file, tree, remove, state, notes } = await setup();
      ask.mockImplementation(async () => {
        if (ask.mock.calls.length === step) {
          if (reason === 'identity') tree.set(bin.path, new TFolder(bin.path));
          if (reason === 'creation') state.created++;
          if (reason === 'lock') plugin.lockEpoch++;
          if (reason === 'roots') tree.set(notes.path, new TFolder(notes.path));
          if (reason === 'settings') plugin.externalSettingsPending = true;
          if (reason === 'binding') plugin.trashBinding = { path: bin.path, folder: bin };
          if (reason === 'added') bin.children.push(new TFile(bin.path + '/new.md'));
          if (reason === 'unlisted') state.extra = true;
          if (reason === 'bytes') state.contents++;
          if (reason === 'route') state.destination = 'none';
          if (reason === 'replace') tree.set(file.path, new TFile(file.path));
          if (reason === 'close') view.closed = true;
        }
        return true;
      });
      await view.emptyNotesTrash();
      expect(ask).toHaveBeenCalledTimes(step);
      expect(remove).not.toHaveBeenCalled();
    });
}

it.each(['unlisted', 'incomplete', 'unavailable', 'sibling', 'moved', 'stale'])(
  'refuses review with %s evidence', async kind => {
    const { view, ask, app, plugin, tree, state, bin, projects, remove } = await setup();
    if (kind === 'unlisted') state.extra = true;
    if (kind === 'incomplete') tree.delete(projects.path);
    if (kind === 'unavailable') app.vault.adapter.stat.mockRejectedValue(Error('offline'));
    if (kind === 'sibling') {
      const other = new TFile('Ulixes/Notes/Live.md');
      tree.set(other.path, other);
      bin.children.push(other);
    }
    if (kind === 'moved') plugin.trashBinding = { path: bin.path, folder: new TFolder(bin.path) };
    if (kind === 'stale') plugin.verifySettingsCurrent = vi.fn().mockRejectedValue(Error('changed'));
    await view.emptyNotesTrash();
    expect(ask).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

it.each(['cleanup', 'external', 'directory', 'settings'])('rechecks the rest of a batch after %s', async reason => {
  const { view, plugin, tree, base, bin, remove, state } = await setup();
  bin.children.reverse();
  remove.mockImplementationOnce(async entry => {
    expect(entry).toBe(base);
    tree.delete(entry.path);
    bin.children.shift();
    // Obsidian's delete event starts an asynchronous origin preference write.
    plugin.settingsWrites = Promise.resolve().then(() => {
      if (reason === 'external') plugin.externalSettingsPending = true;
      if (reason === 'directory') state.created++;
      if (reason === 'settings') plugin.settings.notesFolder = 'Other';
    });
  });
  await view.emptyNotesTrash();
  expect(remove).toHaveBeenCalledTimes(reason === 'cleanup' ? 3 : 1);
});

it.each(['markdown', 'base'])('refuses a changed single %s even after both confirmations', async documentType => {
  const { view, ask, remove, file, base, tree } = await setup();
  const target = documentType === 'base' ? base : file;
  ask.mockImplementation(async () => {
    if (ask.mock.calls.length === 2) tree.set(target.path, new TFile(target.path));
    return true;
  });
  await view.trashLibraryDocument({ file: target, id: 'A', documentType });
  expect(ask).toHaveBeenCalledTimes(2);
  expect(remove).not.toHaveBeenCalled();
});

it.each([false, true])('rechecks iPhone data.json after both confirmations, disk changed: %s', async changed => {
  const { Platform } = await import('obsidian');
  const original = Platform.isPhone;
  Object.assign(Platform, { isPhone: true });
  try {
    const { view, plugin, app, ask, remove, file, asset, base } = await setup();
    const cached = structuredClone(plugin.settings);
    let disk = JSON.stringify(cached);
    const read = vi.fn(async () => disk);
    plugin.loadData = vi.fn(async () => cached);
    Object.assign(app.vault, { configDir: '.obsidian' });
    Object.assign(app.vault.adapter, { read });
    await plugin.loadSettings();
    ask.mockImplementation(async () => {
      if (ask.mock.calls.length === 2) {
        read.mockClear();
        // A synced replacement may reach disk before Obsidian updates loadData().
        if (changed) disk = JSON.stringify({ ...cached, notesFolder: 'Other/Notes' });
      }
      return true;
    });
    await view.emptyNotesTrash();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledWith('.obsidian/plugins/ulixes/data.json');
    expect(plugin.externalSettingsPending).toBe(changed);
    expect(remove.mock.calls.map(([entry]) => entry)).toEqual(changed ? [] : [file, asset, base]);
  } finally {
    Object.assign(Platform, { isPhone: original });
  }
});
