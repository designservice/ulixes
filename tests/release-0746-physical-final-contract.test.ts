import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const expectScoped = scopedStyles(analyse(styles));
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const library = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const dashboard = readFileSync(path.join(root, 'src/views/dashboard-view.ts'), 'utf8');

const marker = '0.7.46 — ABSOLUTE FINAL Ulysses interaction and chrome contract';
const finalIndex = styles.lastIndexOf(marker);
const release = styles.slice(finalIndex);

describe('0.7.46 physical-final interaction contract', () => {
  it('keeps the current contract after every historical release block', () => {
    expect(finalIndex).toBeGreaterThan(styles.lastIndexOf('0.7.45 — editor-theme refresh'));
    expect(release.trimEnd().endsWith('}')).toBe(true);

    let balance = 0;
    let minimum = 0;
    for (const character of styles) {
      if (character === '{') balance += 1;
      if (character === '}') balance -= 1;
      minimum = Math.min(minimum, balance);
    }
    expect({ balance, minimum }).toEqual({ balance: 0, minimum: 0 });
  });

  it('implements the three Ulysses focus levels and desktop context-menu rows', () => {
    expect(main).toContain("this.mainDocument.body.toggleClass('ms-focus-zone-library'");
    expect(main).toContain("this.mainDocument.body.toggleClass('ms-focus-zone-sheet-list'");
    expect(main).toContain("this.mainDocument.body.toggleClass('ms-focus-zone-editor'");
    // The focus-zone body classes stay — other chrome still keys off them — but
    // selection colour is no longer one of their responsibilities. Three copies
    // of a focus-dependent selection block is how a fill and a text colour came
    // from different rules; the single contract at the end of the file owns it.
    expect(styles).not.toContain('/* Explicit three-zone selection hierarchy. */');
    expect(styles.lastIndexOf('/* Ulysses selection contract.')).toBeGreaterThan(-1);
    expect(release).toMatch(/\.ms-sheet-actions\s*\{[^}]*display:\s*none;/s);
    expectScoped('body:not(.is-mobile).manuscript-light .manuscript-studio-sheet-list .ms-sheet-actions', 'display', 'none');
    expect(library).toContain("row.addEventListener('contextmenu'");
  });

  it('keeps focus mode sheet-only and the top-right indicators unobtrusive', () => {
    expect(main).toContain("if (event.key === 'Escape' && (this.focusMode || this.mainDocument.body.hasClass('manuscript-studio-focus')))");
    expect(main).not.toContain("cls: 'ms-focus-exit-button'");
    expect(release).toMatch(/\.ms-focus-exit-button\s*\{[^}]*display:\s*none;/s);
    expectScoped('.ms-focus-exit-button', 'display', 'none');
    expect(release).toContain('.workspace-tabs.ms-library-tabs');
    expect(release).toContain('.workspace-tabs.ms-sheet-list-tabs');
    expect(release).toMatch(/\.ms-writing-tracker\s*\{[^}]*position:\s*fixed;/s);
    expectScoped('body.manuscript-studio-focus:not(.is-mobile) .ms-writing-leaf.is-focus-target .ms-writing-tracker', 'position', 'fixed');
    expect(release).toMatch(/\.ms-writing-goal-indicator\s*\{[^}]*position:\s*fixed;/s);
    expectScoped('body.manuscript-studio-focus:not(.is-mobile) .ms-writing-leaf.is-focus-target .ms-writing-goal-indicator', 'position', 'fixed');
  });

  it('uses one compact Inspector system and hides empty overview sections', () => {
    expect(dashboard).toContain('if (this.snapshot.notes.length > 0)');
    expect(dashboard).toContain('if (this.snapshot.attachments.length > 0)');
    expect(dashboard).toContain("setIcon(action, icon === 'plus' ? 'f7-circle-plus' : icon)");
    expect(dashboard).toContain('private renderEmpty(');
    expect(release).toMatch(/\.ms-dashboard-goal-progress\s*\{[^}]*display:\s*none;/s);
    expectScoped('body.manuscript-light .ms-dashboard-goal-progress', 'display', 'none');
    expect(release).toContain('.ms-dashboard-empty-state');
  });

  it('uses native export semantics and Project statistics instead of header counts', () => {
    expect(main).toContain("setIcon(exportToggle, 'f7-square-arrow-up')");
    expect(library).toContain('private async showProjectStatistics(');
    expect(release).toMatch(/\.ms-project-structure-column \.ms-project-meta\s*\{[^}]*display:\s*none;/s);
    expectScoped('body.manuscript-light .ms-project-structure-column .ms-project-meta', 'display', 'none');
  });
});
