import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse, winningDeclaration } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const expectScoped = scopedStyles(analyse(styles));
const library = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const sheetList = readFileSync(path.join(root, 'src/views/sheet-list-view.ts'), 'utf8');
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const releaseMarker = '0.7.40 — FINAL 37–41 authoritative contract';

type WinningDeclaration = {
  value: string;
  important: boolean;
  line: number;
  selector: string;
};

/**
 * These are cascade assertions, not text assertions. `styles.css` repeats the
 * same selector dozens of times, so "the file mentions 20px after this comment"
 * is true even when that declaration is dead. Every geometry claim below is the
 * declaration the browser actually applies for that element key.
 */
const declaration = (key: string, property: string): WinningDeclaration => {
  const decl = winningDeclaration(styles, key, property) as WinningDeclaration | null;
  expect(decl, `styles.css never sets ${property} for ${key}`).not.toBeNull();
  return decl as WinningDeclaration;
};

/** The winning value spelled the way the winning rule spells it. */
const wins = (key: string, property: string): string => {
  const decl = declaration(key, property);
  return `${decl.value}${decl.important ? ' !important' : ''}`;
};

const libraryTabs = '.ms-library-tabs.workspace-tabs';
const leftSplit = '.mod-left-split.workspace-split';
const sectionHeadings = ['.ms-dashboard-section h3', '.ms-dashboard-section-heading'];

describe('0.7.40 project appearance and geometry regressions', () => {
  it('keeps the 37–41 contract at the physical end of the stylesheet', () => {
    // Source-text assertion by nature: the release comment is not a cascade fact.
    expect(styles.lastIndexOf(releaseMarker)).toBeGreaterThan(-1);

    const tabsScope = { selector: 'body:not(.is-mobile).manuscript-light .workspace-tabs.ms-library-tabs', context: [], important: false };
    expect(declaration(libraryTabs, 'margin')).toMatchObject({ value: '0', ...tabsScope });
    expect(declaration(libraryTabs, 'margin-right')).toMatchObject({ value: '0', ...tabsScope });
    expect(wins(libraryTabs, 'height')).toBe('100%');
    expectScoped('body:not(.is-mobile).manuscript-light .workspace-tabs.ms-library-tabs', 'height', '100%');
    expect(wins(leftSplit, 'background')).toBe('var(--ms-ulysses-list)');
    expectScoped('body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .workspace-split.mod-left-split[data-ms-layout~="pane-parent"][data-ms-layout~="library-tabs"]', 'background', 'var(--ms-ulysses-list)');

    // 37 — direct h3 headings and wrapped headings share one header geometry.
    for (const key of sectionHeadings) {
      const selector = key === '.ms-dashboard-section h3'
        ? 'body.manuscript-light .ms-dashboard-panel .ms-dashboard-section > h3'
        : 'body.manuscript-light .ms-dashboard-panel .ms-dashboard-section-heading';
      expect(declaration(key, 'height')).toMatchObject({ value: '18px', selector, context: [], important: false });
      expect(declaration(key, 'margin')).toMatchObject({ value: '0 0 8px', selector, context: [], important: false });
    }
    // …and every Outline row keeps the same 20px data rhythm.
    expect(declaration('.ms-dashboard-outline-jump', 'height')).toMatchObject({ value: '20px', selector: 'body.manuscript-light .ms-dashboard-panel button.ms-dashboard-outline-jump', context: [], important: false });
  });

  it('renders a true goal ring independently from host button geometry', () => {
    expect(main).toContain("cls: 'ms-writing-goal-indicator-ring'");

    // The outer element is only the hit target: a square, circular button.
    const goalScope = { selector: 'body.manuscript-light .ms-writing-leaf .ms-writing-goal-indicator', context: [], important: false };
    expect(declaration('.ms-writing-goal-indicator', 'width')).toMatchObject({ value: '22px', ...goalScope });
    expect(declaration('.ms-writing-goal-indicator', 'height')).toMatchObject({ value: '22px', ...goalScope });
    expect(declaration('.ms-writing-goal-indicator', 'aspect-ratio')).toMatchObject({ value: '1 / 1', ...goalScope });

    // The inner element owns the shape, at its own size, independent of the
    // host button. width/height win at 18px while max-width/max-height still
    // win at 16px, so the painted ring is the smaller of the two.
    const ringScope = { selector: 'body.manuscript-light .ms-writing-leaf .ms-writing-goal-indicator-ring', context: [], important: false };
    expect(declaration('.ms-writing-goal-indicator-ring', 'width')).toMatchObject({ value: '18px', ...ringScope });
    expect(declaration('.ms-writing-goal-indicator-ring', 'max-width')).toMatchObject({ value: '16px', ...ringScope });
    expect(declaration('.ms-writing-goal-indicator-ring', 'height')).toMatchObject({ value: '18px', ...ringScope });
    expect(declaration('.ms-writing-goal-indicator-ring', 'max-height')).toMatchObject({ value: '16px', ...ringScope });
    expect(declaration('.ms-writing-goal-indicator-ring', 'border-radius')).toMatchObject({ value: '50%', ...ringScope });
  });

  it('persists independent Favorites and Trash appearances', () => {
    expect(library).toContain("joinPath(project.rootPath, 'Extras', '.odyssey-favorites')");
    expect(library).toContain('openVirtualFolderAppearance');
    expect(library).toContain("row.style.setProperty('--ms-group-accent', iconColor)");
    expect(library).toContain('const iconColor = appearance.color;');
    const accent = declaration('.ms-group-icon', 'color');
    expect(accent.value).toBe('var(--ms-group-accent)');
    expect(accent.selector).toContain('.ms-group-row[style*="--ms-group-accent"]:not(.is-active)');
  });

  it('uses one sidebar glyph for collapse and reveal', () => {
    expect(sheetList).toContain("setIcon(button, 'f7-panel-left')");
    expect(sheetList).not.toContain("setIcon(button, 'panel-left-open')");
  });
});
