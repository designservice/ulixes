import { expect, it, vi } from 'vitest';
import { MarkdownView, Menu, TFile } from 'obsidian';
import { PROP_ID, PROP_PINNED } from '../src/constants';
import { LibraryShortcuts } from '../src/library-shortcuts';
import Plugin from '../src/main';
import { identifyCopy, type Properties } from '../src/sheet-model';

function device(legacy = false) {
  const file = new TFile('Notes/A.md');
  file.stat = { ctime: 3, mtime: 6, size: 234 };
  const state = { disk: { [PROP_ID]: 'one', tags: ['draft'] } as Properties,
    locked: false, file, fail: false, dirty: false };
  let cache = structuredClone(state.disk);
  let saved = { pins: legacy ? [{path: file.path, id: 'one', created: 3, time: 1}] : [] };
  const patch = vi.fn(async (target: TFile, update: (p: Properties) => void, dates: unknown) => {
    expect(target).toBe(file);
    expect(dates).toEqual({ctime: 3, mtime: 6});
    const copy = structuredClone(state.disk);
    update(copy);
    if (state.fail) throw new Error('read only');
    state.disk = copy;
  });
  const view = Object.assign(new MarkdownView(), {file, getViewData: () => 'unsaved draft'});
  const app = {
    loadLocalStorage: () => structuredClone(saved),
    saveLocalStorage: vi.fn((_key, data) => { saved = structuredClone(data); }),
    vault: {read: vi.fn(async () => 'saved draft'), getAbstractFileByPath: (p: string) => p === file.path ? state.file : null},
    fileManager: {processFrontMatter: patch},
    workspace: {getLeavesOfType: () => state.dirty ? [{view}] : [], getActiveFile: () => file},
    metadataCache: {getFileCache: () => ({frontmatter: cache})},
  };
  const make = () => new LibraryShortcuts(app as never, () => !state.locked, vi.fn());
  const store = make();
  const receive = (props: Properties) => {
    state.disk = structuredClone(props);
    cache = structuredClone(props);
    store.indexChanged(file);
  };
  const plugin = Object.assign(new Plugin(app as never), {shortcuts: store, t: (zh: string) => zh,
    canUseHistory: () => !state.locked, refreshLibraryViews: vi.fn(async () => {})});
  return { state, store, make, receive, patch, app, file, plugin };
}

it('syncs both ways using only sheet properties, even when the index updates late', async () => {
  const mac = device(), phone = device();
  mac.store.remember(mac.file);
  await mac.store.setPin(mac.file, true);
  expect(mac.store.isPinned(mac.file)).toBe(true);
  expect(mac.state.disk).toEqual({[PROP_ID]:'one', tags:['draft'], [PROP_PINNED]:true});
  expect(phone.store.isPinned(phone.file)).toBe(false);
  phone.receive(mac.state.disk);
  expect(phone.make().isPinned(phone.file)).toBe(true);
  expect(phone.store.opened()).toEqual([]);
  await phone.store.setPin(phone.file, false);
  expect(phone.store.isPinned(phone.file)).toBe(false);
  mac.receive(phone.state.disk);
  expect(mac.store.isPinned(mac.file)).toBe(false);
  expect(mac.store.opened()[0]?.file).toBe(mac.file);
  expect(mac.make().isPinned(mac.file)).toBe(false);
});

it('ignores unrelated local pins without offering to write them into sheets', () => {
  const mac = device(true);
  expect(mac.store.isPinned(mac.file)).toBe(false);
  const menu = new Menu();
  mac.plugin.addPinAction(menu, mac.file);
  expect(menu.items.map((i:any) => i.title)).toEqual(['置顶文稿']);
  expect(mac.patch).not.toHaveBeenCalled();
});

it('checks the actual file before writing a pin over a newer unpin or replacement', async () => {
  const { store, state, file } = device(true);
  state.disk[PROP_PINNED] = false;
  await expect(store.setPin(file, true)).rejects.toThrow();
  expect(state.disk[PROP_PINNED]).toBe(false);
  delete state.disk[PROP_PINNED];
  state.disk[PROP_ID] = 'other';
  await expect(store.setPin(file, true)).rejects.toThrow();
  expect(state.disk[PROP_PINNED]).toBeUndefined();
});

it('skips unsaved, locked, missing or changed files and allows retries after write failures', async () => {
  const { store, file, state, patch, make } = device(true);
  state.dirty = true;
  await expect(store.setPin(file, true)).rejects.toThrow();
  state.dirty = false;
  state.locked = true;
  await expect(store.setPin(file, false)).rejects.toThrow();
  state.locked = false;
  state.file = new TFile(file.path);
  await expect(store.setPin(file, false)).rejects.toThrow();
  state.file = file;
  const task = store.setPin(file, false);
  file.stat.size++;
  await expect(task).rejects.toThrow();
  expect(patch).not.toHaveBeenCalled();
  state.fail = true;
  await expect(store.setPin(file, false)).rejects.toThrow();
  expect(make().isPinned(file)).toBe(false);
  state.fail = false;
  const save = store.setPin(file, false);
  await expect(store.setPin(file, false)).rejects.toThrow();
  await save;
  expect(store.isPinned(file)).toBe(false);
  expect(state.disk[PROP_PINNED]).toBe(false);
});

it('allows pins without writer-id and drops the pin when duplicating a sheet', async () => {
  const { store, file, state, receive } = device();
  receive({tags: ['text']});
  await store.setPin(file, true);
  expect(state.disk).toEqual({tags:['text'],[PROP_PINNED]:true});
  const copy = structuredClone(state.disk);
  identifyCopy(copy);
  expect(copy[PROP_PINNED]).toBeUndefined();
  expect(state.disk[PROP_PINNED]).toBe(true);
});

it('honors textual booleans and does not overwrite unrecognized metadata', async () => {
  const { store, file, receive, patch } = device(true);
  for (const value of ['true','false','custom']) {
    receive({[PROP_ID]:'one',[PROP_PINNED]:value});
    expect(store.isPinned(file)).toBe(value === 'true');
  }
  await expect(store.setPin(file, true)).rejects.toThrow();
  expect(patch).not.toHaveBeenCalled();
});

it('routes the command and phone/desktop menu through the same shared status', async () => {
  const d = device();
  const commands = new Map();
  Object.assign(d.plugin, {addCommand: (cmd: any) => commands.set(cmd.id, cmd)});
  d.plugin['registerCommands']();
  const toggle = commands.get('toggle-sheet-pin').checkCallback;
  expect(toggle(true)).toBe(true);
  expect(d.patch).not.toHaveBeenCalled();
  toggle(false);
  await vi.waitFor(() => expect(d.state.disk[PROP_PINNED]).toBe(true));
  const menu = new Menu();
  d.plugin.addPinAction(menu, d.file);
  expect(menu.items).toHaveLength(1);
  expect((menu.items[0] as any).title).toBe('取消置顶');
  await (menu.items[0] as any).clickHandler();
  expect(d.state.disk[PROP_PINNED]).toBe(false);
  await vi.waitFor(() => expect(d.plugin.refreshLibraryViews).toHaveBeenCalledTimes(2));
});

it('retires the direct jump command while keeping visits and pins independent', async () => {
  const d = device();
  const commands = new Map();
  Object.assign(d.plugin, {addCommand: (cmd: any) => commands.set(cmd.id, cmd)});
  d.store.remember(d.file);
  d.plugin['registerCommands']();
  expect(commands.has('continue-writing')).toBe(false);
  expect(commands.has('clear-recent-sheets')).toBe(true);
  d.store.clearRecent();
  await d.store.setPin(d.file, true);
  expect(d.store.opened()).toEqual([]);
  d.store.remember(d.file);
  expect(d.store.opened()[0]?.file).toBe(d.file);
  d.store.clearRecent();
  expect(d.store.isPinned(d.file)).toBe(true);
});
