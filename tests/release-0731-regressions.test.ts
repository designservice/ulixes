import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath: string): string => readFileSync(path.join(root, relativePath), 'utf8');
const styles = read('styles.css');
const appearanceSource = read('src/modals/folder-appearance-modal.ts');
const librarySource = read('src/views/library-view.ts');
const mainSource = read('src/main.ts');

/* These assertions ask the cascade who wins, never where a rule sits in the
   file. Appending a rule at the bottom of styles.css is not an override, and a
   rule that is textually present can be completely dead — the old "slice from
   the release comment and grep for 52px" shape passed on dead declarations and
   failed when a duplicate was deleted, which is exactly backwards.

   The analyser buckets a declaration by the trailing compound of each selector
   in the rule's list, so `.ms-sheet-list-toolbar` and
   `:is(…, .ms-sheet-list-toolbar, …)` are two different keys aimed at the same
   box. Both keys are pinned where the file uses both. */
const CHROME_ROW =
  '.manuscript-light *:is(.ms-library-toolbar,.ms-sheet-list-toolbar,.ms-dashboard-toolbar)';
/* The Inspector's tab strip left this group when it stopped wearing the chrome
   material: it keeps the same 48px datum and the same hairline, but from its own
   rule, so its geometry is pinned through the .ms-dashboard-tabs key below. */
const TOOLBAR_PAIR =
  '.manuscript-light *:is(.manuscript-studio-sheet-list.ms-sheet-list-toolbar,' +
  '.ms-writing-leaf.view-header)';
const HAIRLINE = '1px solid var(--ms-ulysses-hairline)';

describe('0.7.31 Ulysses structure and Inspector acceptance', () => {
  it('offers the real default Project purple in Edit Group', () => {
    expect(appearanceSource).toContain("englishLabel: 'Project purple', value: '#5b5ce2'");
  });

  it('offers recoverable group deletion for both Projects and Notes', () => {
    expect(librarySource).toContain('moveProjectGroupToTrash(group, project)');
    expect(librarySource).toContain('moveNoteGroupToTrash(group, libraryRoot)');
    expect(librarySource).toContain("this.plugin.t('将组移动到废纸篓…', 'Move Group to Trash…')");
  });

  it('collapses the right split without detaching the Ulixes Inspector', () => {
    const closeMethod = mainSource.slice(
      mainSource.indexOf('  closeDashboard(): void'),
      mainSource.indexOf('  async openNotesLibrary'),
    );
    expect(closeMethod).toContain('this.app.workspace.rightSplit.collapse()');
    expect(closeMethod).not.toContain('.detach()');
    expect(mainSource).toContain('if (this.app.workspace.rightSplit.collapsed)');
    expect(mainSource).toContain('this.app.workspace.rightSplit.expand()');
  });

  it('locks all four top surfaces to one shared divider datum', () => {
    /* 1. The writing leaf header is the surface that still resolves to the
          literal 52px this release is named for. */
    const header = winningDeclaration(styles, '.view-header', 'height');
    expect(header?.selector).toContain('.ms-writing-leaf .view-header');
    expect(header?.important).toBe(false);
    expect(header?.value).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, '.view-header', 'min-height')).toBe('var(--ms-ulysses-toolbar-height)');

    /* 2. Library, sheet-list and Inspector toolbars land on that same datum
          from the same winning declaration, so the rows cannot drift apart. */
    expect(winningValue(styles, CHROME_ROW, 'height')).toBe('var(--ms-ulysses-toolbar-height)');
    expect(winningValue(styles, CHROME_ROW, 'min-height')).toBe('var(--ms-ulysses-toolbar-height)');

    /* 3. The sheet list toolbar and the Inspector tab strip resolve their own
          key to the shared toolbar token — one number for both — and are
          border-box, so the hairline sits inside the row instead of adding to
          it. */
    for (const key of ['.ms-sheet-list-toolbar', '.ms-dashboard-tabs']) {
      expect(winningValue(styles, key, 'box-sizing')).toBe('border-box');
      expect(winningValue(styles, key, 'height')).toBe('var(--ms-ulysses-toolbar-height)');
      expect(winningValue(styles, key, 'min-height')).toBe('var(--ms-ulysses-toolbar-height)');
    }
    expect(winningValue(styles, TOOLBAR_PAIR, 'box-sizing')).toBe('border-box');
    expect(winningValue(styles, '.ms-dashboard-tabs', 'box-sizing')).toBe('border-box');

    /* 4. One divider ink under all four surfaces. */
    expect(winningValue(styles, '.ms-sheet-list-toolbar', 'border-bottom')).toBe(HAIRLINE);
    expect(winningValue(styles, '.ms-dashboard-tabs', 'border-bottom')).toBe(HAIRLINE);
    expect(winningValue(styles, TOOLBAR_PAIR, 'border-bottom')).toBe(HAIRLINE);
    expect(winningValue(styles, '.ms-library-shell::before', 'border-bottom')).toBe(HAIRLINE);
    /* The inset Library titlebar left the 52px datum for the 48px pane rhythm
       in 0.7.35; pin the number so that divergence stays deliberate. */
    expect(winningValue(styles, '.ms-library-shell::before', 'height')).toBe('48px');

    /* 5. Material stays an in-toolbar status rule: 4px tall, edge to edge, hung
          off the header's own bottom edge rather than lengthening the column. */
    const material = winningDeclaration(styles, '.view-header::after', 'bottom');
    expect(material?.selector).toContain('.ms-material-sheet .view-header::after');
    expect(material?.value).toBe('-4px');
    expect(winningValue(styles, '.view-header::after', 'height')).toBe('4px');
    expect(winningValue(styles, '.view-header::after', 'right')).toBe('0');
    expect(winningValue(styles, '.view-header::after', 'left')).toBe('0');
  });

  it('uses body scale for level-two headings and one compact Inspector rhythm', () => {
    /* Markdown XL's second-level heading stays on the body scale in BOTH editor
       modes: source mode and preview resolve to the one token, and weight —
       not another size jump — carries the distinction. */
    const bodyScale = 'var(--ms-editor-font-size, 14.5px)';
    expect(winningValue(styles, '.HyperMD-header-2', 'font-size')).toBe(bodyScale);
    expect(winningValue(styles, '.markdown-preview-view h2', 'font-size')).toBe(bodyScale);
    expect(winningValue(styles, '.HyperMD-header-2', 'font-weight')).toBe('700');
    expect(winningValue(styles, '.markdown-preview-view h2', 'font-weight')).toBe('700');

    /* Inspector section headings: 11px/600 on an 18px baseline, no stray
       margin. The winning rule is the direct-child one. */
    const heading = winningDeclaration(styles, '.ms-dashboard-section-heading h3', 'font-size');
    expect(heading?.selector).toContain('.ms-dashboard-section-heading > h3');
    expect(heading?.value).toBe('11px');
    expect(winningValue(styles, '.ms-dashboard-section-heading h3', 'font-weight')).toBe('600');
    expect(winningValue(styles, '.ms-dashboard-section-heading h3', 'line-height')).toBe('18px');
    expect(winningValue(styles, '.ms-dashboard-section-heading h3', 'margin')).toBe('0');

    /* Outline bullets carry no margin of their own and stay a 9px dot. */
    expect(winningValue(styles, '.ms-dashboard-outline-bullet', 'margin')).toBe('0');
    expect(winningValue(styles, '.ms-dashboard-outline-bullet', 'width')).toBe('9px');
    expect(winningValue(styles, '.ms-dashboard-outline-bullet', 'height')).toBe('9px');

    /* Source notes are wrapped blocks on one padding, never truncated rows. The
       winning rule uses the `padding` shorthand, and nothing in this group sets
       padding-left or padding-inline-start, so the shorthand is the whole
       answer for that box. */
    const note = winningDeclaration(styles, '.ms-dashboard-source-note', 'padding');
    expect(note?.selector).toContain('.ms-dashboard-notes-list > button.ms-dashboard-source-note');
    expect(note?.value).toBe('7px 8px');
    expect(winningValue(styles, '.ms-dashboard-source-note', 'padding-left')).toBeNull();
    expect(winningValue(styles, '.ms-dashboard-source-note', 'padding-inline-start')).toBeNull();
    expect(winningValue(styles, '.ms-dashboard-source-note', 'white-space')).toBe('pre-wrap');
    expect(winningValue(styles, '.ms-dashboard-source-note', 'overflow-wrap')).toBe('anywhere');
  });
});
