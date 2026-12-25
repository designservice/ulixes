import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * the Inspector's counts read as sentences.
 *
 * The reference writes them "494 characters / 192 words / 48 sec average
 * reading time" — number in the sheet's ink, label grey behind it, left
 * aligned. Ours pinned the label left and the value right, which is a settings
 * table, not a count. The markup is untouched: the desktop row is the one
 * tests/desktop-untouched.test.ts holds still.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

describe('the phone Inspector writes its counts as sentences', () => {
  it('puts the number first without moving it in the markup', () => {
    const order = entriesFor('.ms-dashboard-metric strong', 'order')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(order.length).toBeGreaterThan(0);
    expect(order.every((entry) => entry.value.startsWith('-1'))).toBe(true);
  });

  it('lays the row out as a flex line, leaving the desktop grid contract alone', () => {
    /* Measured: the row is a GRID whose first track had eaten the row
       (`grid-template-columns: 304.09px 59.91px`), so reordering alone left the
       two halves at opposite edges with the sentence torn in half.
       Re-tracking the grid would have worked and would have cost the desktop
       its own contract: three committed tests assert that ONE
       grid-template-columns wins for this box so Created and Modified split
       identically, and the phone rule would have been the last writer. */
    const display = entriesFor('.ms-dashboard-metric', 'display')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(display.length).toBeGreaterThan(0);
    expect(display.every((entry) => entry.value.startsWith('flex'))).toBe(true);
    const columns = entriesFor('.ms-dashboard-metric', 'grid-template-columns');
    expect(columns.every((entry) => !/\.is-phone\b/.test(entry.selector))).toBe(true);
  });

  it('greys the label and leaves the desktop alone', () => {
    const label = entriesFor('.ms-dashboard-metric span', 'color')
      .filter((entry) => /\.is-phone\b/.test(entry.selector));
    expect(label.length).toBeGreaterThan(0);
    expect(label.every((entry) => entry.value.includes('--text-muted'))).toBe(true);
    for (const entry of label) expect(reachesDesktop(entry)).toBe(false);
  });
});
