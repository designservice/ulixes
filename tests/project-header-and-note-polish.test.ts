import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expectWinner } from './scoped-styles';
import { analyse, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
const appearanceSource = readFileSync(path.join(root, 'src/modals/folder-appearance-modal.ts'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

/* Parse the sheet once; every question below is asked of this model, never of
   the file's text. "The file mentions 52px somewhere after this comment" passes
   when the rule is dead and fails when a duplicate is removed — exactly
   backwards. "The winning height is 52px" is the fact the UI depends on. */
const sheet = analyse(styles);

type Declaration = { value: string; important: boolean; line: number; selector: string };

/** The value the browser uses for `key { property }`, or null. */
const winner = (key: string, property: string): string | null => winningValue(sheet, key, property);

/** The whole winning declaration, so a test can also pin WHICH rule wins. */
const winnerRule = (key: string, property: string): Declaration | null =>
  winningDeclaration(sheet, key, property) as Declaration | null;

/**
 * The winner among the declarations whose SELECTOR passes `accept`.
 *
 * css-cascade.mjs deliberately prints ancestor context and pseudo-class state
 * instead of inferring them, so every rule for a key competes — including hover
 * rules and other-mode rules that can never apply at the same time as the one
 * under test. A question about ONE state ("resting", "catalogue open", "not in
 * focus mode") therefore has to name the declarations it is asking about.
 * Entries are already cascade-sorted (importance → specificity → source order),
 * so the last accepted entry is the winner within that state.
 */
const winnerWhere = (
  key: string,
  property: string,
  accept: (selector: string) => boolean,
): Declaration | null => {
  const bucket = sheet.groups.get(`${key} {${property}}`) as { entries: Declaration[] } | undefined;
  const entries = (bucket?.entries ?? []).filter((entry) => accept(entry.selector));
  return entries.length ? (entries[entries.length - 1] as Declaration) : null;
};

/** Resting state: no hover/focus/active paint, and not the last-row exception. */
const resting = (selector: string) => !/:hover|:focus|:active|:last-child/.test(selector);

describe('Project header and Inspector note polish', () => {
  it('does not invent a Groups caption and keeps Project actions in the identity header', () => {
    const groupsSource = librarySource.slice(
      librarySource.indexOf('  private renderGroups('),
      librarySource.indexOf('  private renderProjectTree('),
    );
    expect(groupsSource).not.toContain("this.plugin.t('分组', 'Groups')");

    const headerSource = librarySource.slice(
      librarySource.indexOf('  private renderProjectHeader('),
      librarySource.indexOf('  private renderMissingProject('),
    );
    expect(headerSource).toContain("'odyssey-statistics'");
    expect(headerSource).toContain("'odyssey-export'");
    expect(headerSource).toContain('this.plugin.exportMarkdown({project: project.rootPath})');
    expect(headerSource).toContain("'f7-folder-plus'");
    expect(headerSource).toContain("this.plugin.t('项目菜单', 'Project menu')");
  });

  it('matches the Ulysses document toolbar action semantics', () => {
    expect(librarySource).toContain("this.iconButton('f7-list-filter'");
    expect(librarySource).toContain("this.iconButton('f7-square-pen'");
    expect(mainSource).toContain("setIcon(exportToggle, 'f7-square-arrow-up')");
    expect(mainSource).toContain("setIcon(findToggle, 'f7-search')");
    expect(mainSource).toContain("setIcon(inspectorToggle, 'f7-panel-right')");
  });

  it('keeps Edit Group confirmation outside the scrolling icon catalogue', () => {
    expect(appearanceSource).toContain("this.modalEl.createDiv({ cls: 'ms-icon-picker-footer' })");
    expect(appearanceSource).not.toContain("this.contentEl.createDiv({ cls: 'ms-icon-picker-footer' })");

    /* The catalogue flexes and clips; the footer never shrinks and never
       scrolls away with it. Both are cascade facts about the picker modal. */
    expect(winner('.modal-content', 'flex')).toBe('1 1 auto');
    expect(winner('.ms-icon-picker-footer', 'flex')).toBe('0 0 auto');

    /* overflow is state-scoped: a later rule opens the box up again for the
       NON-catalogue picker (`:not(.is-catalogue)` → visible). With the
       catalogue open — the state this test is about — clipping still wins. */
    const catalogueOverflow = winnerWhere('.modal-content', 'overflow', (s) => !/:not\(\.is-catalogue\)/.test(s));
    expect(catalogueOverflow?.value).toBe('hidden');
    expectWinner(catalogueOverflow, 'body .modal.ms-icon-picker-modal > .modal-content', 'hidden');

    /* .modal-content is a host class, so pin the owner of the winning rules:
       a global Obsidian rule taking over would be the regression. */
    expect(winnerRule('.modal-content', 'flex')?.selector).toContain('.ms-icon-picker-modal');
    expect(catalogueOverflow?.selector).toContain('.ms-icon-picker-modal');
    expect(winnerRule('.ms-icon-picker-footer', 'flex')?.selector).toContain('.ms-icon-picker-modal');
  });

  it('renders Notes as plain wrapped blocks separated by hairlines', () => {
    /* Wrapping and truncation — the part of the 0.7.28 pass that still wins. */
    expect(winnerWhere('.ms-dashboard-source-note', 'white-space', resting)?.value).toBe('pre-wrap');
    expect(winnerWhere('.ms-dashboard-source-note', 'max-height', resting)?.value).toBe('none');
    expect(winnerWhere('.ms-dashboard-source-note', 'text-overflow', resting)?.value).toBe('clip');
    expect(winnerWhere('.ms-dashboard-source-note', '-webkit-line-clamp', resting)?.value).toBe('unset');
    expect(winnerWhere('.ms-dashboard-source-note', 'overflow', resting)?.value).toBe('visible');
    expect(winnerWhere('.ms-dashboard-source-note', 'display', resting)?.value).toBe('block');

    /* Box treatment. NOTE: the 0.7.28 "plain block" values this test used to
       read out of the file (padding 7px 0 9px, border-radius 0, background
       transparent) are DEAD — the 0.7.31 Inspector pass re-cards the note with
       the same ancestors and higher specificity, so the browser never sees
       them. These are the values it does see. */
    expect(winnerWhere('.ms-dashboard-source-note', 'padding', resting)?.value).toBe('7px 8px');
    expect(winnerWhere('.ms-dashboard-source-note', 'border-radius', resting)?.value).toBe('6px');
    expect(winnerWhere('.ms-dashboard-source-note', 'background', resting)?.value).toBe(
      'color-mix(in srgb, var(--text-normal) 3%, transparent)',
    );

    /* The separator: the file mixes the `border` shorthand with the
       `border-bottom` longhand on this key, and the shorthand is what wins
       (L9502), so the hairline is asserted on the winning property. */
    expect(winnerWhere('.ms-dashboard-source-note', 'border', resting)?.value).toBe(
      '1px solid color-mix(in srgb, var(--text-normal) 8%, transparent)',
    );
    expect(winner('.ms-dashboard-source-note', 'border-bottom')).toBe(
      '1px solid color-mix(in srgb, var(--text-normal) 8%, transparent)',
    );
  });

  it('keeps the word capsule below Material and at the Ulysses control scale', () => {
    /* Focus mode floats the capsule at 18px and is the outright winner for
       `top`; outside focus mode the capsule still hangs below Material at
       a fixed distance from the common header. */
    const outsideFocus = winnerWhere('.ms-writing-tracker', 'top', (s) => !/manuscript-studio-focus/.test(s));
    expect(outsideFocus?.value).toBe('calc(var(--ms-editor-lift, 52px) + 14px)');
    expect(outsideFocus?.selector).toContain('.ms-writing-leaf');
    expect(winner('.ms-writing-tracker', 'top')).toBe('18px'); // focus mode, the only other claimant

    expect(winner('.ms-writing-tracker', 'height')).toBe('30px');
    expect(winner('.ms-writing-tracker', 'padding')).toBe('0 13px');
    expect(winner('.ms-writing-tracker', 'font-size')).toBe('12px');
    expect(winner('.ms-writing-tracker', 'line-height')).toBe('28px');

    /* The Material seam under the view header. The -5px/5px pair this test
       used to match is dead: four later passes with the identical selector
       settled on 4px. */
    expect(winner('.view-header::after', 'bottom')).toBe('-4px');
    expect(winner('.view-header::after', 'height')).toBe('4px');
    expect(winnerRule('.view-header::after', 'bottom')?.selector).toContain('.ms-material-sheet');
  });

  it('does not paint a floating mask behind the Project identity', () => {
    expect(winner('.ms-library-header', 'border-radius')).toBe('0');
    expect(winner('.ms-library-header', 'background')).toBe('transparent');
    expect(winner('.ms-library-header', 'box-shadow')).toBe('none');
    expect(winner('.ms-library-header', 'backdrop-filter')).toBe('none');
    expect(winnerRule('.ms-library-header', 'background')?.selector).toContain('.ms-project-structure-column');
  });
});
