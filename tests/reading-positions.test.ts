import { afterEach, expect, it, vi } from 'vitest';
import { MarkdownView, TFile } from 'obsidian';
import { PROP_ID } from '../src/constants';
import { ReadingPositions } from '../src/reading-positions';
import Plugin from '../src/main';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function reader() {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    setTimeout, clearTimeout, requestAnimationFrame: (fn: Function) => setTimeout(fn, 16),
    cancelAnimationFrame: clearTimeout,
  });
  const file = new TFile('Notes/Long.md');
  file.stat.ctime = 1;
  const ids = new Map<TFile, string>([[file, 'file-id']]);
  const view = new MarkdownView() as any;
  const leaf = { view, openFile: vi.fn(async (f: TFile) => { view.file = f; view.top = 0; }) } as any;
  Object.assign(view.containerEl, { clientHeight: 700 });
  view.file = file;
  view.top = 46.5;
  view.currentMode = {
    getScroll: () => view.top,
    applyScroll: vi.fn((value: number) => { view.top = value; }),
  };
  let stored: unknown;
  const app = {
    metadataCache: { getFileCache: (f: TFile) => ({ frontmatter: { [PROP_ID]: ids.get(f) } }) },
    workspace: { revealLeaf: vi.fn(), getActiveFile: () => view.file, getLeavesOfType: () => [leaf] },
    loadLocalStorage: () => structuredClone(stored),
    saveLocalStorage: vi.fn((_key, value) => { stored = structuredClone(value); }),
  };
  const start = () => new ReadingPositions(app as never, f => f.path.startsWith('Notes/'));
  const positions = start();
  const reopen = (f = file, current = () => true, tracker = positions) => {
    tracker.begin(f);
    view.file = f;
    view.top = 0;
    tracker.capture(view);
    tracker.restore(leaf, f, current);
  };
  return { start, view, leaf, positions, file, ids, app, reopen };
}

it('restores a fractional location after restart and rename without storing text or paths for identified sheets', () => {
  const { positions, app, start, ids, view, reopen } = reader();
  positions.capture(view);
  positions.flush();
  expect(app.saveLocalStorage.mock.calls[0]![1]).toEqual([['id:file-id', 46.5]]);
  const renamed = new TFile('Notes/Renamed.md');
  ids.set(renamed, 'file-id');
  reopen(renamed, () => true, start());
  vi.advanceTimersByTime(64);
  expect(view.top).toBe(46.5);
});

it('restores a sheet through the real open flow without reopening the same editor', async () => {
  const { positions, app, view, leaf, file } = reader();
  const plugin = new Plugin(app as never) as any;
  Object.assign(plugin, {
    positions, preferredWritingLeaf: () => leaf, syncVisibleLibrarySelection: vi.fn(),
    syncDashboardSource: vi.fn(), syncWritingLeafClasses: vi.fn(), scheduleWritingLeafClassSync: vi.fn(),
    updateStatusBar: vi.fn(),
  });
  const b = new TFile('Notes/B.md');
  b.stat.ctime = 2;
  await plugin.openFile(b);
  view.top = 12;
  await plugin.openFile(file);
  vi.advanceTimersByTime(64);
  expect(view.top).toBe(46.5);
  await plugin.openFile(file);
  expect(leaf.openFile).toHaveBeenCalledTimes(2);
  await plugin.openFile(b);
  vi.advanceTimersByTime(64);
  expect(view.top).toBe(12);
});

it.each(['switched', 'user-input', 'native-heading', 'superseded', 'hidden'])('does not override %s', reason => {
  const { positions, file, view, reopen } = reader();
  positions.capture(view);
  reopen(file, () => reason !== 'superseded');
  if (reason === 'switched') view.file = new TFile(file.path);
  if (reason === 'user-input') positions.cancel();
  if (reason === 'native-heading') view.top = 33;
  if (reason === 'hidden') view.containerEl.clientHeight = 0;
  vi.advanceTimersByTime(300);
  expect(view.currentMode.applyScroll).not.toHaveBeenCalled();
});

it('does not restore stale positions to a replacement and respects a deliberate return to the top', () => {
  const { positions, view, file, reopen, ids } = reader();
  ids.clear();
  positions.capture(view);
  const replacement = new TFile(file.path);
  replacement.stat.ctime = 7;
  reopen(replacement);
  vi.advanceTimersByTime(64);
  expect(view.top).toBe(0);
  reopen(file);
  vi.advanceTimersByTime(64);
  expect(view.top).toBe(46.5);
  view.top = 0;
  positions.capture(view);
  reopen(file);
  vi.advanceTimersByTime(64);
  expect(view.top).toBe(0);
});

it('coalesces local writes, excludes other folders and bounds the position history', () => {
  const { positions, app, view, ids } = reader();
  for (let i = 0; i < 130; i++) {
    const file = new TFile('Notes/' + i + '.md');
    ids.set(file, String(i));
    view.file = file;
    positions.capture(view);
  }
  view.file = new TFile('Other/Private.md');
  ids.set(view.file, 'other');
  positions.capture(view);
  expect(app.saveLocalStorage).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(app.saveLocalStorage).toHaveBeenCalledOnce();
  const entries = app.saveLocalStorage.mock.calls[0]![1];
  expect(entries).toHaveLength(96);
  expect(entries.at(-1)).toEqual(['id:129', 46.5]);
});

it('keeps in-memory reading positions when device storage throws', () => {
  const { positions, app, view, reopen } = reader();
  app.saveLocalStorage.mockImplementation(() => { throw new Error('quota'); });
  positions.capture(view);
  positions.flush();
  reopen();
  vi.advanceTimersByTime(64);
  expect(view.top).toBe(46.5);
});

it('retries a delayed measurement once and stops when the reader interacts', () => {
  const { positions, view, reopen } = reader();
  positions.capture(view);
  view.currentMode.applyScroll.mockImplementationOnce(() => {});
  reopen();
  vi.advanceTimersByTime(125);
  expect(view.currentMode.applyScroll).toHaveBeenCalledTimes(2);
  expect(view.top).toBe(46.5);
  reopen();
  positions.cancel();
  vi.advanceTimersByTime(125);
  expect(view.currentMode.applyScroll).toHaveBeenCalledTimes(2);
});
