import { Platform } from 'obsidian';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Ulixes from '../src/main';

const original = Platform.isPhone;
beforeEach(() => { Object.assign(Platform, {isPhone: true}); });
afterEach(() => { Object.assign(Platform, {isPhone: original}); });

function fixture(initial: string | null) {
  const seen = new Map<string, boolean>();
  const state = { text: initial };
  const read = vi.fn(async () => state.text);
  const exists = vi.fn(async () => state.text !== null);
  const plugin = new Ulixes({
    vault: { configDir: '.test', adapter: {exists, read} },
    saveLocalStorage: (key: string, value: boolean) => seen.set(key,value),
    loadLocalStorage: (key: string) => seen.get(key),
  } as never, {} as never);
  plugin.loadData = vi.fn(async () => {
    try { return JSON.parse(state.text ?? 'null'); } catch { return null; }
  });
  plugin.saveData = vi.fn(async () => undefined);
  return { plugin, state, read, exists };
}

it.each(['', '{', 'null', 'false', '[]', '{"importedThemes":"broken"}'])('rejects incomplete or invalid data %j', async text => {
  const {plugin} = fixture(text);
  await expect(plugin.loadSettings()).rejects.toThrow();
  expect(plugin.saveData).not.toHaveBeenCalled();
});
it('allows a clean first launch and checks the configured directory', async () => {
  const {plugin, exists} = fixture(null);
  await plugin.loadSettings();
  expect(exists).toHaveBeenCalledWith('.test/plugins/ulixes/data.json');
  expect(plugin.saveData).not.toHaveBeenCalled();
});
it('recognises a known configuration that vanished between launches', async () => {
  const {plugin,state} = fixture('{"language":"en"}');
  await plugin.loadSettings();
  state.text = null;
  await expect(plugin.loadSettings()).rejects.toThrow();
});
it('rejects stale host data if the file changed while reading', async () => {
  const {plugin} = fixture('{"language":"en"}');
  plugin.loadData = async () => ({language:'zh-CN'});
  await expect(plugin.loadSettings()).rejects.toThrow();
});
it('blocks saving when a previously valid file becomes unreadable', async () => {
  const {plugin,state} = fixture('{"language":"en"}');
  await plugin.loadSettings();
  state.text = '{';
  await expect(plugin.saveSettings()).rejects.toThrow();
  expect(plugin.saveData).not.toHaveBeenCalled();
});
it('blocks starting with defaults and overwriting settings that arrived later', async () => {
  const {plugin,state} = fixture(null);
  await plugin.loadSettings();
  state.text = '{"language":"zh-CN"}';
  await expect(plugin.saveSettings()).rejects.toThrow();
  expect(plugin.saveData).not.toHaveBeenCalled();
});
it('keeps desktop settings on the host path', async () => {
  Object.assign(Platform, {isPhone: false});
  const {plugin,read,exists} = fixture('{"language":"en"}');
  await plugin.loadSettings();
  expect(read).not.toHaveBeenCalled();
  expect(exists).not.toHaveBeenCalled();
});
