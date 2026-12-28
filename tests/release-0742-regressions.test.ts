import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expectWinner } from './scoped-styles';
import { explain, winningDeclaration, winningValue } from '../scripts/css-cascade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const main = readFileSync(path.join(root, 'src/main.ts'), 'utf8');
const releaseMarker = '0.7.42 — ABSOLUTE FINAL 47–53 UI contract';

/**
 * Every competing declaration for `key { property }`, weakest → strongest.
 * `analyse()` has already ordered each bucket by importance, then specificity,
 * then source order, so the last element is the one the browser uses.
 */
const competing = (key: string, property: string) =>
  explain(styles, key, property)
    .filter((bucket: { key: string }) => bucket.key === key)
    .flatMap((bucket: { entries: Array<{ selector: string; value: string; important: boolean }> }) => bucket.entries);

/** The strongest declaration among the rules whose selector passes `matches`. */
const strongestWhere = (key: string, property: string, matches: (selector: string) => boolean) =>
  competing(key, property).filter((entry) => matches(entry.selector)).at(-1) ?? null;

const findState = (selector: string) =>
  selector.includes('ms-find-open') || selector.includes('document-search-container');

describe('0.7.42 toolbar, goal, focus and source material regressions', () => {
  it('ships the new release after the physical final cascade marker', () => {
    // Source-order contract, kept as text on purpose: these two assertions are
    // about the file's release ledger (the 0.7.42 comment exists, and 0.7.43
    // was appended after it), not about anything the browser resolves.
    const markerIndex = styles.lastIndexOf(releaseMarker);
    expect(markerIndex).toBeGreaterThan(0);
    expect(styles.indexOf('0.7.43 — ABSOLUTE FINAL', markerIndex + releaseMarker.length)).toBeGreaterThan(markerIndex);

    // The structure tint the light theme actually resolves to. 0.7.42 writes
    // `color-mix(in srgb, #f6f6f6 88%, transparent)` under this exact selector,
    // but 0.7.46 repeats the identical selector further down, so the browser
    // never sees the 0.7.42 value — asserting on it only proved it was written.
    const structure = winningDeclaration(styles, '.manuscript-light.theme-light', '--ms-ulysses-structure');
    expect(structure?.selector).toBe('body.theme-light.manuscript-light');
    expect(structure?.value).toBe('color-mix(in srgb, #f7f7f7 94%, transparent)');
  });

  it('places the Material rule beneath the toolbar', () => {
    const materialSelector = 'body.manuscript-light .ms-writing-leaf.ms-material-sheet .view-header::after';

    const bottom = winningDeclaration(styles, '.view-header::after', 'bottom');
    expect(bottom?.selector).toBe(materialSelector);
    expect(bottom?.value).toBe('-4px');
    expect(bottom).toMatchObject({ important: false, context: [] });

    const height = winningDeclaration(styles, '.view-header::after', 'height');
    expect(height?.selector).toBe(materialSelector);
    expect(height?.value).toBe('4px');
    expect(height).toMatchObject({ important: false, context: [] });

    // The legacy whole-leaf Material bar is retired: `.ms-material-sheet::before`
    // only ever ships as `.ms-writing-leaf.ms-material-sheet::before`, which is
    // where the analyser keys it.
    const legacyBar = winningDeclaration(styles, '.ms-material-sheet.ms-writing-leaf::before', 'display');
    expect(legacyBar?.value).toBe('none');
    expectWinner(legacyBar, 'body.manuscript-light .ms-writing-leaf.ms-material-sheet::before', 'none');
  });

  it('keeps goal and word controls separate and removes them during Find', () => {
    // With Find closed, `[hidden]` is the strongest display rule the goal
    // indicator has, so the attribute really does collapse it.
    const hiddenGoal = strongestWhere('.ms-writing-goal-indicator', 'display', (selector) => !findState(selector));
    expect(hiddenGoal?.selector).toContain('.ms-writing-goal-indicator[hidden]');
    expect(hiddenGoal?.value).toBe('none');
    expectWinner(hiddenGoal, 'body.manuscript-light .ms-writing-leaf .ms-writing-goal-indicator[hidden]', 'none');

    // Word tracker steps aside for the goal ring. The winner is the
    // `:has(.ms-writing-goal-indicator:not([hidden]))` half of the 0.7.42
    // comma list; its `.ms-has-goal` twin is outranked by it.
    /* Focus mode places the tracker with its own, now leaf-scoped rule; this
       contract is about the ordinary editor, so read the strongest rule that is
       not a focus-mode one. */
    const trackerRight = strongestWhere(
      '.ms-writing-tracker',
      'right',
      (selector) => !selector.includes('manuscript-studio-focus'),
    );
    expect(trackerRight?.selector).toContain(':has(.ms-writing-goal-indicator:not([hidden]))');
    expect(trackerRight?.value).toBe('52px');
    expect(trackerRight).toMatchObject({
      selector: 'body.manuscript-light .ms-writing-leaf:has(.ms-writing-goal-indicator:not([hidden])) .ms-writing-tracker',
      important: false, context: [],
    });

    // The phone hides the tracker even when Find is closed. Test the
    // desktop Find rules here. The phone has its own coverage.
    const trackerDuringFind = strongestWhere('.ms-writing-tracker', 'display', s => !s.includes('.is-phone'));
    expect(findState(String(trackerDuringFind?.selector))).toBe(true);
    expect(trackerDuringFind?.selector).toContain(':is(.ms-find-open, :has(.document-search-container))');
    expectWinner(trackerDuringFind, 'body.manuscript-light .ms-writing-leaf:is(.ms-find-open, :has(.document-search-container)) .ms-writing-tracker', 'none');
    expect(trackerDuringFind?.value).toBe('none');

    const goalDuringFind = winningDeclaration(styles, '.ms-writing-goal-indicator', 'display');
    expect(findState(String(goalDuringFind?.selector))).toBe(true);
    expectWinner(goalDuringFind, 'body.manuscript-light .ms-writing-leaf:has(.document-search-container:not(.is-hidden)) .ms-writing-goal-indicator', 'none');
    expect(goalDuringFind?.value).toBe('none');

    expect(main).toContain("leaf.view.containerEl.toggleClass('ms-find-open', findOpen)");
  });

  it('uses a share/export glyph and one measured toolbar control system', () => {
    expect(main).toContain("setIcon(exportToggle, 'f7-square-arrow-up')");

    const navWidth = winningDeclaration(styles, '.view-header-nav-buttons', 'width');
    expect(navWidth?.value).toBe('66px');
    expect(navWidth?.important).toBe(false);
    expect(navWidth?.selector).toBe('body.manuscript-light .ms-writing-leaf .view-header-nav-buttons');

    const navColumns = winningDeclaration(styles, '.view-header-nav-buttons', 'grid-template-columns');
    expect(navColumns?.value).toBe('repeat(2, 32px)');
    expect(navColumns?.important).toBe(false);
    expect(navColumns?.selector).toBe('body.manuscript-light .ms-writing-leaf .view-header-nav-buttons');
    /* The immersive popout hides this capsule entirely; this contract is about
       the ordinary window, so read the strongest non-popout rule. */
    const navDisplay = strongestWhere(
      '.view-header-nav-buttons',
      'display',
      (selector) => !selector.includes('manuscript-studio-popout')
        // Only the native sibling behind the active Ulixes capsule is hidden.
        && !selector.includes('.ms-visit-nav ~')
        && !selector.includes('is-phone'),
    );
    expect(navDisplay?.value).toBe('grid');
  });

  it('keeps focus mode visibly reversible', () => {
    expect(main).toContain("if (event.key === 'Escape' && (this.focusMode || this.mainDocument.body.hasClass('manuscript-studio-focus')))");
    expect(main).toContain("focusToggle.setAttribute('aria-pressed', String(this.focusMode))");
    expect(main).not.toContain("cls: 'ms-focus-exit-button'");

    // The stylesheet alternates inline-flex and none for this button at one
    // specificity; the cascade — not the 0.7.46 slice — decides which survives.
    const exitButton = winningDeclaration(styles, '.ms-focus-exit-button', 'display');
    expect(exitButton?.value).toBe('none');
    expectWinner(exitButton, '.ms-focus-exit-button', 'none');
  });
});
