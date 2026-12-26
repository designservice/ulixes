import { describe, expect, it } from 'vitest';
import { MockElement } from './mocks/obsidian';
import { WriterLibraryView } from '../src/views/library-view';

describe('sheet list metadata and layout', () => {
  it.each([true, false])('tracks metadata across preview hydration (phone=%s)', phone => {
    const view = Object.assign(Object.create(WriterLibraryView.prototype), {
      isPhoneLayout: () => phone,
      phoneListDisplay: { keywords: true },
      sheetDateDisplay: 'modified',
      projectOwnerOf: () => undefined,
    });
    const row = new MockElement();
    const open = Object.assign(row.createEl('button'), { parentElement: row });
    const file = { stat: { mtime: 10000 } };
    const render = (keywords: string[]) => {
      open.empty();
      view.renderSheetStamp(open, file);
      view.renderSheetKeywords(open, { documentType: 'markdown', sheet: { keywords } });
      expect('msKeywords' in row.dataset).toBe(open.children.some(e => e.hasClass('ms-sheet-keywords')));
      expect('msDated' in row.dataset).toBe(open.children.some(e => e.hasClass('ms-sheet-created-stamp')));
    };
    render([]);
    expect(row.dataset).toEqual({ msDated: '' });
    render(['draft']);
    expect(row.dataset).toEqual({ msDated: '', msKeywords: '' });
    view.sheetDateDisplay = 'hidden';
    render([]);
    expect(row.dataset).toEqual({});
    if (phone) {
      render(['one', 'two', 'three', 'four']);
      expect(open.querySelector('.ms-keyword-dots')).toBeNull();
      render(['one', 'two', 'three', 'four', 'five', 'six']);
      const chips = open.querySelector('.ms-sheet-keywords')!.children;
      expect(chips).toHaveLength(5);
      expect(chips.slice(0, 4).map(chip => chip.textContent)).toEqual(['#one', '#two', '#three', '#four']);
      expect(chips[4]!.querySelector('.ms-keyword-dots')?.textContent).toBe('…');
      view.phoneListDisplay.keywords = false;
      render(['draft']);
      expect(row.dataset).toEqual({});
    }
  });
});
