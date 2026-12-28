import { afterEach, expect, it, vi } from 'vitest';
import { Platform, TFile } from 'obsidian';
import Plugin from '../src/main';
import * as prompts from '../src/modals/prompts';
import { dateSnapshot, applyDatesIfCurrent } from '../src/metadata';

const mobile = Platform.isMobile;
afterEach(() => { Platform.isMobile = mobile; vi.restoreAllMocks(); });

it.each(['lock','replacement'])('does not open a keyword prompt after %s during suggestion loading', async change => {
  Platform.isMobile = true;
  let file = new TFile('Notes/One.md');
  const plugin = new Plugin({
    vault: {getAbstractFileByPath: () => file}, metadataCache: {getFileCache: () => ({})},
  } as never);
  Object.assign(plugin, {
    settings:{}, isOdysseyWritingFile: () => true, repository:{findProjectRoot: () => null},
    collectLibraryKeywords: async () => {
      if (change === 'lock') Object.assign(plugin,{lockEpoch: plugin.privacyEpoch + 1});
      else file = new TFile(file.path);
      return ['first'];
    },
  });
  const prompt = vi.spyOn(prompts,'promptForKeywords').mockResolvedValue(null);
  await plugin.editWritingFileKeywords(file);
  expect(prompt).not.toHaveBeenCalled();
});

it.each(['new keywords', 'replacement', 'move', 'lock', 'unchanged'])('mobile keyword edit with %s during sync', async change => {
  Platform.isMobile = true;
  const file = new TFile('Notes/A.md');
  const latest = { keywords: ['old'] };
  let current = file, locked = false;
  const processFrontMatter = vi.fn(async (_: TFile, update: (value: typeof latest) => void) => {
    if (change === 'new keywords') latest.keywords = ['synced'];
    if (change === 'replacement') current = new TFile(file.path);
    if (change === 'move') file.path = 'Notes/other.md';
    if (change === 'lock') locked = true;
    update(latest);
  });
  const plugin = new Plugin({
    vault: { getAbstractFileByPath: () => current },
    metadataCache: { getFileCache: () => ({frontmatter:{keywords:['old']}}) },
    fileManager: { processFrontMatter },
  } as never);
  Object.assign(plugin, {settings:{}, lock:{isLocked: () => locked}, t: (_:string, en:string) => en,
    isOdysseyWritingFile: () => true, collectLibraryKeywords: async () => [],
    repository:{findProjectRoot: () => null}, refreshLibraryViews: async () => {}, refreshDashboards: async () => {}});
  vi.spyOn(prompts, 'promptForKeywords').mockResolvedValue(['local']);
  await plugin.editWritingFileKeywords(file);
  expect(processFrontMatter).toHaveBeenCalledOnce();
  expect(latest.keywords).toEqual([change === 'new keywords' ? 'synced' : change === 'unchanged' ? 'local' : 'old']);
});

it.each(['concurrent write', 'ignored dates', 'replacement', 'same-size edit', 'clean'])('date-only write with %s', async change => {
  const file = new TFile('Notes/A.md');
  Object.assign(file.stat, { size: 3, ctime: 5000, mtime: 6000 });
  const before = dateSnapshot(file);
  let text = change === 'same-size edit' ? 'new' : 'old';
  const append = vi.fn(async (_: TFile, payload: string, options: unknown) => {
    if (change === 'concurrent write') text = 'new';
    text += payload;
    if (change !== 'ignored dates') Object.assign(file.stat, options);
  });
  const vault = { read: async () => text, append, modify: vi.fn(),
    getAbstractFileByPath: () => change === 'replacement' ? new TFile(file.path) : file };
  const app = {vault, workspace:{getLeavesOfType: () => []}};
  const ok = await applyDatesIfCurrent(app as never, file, before, 'old', {ctime:1000});
  expect(ok).toBe(change === 'clean');
  expect(text).toBe(['concurrent write','same-size edit'].includes(change) ? 'new' : 'old');
  expect(vault.modify).not.toHaveBeenCalled();
  if (['replacement','same-size edit'].includes(change)) expect(append).not.toHaveBeenCalled();
  else expect(append).toHaveBeenCalledExactlyOnceWith(file, '', { ctime: 1000, mtime: 6000 });
});
