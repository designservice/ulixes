import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * the Inspector's lists are grouped cards.
 *
 * The reference stacks OUTLINE, LINKS and MEDIA as an iOS grouped table — a
 * small grey caption, then a rounded card whose rows are divided by an inset
 * hairline. Ours ran them flat down the sheet, so the sections read as one
 * undivided column.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

const phone = (key: string, property: string) =>
  entriesFor(key, property).filter((entry) => /\.is-phone\b/.test(entry.selector));

describe('the phone Inspector groups its lists into cards', () => {
  it('carries the host’s own card fill and radius', () => {
    for (const list of ['.ms-dashboard-outline', '.ms-dashboard-links']) {
      const fill = phone(list, 'background');
      expect(fill.length, list).toBeGreaterThan(0);
      expect(fill.every((entry) => entry.value.includes('--interactive-normal'))).toBe(true);
      const radius = phone(list, 'border-radius');
      expect(radius.every((entry) => entry.value.includes('--touch-radius-xxs'))).toBe(true);
      for (const entry of [...fill, ...radius]) expect(reachesDesktop(entry)).toBe(false);
    }
  });

  it('lets the rows breathe past the desktop clamp', () => {
    /* Measured twice: a desktop rule pins these rows at `height: 20px
       !important` and, behind it, `max-height: 20px`. Overriding the height
       alone changed nothing on screen — which is what forced a second look at the
       browser for the second one. */
    const height = phone('.ms-dashboard-outline li', 'height');
    expect(height.length).toBeGreaterThan(0);
    expect(height.every((entry) => entry.value.startsWith('auto'))).toBe(true);
    const clamp = phone('.ms-dashboard-outline li', 'max-height');
    expect(clamp.length).toBeGreaterThan(0);
    expect(clamp.every((entry) => entry.value.startsWith('none'))).toBe(true);
  });

  it('insets the divider so it parts the labels, not the card', () => {
    const left = phone('.ms-dashboard-outline li:not(:last-child)::after', 'left');
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((entry) => /^\d/.test(entry.value))).toBe(true);
    const fill = phone('.ms-dashboard-outline li:not(:last-child)::after', 'background');
    expect(fill.every((entry) => entry.value.includes('--menu-divider-color'))).toBe(true);
  });

  it('leaves the Media strip alone, because ours is not the reference’s list', () => {
    /* The reference is a vertical list of "Image" rows; ours is a horizontal strip of
       thumbnails. Carding a sideways strip would only box it, and replacing it
       with text would throw the previews away — a separate call, not this pass's. */
    expect(phone('.ms-dashboard-attachments', 'background')).toHaveLength(0);
    expect(phone('.ms-dashboard-attachments li', 'padding')).toHaveLength(0);
  });
});
