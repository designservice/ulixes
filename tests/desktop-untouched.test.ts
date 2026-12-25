import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareToBaseline, desktopWinners, reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * The phone work must not move a pixel on the desktop.
 *
 * This holds the desktop half of the cascade still: for every
 * (selector group, property) pair it resolves the winner using ONLY the rules a
 * desktop window can see — no .is-mobile/.is-phone/.is-tablet selectors, no
 * phone-width media queries — and compares that to a committed baseline.
 *
 * A mobile rule that forgets its scope changes a desktop winner, and this test
 * says which one. Re-snapshot ONLY when a desktop change is the intent:
 *   node scripts/desktop-cascade.mjs --snapshot
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const baseline = JSON.parse(
  readFileSync(path.join(root, 'tests/fixtures/desktop-cascade-baseline.json'), 'utf8'),
) as Record<string, string>;

describe('desktop cascade is frozen while the phone layout is built', () => {
  it('resolves every desktop winner exactly as the baseline records it', () => {
    const { changed, removed, added, total } = compareToBaseline(styles, baseline);

    const report = [
      ...changed.map((c: { id: string; was: string; now: string }) =>
        `  CHANGED ${c.id}\n     was: ${c.was}\n     now: ${c.now}`),
      ...removed.map((r: { id: string; was: string }) => `  REMOVED ${r.id}  (was ${r.was})`),
    ].join('\n');

    /* `added` counts too: a property nothing set before, now set on a desktop
       element, is a desktop change. Properly scoped mobile rules never reach
       this list — reachesDesktop drops them before the winner is picked. */
    const addedReport = added.slice(0, 20).map((id: string) => `  ADDED   ${id}`).join('\n');

    expect(
      { changed: changed.length, removed: removed.length, added: added.length },
      [
        '',
        'A rule reached the DESKTOP cascade. Mobile work must be scoped to',
        '.is-mobile / .is-phone / .is-tablet, or to a phone-width media query.',
        '',
        [report, addedReport].filter(Boolean).join('\n'),
        '',
        `(${total} desktop winners in total.)`,
        'If a desktop change is intended: node scripts/desktop-cascade.mjs --snapshot',
        '',
      ].join('\n'),
    ).toEqual({ changed: 0, removed: 0, added: 0 });
  });

  it('knows which declarations a desktop window can see', () => {
    expect(reachesDesktop({ selector: '.ms-sheet-row', context: [] })).toBe(true);
    expect(reachesDesktop({ selector: 'body.is-mobile .ms-sheet-row', context: [] })).toBe(false);
    expect(reachesDesktop({ selector: 'body.is-phone .ms-sheet-row', context: [] })).toBe(false);
    expect(reachesDesktop({ selector: '.ms-sheet-row', context: ['@media (max-width: 520px)'] })).toBe(false);
    /* A wide breakpoint is a desktop concern — a narrow window is still a
       desktop window, and this test must not give phone rules a place to hide. */
    expect(reachesDesktop({ selector: '.ms-sheet-row', context: ['@media (max-width: 1400px)'] })).toBe(true);
  });

  it('covers the whole stylesheet, not a sample', () => {
    /* If this number collapses, the guard has stopped seeing the file and the
       test above would pass by accident. */
    expect(desktopWinners(styles).size).toBeGreaterThan(3500);
    expect(Object.keys(baseline).length).toBeGreaterThan(3500);
  });
});
