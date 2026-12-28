import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse, winningValue } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';
import { desktopWinners } from '../scripts/desktop-cascade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const expectScoped = scopedStyles(analyse(styles));
const library = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const release = styles.slice(styles.lastIndexOf('0.7.29 — native search row'));

describe('0.7.29 Ulysses search and host chrome', () => {
  it('renders search scope and query inside one field with a separate property filter', () => {
    expect(library).toContain("cls: 'ms-library-search-scope'");
    expect(library).toContain("setIcon(scopeChevron, 'f7-chevron-down')");
    expect(library).toContain('this.showSearchScopeMenu(scopeButton, onChange)');
    expect(library).toContain("filterButton.addClass('ms-library-filter-button')");
    // the tag control now toggles the keyword rail.
    expect(library).toContain('this.keywordStripVisible = !this.keywordStripVisible');

    /* The search row is one line: the field, then the property filter beside it.
       0.7.29 wrote that row as `display: grid` with a `minmax(0, 1fr) 30px`
       track list; later passes re-declare the SAME selector as a flex row, so
       the grid declaration is dead and `grid-template-columns` never applies.
       Assert the geometry the browser resolves, not the text of the dead rule. */
    expect(winningValue(styles, '.ms-library-controls', 'display')).toBe('flex');
    expect(winningValue(styles, '.ms-library-controls', 'align-items')).toBe('center');
    /* Desktop contract: a phone puts the keyword toggle beside the field
       rather than under it, on its own gap. */
    expect(desktopWinners(styles).get('.ms-library-controls {gap}')).toBe('7px');

    /* Scope and query share ONE bordered field — the border and the clipped
       corners belong to the wrapper, never to the two controls inside it.
       Desktop contract: a phone draws this as a filled iOS field with no
       border and a 10px radius, so both are read off the desktop cascade. */
    expect(winningValue(styles, '.ms-library-search', 'display')).toBe('flex');
    expect(desktopWinners(styles).get('.ms-library-search {border}')).toBe(
      '1px solid color-mix(in srgb, var(--text-normal) 22%, transparent)',
    );
    expectScoped('body.manuscript-light .manuscript-studio-sheet-list .ms-library-search', 'border', '1px solid color-mix(in srgb, var(--text-normal) 22%, transparent)');
    expect(desktopWinners(styles).get('.ms-library-search {border-radius}')).toBe('7px');
    expect(winningValue(styles, '.ms-library-search', 'overflow')).toBe('hidden');

    /* Inside that field the scope is fenced off from the query by a single
       hairline: no box of its own, no corners, one right edge. */
    expect(winningValue(styles, '.ms-library-search-scope', 'display')).toBe('inline-flex');
    expect(winningValue(styles, '.ms-library-search-scope', 'border')).toBe('0');
    expect(winningValue(styles, '.ms-library-search-scope', 'border-right')).toBe(
      '1px solid var(--ms-ulysses-divider, var(--background-modifier-border))',
    );
    expect(winningValue(styles, '.ms-library-search-scope', 'border-radius')).toBe('0');

    /* The property filter stays a separate bare glyph outside the field: its
       own fixed square, no border of its own. */
    expect(winningValue(styles, '.ms-library-filter-button', 'flex')).toBe('0 0 auto');
    expect(winningValue(styles, '.ms-library-filter-button', 'width')).toBe('28px');
    expect(winningValue(styles, '.ms-library-filter-button', 'height')).toBe('28px');
    expect(winningValue(styles, '.ms-library-filter-button', 'border')).toBe('0');
  });

  it('hides redundant Obsidian footer chrome only while Ulixes is mounted', () => {
    const inRelease = scopedStyles(analyse(release));
    inRelease('body:has(.manuscript-studio-library:not(.manuscript-studio-sheet-list)):where(:not(.ms-native-workspace)) .workspace-sidedock-vault-profile', 'display', 'none');
    inRelease('body:has(.manuscript-studio-library:not(.manuscript-studio-sheet-list)):where(:not(.ms-native-workspace)) .status-bar', 'display', 'none');
    expectScoped('body:has(.manuscript-studio-library:not(.manuscript-studio-sheet-list)):where(:not(.ms-native-workspace)) .workspace-sidedock-vault-profile', 'display', 'none');
    expectScoped('body:has(.manuscript-studio-library:not(.manuscript-studio-sheet-list)):where(:not(.ms-native-workspace)) .status-bar', 'display', 'none');
  });

  it('makes empty toolbar areas draggable without swallowing control clicks', () => {
    expect(release).toMatch(
      /> \.ms-library-shell,[\s\S]*?\.ms-sheet-list-toolbar,[\s\S]*?\.ms-writing-leaf \.view-header,[\s\S]*?\.ms-dashboard-tabs\s*\{[^}]*-webkit-app-region:\s*drag/s,
    );
    expect(release).toMatch(
      /> \.ms-library-shell > \*,[\s\S]*?:is\(button, input, select, a, \[role='button'\]\)[\s\S]*?-webkit-app-region:\s*no-drag/s,
    );
  });
});
