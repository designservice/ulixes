import { describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import { modifyPreservingDates, processFrontMatterPreservingDates } from '../src/metadata';

describe('sheet-side metadata dates', () => {
  it('writes properties and dates in the same transaction, without a second body rewrite', async () => {
    const file = new TFile('Notes/Essay.md');
    Object.assign(file.stat, { ctime: 100, mtime: 200 });
    const properties = {};
    const processFrontMatter = vi.fn(async (_file, update, dates) => {
      update(properties);
      Object.assign(file.stat, dates);
    });
    const modify = vi.fn();
    const app = { fileManager: { processFrontMatter }, vault: { read: vi.fn(), modify } };
    await processFrontMatterPreservingDates(app as never, file, (fm) => { fm.keywords = ['One']; });
    expect(properties).toEqual({ keywords: ['One'] });
    expect(processFrontMatter).toHaveBeenCalledWith(file, expect.any(Function), { ctime: 100, mtime: 200 });
    expect(modify).not.toHaveBeenCalled();
  });

  it('removes a link from the latest text in the write queue while preserving dates', async () => {
    const file = new TFile('Notes/Essay.md');
    Object.assign(file.stat, { ctime: 10, mtime: 20 });
    let text = 'Body ![[a.png]]';
    const process = vi.fn(async (_file, transform) => { text = transform(text + ' new edit'); });
    await modifyPreservingDates({ vault: { process } } as never, file, current => current.replace(' ![[a.png]]', ''));
    expect(process).toHaveBeenCalledWith(file, expect.any(Function), { ctime: 10, mtime: 20 });
    expect(text).toBe('Body new edit');
  });
});
