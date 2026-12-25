import { afterEach, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import Plugin from '../src/main';
import { contentName, editorOpening } from '../src/sheet-naming';
import { SheetReadError } from '../src/sheet-read-cache';
import { PROP_GOAL } from '../src/constants';
import { countWords } from '../src/utils';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  '\uFEFF---\r\ntitle: wrong\r\n---\r\n\r\n# 中文标题 ###\r\n正文',
  '# First\n# Second', '   # Title', '    # Indented', '\n一段正文\n# Later',
  '%%comment%%\n# Later', '---\na: value\n# Missing fence', '## Smaller\n# Later',
  '![x](a.jpg)\n# Later', '---\nkey: |\n  # YAML\n---\n\n# A [[path|link]]', '',
])('captures exactly the leading H1 for filename tracking in %j', text => {
  const lines = text.split(/\r?\n/);
  const opening = editorOpening({ lineCount: () => lines.length, getLine: i => lines[i]! });
  expect(contentName(opening, true)).toEqual(contentName(text, true));
});

it('counts extended Han, joined words, aliases and decimals without retaining regexp state', () => {
  const text = '𠮷野家abc-def 1,200.50 [[abc|中]] あ한 <!-- hidden --> ![[photo.jpg]]';
  for (let i = 0; i < 3; i++) expect(countWords(text)).toBe(8);
});

function tracker() {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  const file = new TFile('Writing/Book/Chapter.md');
  const body = '# 标题\n' + '字'.repeat(100_000);
  const editor = {
    lineCount: () => 10_000,
    getLine: vi.fn((i: number) => i === 0 ? '# 标题' : 'body'),
    getValue: vi.fn(() => body),
  };
  const active = vi.fn(() => file);
  const events = new Map<string, Function>();
  const on = (name: string, handler: Function) => events.set(name, handler);
  const plugin = new Plugin({
    workspace: { getActiveFile: active, iterateAllLeaves: vi.fn(), on },
    vault: { on },
    metadataCache: { getFileCache: () => ({ frontmatter: { [PROP_GOAL]: 200004 } }), on },
  } as never) as any;
  const status = vi.fn();
  plugin.statusBarItem = { addClass: vi.fn(), removeClass: vi.fn(), setText: status, setAttribute: vi.fn(), style: {} };
  plugin.repository = { rootPath: 'Writing', getSheet: vi.fn() };
  plugin.sheetNamer = { focus: vi.fn(), edited: vi.fn((_file, read) => read()) };
  plugin.t = (_zh: string, en: string) => en;
  plugin.registerWorkspaceEvents();
  const type = () => events.get('editor-change')!(editor, { file });
  return { plugin, status, active, type, file, editor };
}

it('reads only the opening on keystrokes and counts the live buffer once after a burst', async () => {
  const { type, editor, plugin, status } = tracker();
  for (let i = 0; i < 30; i++) {
    type();
    await vi.advanceTimersByTimeAsync(140);
  }
  expect(editor.getLine).toHaveBeenCalledTimes(30);
  expect(editor.getValue).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(350);
  expect(editor.getValue).toHaveBeenCalledOnce();
  expect(status).toHaveBeenCalledWith('100,002 words · 50%');
  expect(plugin.repository.getSheet).not.toHaveBeenCalled();
});

it('does not count a detached buffer for a replacement at the same path', async () => {
  const { type, editor, active, file, status } = tracker();
  type();
  active.mockReturnValue(new TFile(file.path));
  await vi.advanceTimersByTimeAsync(500);
  expect(editor.getValue).not.toHaveBeenCalled();
  expect(status).not.toHaveBeenCalled();
});

it('hides stale counters when a file is unavailable and ignores late reads during typing', async () => {
  const { type, plugin, status } = tracker();
  plugin.hideWritingTrackers = vi.fn();
  plugin.repository.getSheet.mockRejectedValueOnce(new SheetReadError(new Error('offline')));
  await plugin.updateStatusBar();
  expect(plugin.hideWritingTrackers).toHaveBeenCalledOnce();
  plugin.repository.getSheet.mockResolvedValueOnce({ words: 1, goalWords: 0 });
  const old = plugin.updateStatusBar();
  type();
  await old;
  expect(status).not.toHaveBeenCalled();
});

it('discards a delayed counter when sync replaces the file at its old path',async()=>{
  const {plugin,file,status,active}=tracker();
  plugin.repository.getSheet.mockResolvedValue({words:55,goalWords:0});
  const pending=plugin.updateStatusBar();
  active.mockReturnValue(new TFile(file.path));
  await pending;
  expect(status).not.toHaveBeenCalled();
});
