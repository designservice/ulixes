import { afterEach, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { DeviceHistoryStore } from '../src/sheet-history';
import { VIEW_TYPE_WRITER_SHEET_LIST } from '../src/constants';
import { FILTER_DIRECTORY } from '../src/filter-store';
import { localKey, selectStorageProfile, refreshLegacyLibraryTitle } from '../src/storage-profile';

afterEach(() => { selectStorageProfile(false); vi.unstubAllGlobals(); });

it.each([true, false])('keeps the vault history pointer and database paired (legacy %s)', async legacy => {
  selectStorageProfile(legacy);
  const id = legacy ? 'odyssey-writer' : 'ulixes';
  const app = {
    loadLocalStorage: vi.fn((k: string) => k === id + ':history-id-v1' ? 'existing' : null),
    saveLocalStorage: vi.fn(),
  };
  const open = vi.fn(() => { throw new Error('stop before touching storage'); });
  vi.stubGlobal('indexedDB', { open });
  await expect(new DeviceHistoryStore(app as unknown as App).list('test')).rejects.toThrow('stop before touching storage');
  expect(open).toHaveBeenCalledWith(id + '-history-existing', 1);
  expect(app.saveLocalStorage).not.toHaveBeenCalled();
  expect(VIEW_TYPE_WRITER_SHEET_LIST).toBe(id + '-sheet-list');
  expect(FILTER_DIRECTORY).toBe(legacy ? '_Odyssey Filters' : '_Ulixes Filters');
  expect(localKey('shortcuts-v1')).toBe(id + ':shortcuts-v1');
});

it('loads only a deferred library with a stale title and leaves fresh drawers alone', async () => {
  let title = 'Odyssey Writer';
  const leaf = {isDeferred:false,getDisplayText:()=>title,loadIfDeferred:vi.fn(async()=>{title='Ulixes';})};
  expect(await refreshLegacyLibraryTitle(leaf)).toBe(false);
  leaf.isDeferred=true;
  expect(await refreshLegacyLibraryTitle(leaf)).toBe(true);
  expect(await refreshLegacyLibraryTitle(leaf)).toBe(false);
  expect(leaf.loadIfDeferred).toHaveBeenCalledOnce();
});
