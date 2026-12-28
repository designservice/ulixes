import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { expectWinner } from './scoped-styles';
import { groupKey, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const library = readFileSync(
  new URL('../src/views/library-view.ts', import.meta.url),
  'utf8',
);

/* Group keys, not file offsets. Each one is what groupKey() returns for the
   selector the 0.7.35 block wrote, so these assertions ask the cascade "what
   does the browser use for this box?" instead of asking the file "is this text
   present somewhere after a comment?". */
const LIBRARY_TABS = '.ms-library-tabs.workspace-tabs';
const LIBRARY_BAND = '.ms-library-shell::before';
const SHEET_LIST_TABS = '.ms-sheet-list-tabs.workspace-tabs';
const SHEET_TOOLBAR = '.ms-sheet-list-toolbar';
const WRITING_HEADER = '.view-header';
const DASHBOARD_TABS = '.ms-dashboard-tabs';
const SHEET_TOOLBAR_ACTION =
  '.ms-sheet-list-toolbar *:is(.ms-sheet-toolbar-action,.ms-sheet-list-navigation-reveal)';
const LIBRARY_CORNER_ACTION =
  '.ms-library-shell *:is(.ms-structure-corner-add,.ms-structure-corner-toggle)';

describe('0.7.35 measured Ulysses four-pane chrome', () => {
  it('aligns the full-height sidebar with the sheet column', () => {
    expect(winningDeclaration(css, LIBRARY_TABS, 'margin')).toMatchObject({
      value: '0',
      important: false,
    });
    expect(winningDeclaration(css, LIBRARY_TABS, 'border-radius')).toMatchObject({
      value: '0',
      important: false,
    });

    // Its titlebar band is the 48px datum this release measured.
    expect(winningDeclaration(css, LIBRARY_BAND, 'height')).toMatchObject({
      value: '48px',
      important: false,
    });

    // All four pane headers read one shared token.
    expect(winningDeclaration(css, SHEET_TOOLBAR, 'height')).toMatchObject({
      value: 'var(--ms-ulysses-toolbar-height)',
      important: false,
    });
    expect(winningDeclaration(css, DASHBOARD_TABS, 'height')).toMatchObject({
      value: 'var(--ms-ulysses-toolbar-height)',
      important: false,
    });
    expect(winningDeclaration(css, WRITING_HEADER, 'height')).toMatchObject({
      value: 'var(--ms-ulysses-toolbar-height)',
      important: false,
    });
    expect(winningValue(css, '.manuscript-light', '--ms-ulysses-toolbar-height')).toBe('42px');
  });

  it('keeps the sheet list independent and leaves native resize dimensions authoritative', () => {
    // Guard the negative assertions below: a mistyped key would make every
    // toBeNull() pass for the wrong reason.
    expect(groupKey('body:not(.is-mobile) .workspace-tabs.ms-sheet-list-tabs')).toBe(
      SHEET_LIST_TABS,
    );
    expect(winningValue(css, SHEET_LIST_TABS, 'min-width')).toBe('180px');
    expect(winningValue(css, SHEET_LIST_TABS, 'max-width')).toBe('none');

    // Ulixes supplies a floor and never a size: nothing in the stylesheet
    // pins the sheet-list pane, so Obsidian's persisted resize wins. This is
    // the whole file, not one release window — the old `not.toMatch(/236px/)`
    // only checked the 0.7.35 slice.
    expect(winningValue(css, SHEET_LIST_TABS, 'width')).toBeNull();
    expect(winningValue(css, SHEET_LIST_TABS, 'flex-basis')).toBeNull();

    // The sheet-list toolbar glyph buttons keep a measured square footprint.
    expectWinner(winningDeclaration(css, SHEET_TOOLBAR_ACTION, 'width'), 'body.manuscript-light .manuscript-studio-sheet-list .ms-sheet-list-toolbar > :is(.ms-sheet-toolbar-action, .ms-sheet-list-navigation-reveal)', '28px');
    expectWinner(winningDeclaration(css, SHEET_TOOLBAR_ACTION, 'background'), 'body.manuscript-light .manuscript-studio-sheet-list .ms-sheet-list-toolbar > :is(.ms-sheet-toolbar-action, .ms-sheet-list-navigation-reveal)', 'var(--ms-control-glass)');
  });

  it('adds the native Notes titlebar Add Group action without wrapping routine glyphs in glass pills', () => {
    expect(library).toContain("add.addClass('ms-structure-corner-add')");
    expect(library).toContain("this.plugin.t('新建', 'New')");
    expectWinner(winningDeclaration(css, LIBRARY_CORNER_ACTION, 'border'), 'body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .ms-library-shell > :is(.ms-structure-corner-add, .ms-structure-corner-toggle)', '0');
    expectWinner(winningDeclaration(css, LIBRARY_CORNER_ACTION, 'background'), 'body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .ms-library-shell > :is(.ms-structure-corner-add, .ms-structure-corner-toggle)', 'transparent');
  });
});
