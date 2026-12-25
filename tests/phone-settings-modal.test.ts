import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

describe('the settings sheet reaches the edge it was drawn for', () => {
  it('leaves native Settings, other modals and their hit targets to Obsidian', () => {
    expect(styles).not.toMatch(/body\.is-phone \.modal-container\s*(?:\{|\.modal\s*\{)/);
    expect(styles).not.toContain('.modal.mod-settings.mod-sidebar-layout');
    expect(styles).not.toContain('.modal-container:has(> .modal.mod-sidebar-layout)');
    expect(styles).not.toContain('body.is-phone :is(button, a,');
    expect(styles).not.toMatch(/body\.is-phone \.workspace-drawer\.mod-right(?!:has)/);
    expect(styles).not.toMatch(/body\.manuscript-light \.workspace-leaf-content\[data-type='empty'\]/);
  });

  it('keeps notch clearance only for Ulixes dialogs', () => {
    for (const side of ['top','bottom']) {
      const entries = entriesFor('.modal-container', 'padding-' + side);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(entry.selector).toContain(':has(> .modal:where(.ms-writer-dialog');
        expect(entry.value).toContain('--safe-area-inset-' + side);
      }
    }
  });

  it('does not shorten an empty sheet when its action rail appears', () => {
    expect(styles).toMatch(/\.ms-phone-screen \.ms-sheet-row\s*\{\s*min-height: 106px/);
    expect(styles).not.toMatch(/\.ms-sheet-row\.is-sliding[^{]*\{[^}]*min-height:/);
  });

  it('stays on the phone', () => {
    for (const side of ['padding-top', 'padding-bottom']) {
      for (const entry of entriesFor('.modal-container', side)) {
        expect(reachesDesktop(entry), `${side} ${entry.selector}`).toBe(false);
      }
    }
  });
});

describe('the red Empty Trash disc is selected by class, not by its label', () => {
  it('carries a class both buttons share', () => {
    /* Found while auditing what the release ships: the rule matched
       `[aria-label='清空废纸篓']` and `[aria-label='Empty trash']`, while the
       code produces `Empty Trash` — a capital T apart, so the red disc was
       unstyled for every English reader. The Notes trash and a Project's trash
       each build one of these buttons; both now carry the class. */
    const view = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
    const classed = view.match(/addClass\('ms-sheet-toolbar-action', 'ms-empty-trash-button'\)/g) ?? [];
    expect(classed.length).toBe(2);
    expect(styles).not.toMatch(/aria-label='清空废纸篓'/);
    expect(styles).not.toMatch(/aria-label='Empty trash'/);
    expect(styles).toContain('.ms-sheet-heading-actions > button.ms-empty-trash-button');
  });

  it('keeps the disc red and round on the phone only', () => {
    const background = entriesFor('.ms-empty-trash-button', 'background');
    expect(background.length).toBe(1);
    expect(background[0]?.value.startsWith('#ff453a')).toBe(true);
    expect(background[0]?.selector).toContain('body.is-phone');
    expect(reachesDesktop(background[0]!)).toBe(false);
  });
});
