import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * The left and right gaps should be the same size, as they used to be.
 *
 * They were. `.ms-sheet-row` is `width: calc(100% - 8px)` with `margin: 0 4px`
 * — the 8px it gives up is the 4px it takes back on each side, and the pair is
 * symmetric. The phone zeroed the margin and left the width alone, so the row
 * sat flush left and lost 8px off its right edge only.
 *
 * Measured live at 393pt before: heading 16/17, row 16/25, text 32/41 — and
 * 32/41 is the pair in the report. After: 16/17, 16/17, 32/33.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

describe('desktop rows beside the full-height Library', () => {
  it('keeps the same insets with the sidebar open or collapsed', () => {
    expect(entriesFor('.ms-sheet-row', 'margin-left')
      .filter(entry => entry.selector.includes('is-left-sidedock-open'))).toHaveLength(0);
    expect(entriesFor('.ms-sheet-row', 'margin-inline')
      .some(entry => entry.value.startsWith('var(--ms-row-inset)'))).toBe(true);
  });
});

describe('a phone row keeps the same gutter on both sides', () => {
  it('restores the width the phone margin reset left behind', () => {
    const widths = entriesFor('.ms-sheet-row', 'width');
    const phone = widths.filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(phone.length).toBeGreaterThan(0);
    expect(phone.every((entry) => entry.value.startsWith('100%'))).toBe(true);
    // The desktop keeps calc(100% - 8px); it still has the 4px margins.
    for (const entry of phone) expect(reachesDesktop(entry)).toBe(false);
  });

  it('keeps the pair together — width and margin are set by the same scope', () => {
    /* The bug was half a pair: whoever resets one must reset the other, or the
       row is 8px short on one side only. */
    const margins = entriesFor('.ms-sheet-row', 'margin')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(margins.length).toBeGreaterThan(0);
    expect(margins.every((entry) => entry.value.startsWith('0'))).toBe(true);
  });
});

describe('the desktop gate can read a negation', () => {
  it('does not mistake body:not(.is-mobile) for a phone rule', () => {
    /* `reachesDesktop` asked "does this selector mention .is-mobile" — and
       `body:not(.is-mobile)`, which is how a desktop-only rule is written here,
       mentions it. Over 300 rules were read as "phone" and skipped, so the gate
       reported 0/0/0 on files it had never looked at. Lifting the blind spot
       revealed 366 winners it had never recorded and corrected 75 it had
       recorded wrongly — every one of them traced to a negated mobile class,
       and three were confirmed against the running app. */
    expect(reachesDesktop({ selector: 'body:not(.is-mobile) .x' })).toBe(true);
    expect(reachesDesktop({ selector: 'body:not(.is-phone) .x' })).toBe(true);
    // A real phone rule still reads as one, negation elsewhere or not.
    expect(reachesDesktop({ selector: 'body.is-phone .x' })).toBe(false);
    expect(reachesDesktop({ selector: 'body.is-phone .x:not(.y)' })).toBe(false);
    expect(reachesDesktop({ selector: 'body.is-mobile :not(.is-phone) .x' })).toBe(false);
    // Nested parens inside the negation are stripped too, not left half-eaten.
    expect(reachesDesktop({ selector: 'body:not(.is-mobile, .is-tablet) .x' })).toBe(true);
    // The width gate is untouched.
    expect(reachesDesktop({ selector: '.x', context: ['@media (max-width: 400px)'] })).toBe(false);
  });
});
