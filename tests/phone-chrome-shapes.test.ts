import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * Three things caught on the phone chrome, all of them a shape being painted
 * where the reference paints none.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

const phone = (key: string, property: string) =>
  entriesFor(key, property).filter((entry) => /\.is-phone\b/.test(entry.selector));

describe('the phone chrome paints one shape per control', () => {
  it.each(['.ms-sheet-title-line', '.ms-sheet-preview', '.ms-sheet-created-stamp'])(
    'bounds %s for every document type, including search matches', key => {
      const line = phone(key, 'max-width').filter(entry => entry.selector.includes('.ms-sheet-main >'));
      expect(line.at(-1)?.value).toBe('100%');
      for (const entry of line) {
        expect(entry.selector).not.toContain('.is-native-document');
        expect(reachesDesktop(entry)).toBe(false);
      }
    },
  );

  it('lets short phone tags fit beside longer ones', () => {
    expect(phone('.ms-sheet-keywords', 'grid-auto-columns').at(-1)?.value).toBe('minmax(0, max-content)');
  });

  it('wraps unbroken project names and previews within the phone line budget', () => {
    expect(styles).toMatch(/body\.is-phone [^{]*\.ms-project-title > h2\s*\{[^}]*overflow-wrap: anywhere;/);
    expect(styles).toMatch(/body\.is-phone [^{]*:is\(\.ms-sheet-preview, \.ms-sheet-body-preview\)\s*\{[^}]*overflow-wrap: anywhere;/);
  });

  it('limits the native header mask fix to the mounted Ulixes settings page', () => {
    const scope = '.modal.mod-settings:has(.manuscript-studio-settings > :is(.setting-group,.ms-file-header))';
    expect(styles).toContain(scope + '\n  > .modal-header .modal-setting-back-button::after');
    expect(styles).toContain(scope + '\n  > :is(.modal-header-button,.modal-close-button)::after');
  });

  it('keeps theme actions touchable and confirmation actions outside the scrolling message', () => {
    expect(styles).toMatch(/body\.is-mobile \.manuscript-studio-settings \.ms-theme-links :is\(\.ms-theme-pick,a\)\s*\{min-height:44px/);
    expect(styles).toMatch(/body\.is-phone \.modal\.ms-confirm-dialog p\s*\{[^}]*overflow-y: auto;/);
    expect(styles).toMatch(/body\.is-phone \.modal\.ms-confirm-dialog \.ms-confirm-actions\s*\{[^}]*flex-shrink: 0;/);
  });

  it('matches the Base and Canvas header to the phone background', () => {
    const fill = phone('.view-header', 'background')
      .filter(entry => entry.selector.includes('.ms-native-document-leaf > .view-header'));
    expect(fill.at(-1)?.value).toMatch(/^var\(--background-primary\)/);
    for (const entry of fill) expect(reachesDesktop(entry)).toBe(false);
  });

  it('stops the editor action row wrapping its one disc in a second pill', () => {
    /* Two pills looked stacked on each other. Measured: a 48×44 rounded rectangle at radius
       17 with a 40×40 disc inside it. The capsule dates from when this row
       held Find AND the Inspector; both moved to the bottom bar. */
    const fill = phone('.view-actions', 'background')
      .filter((entry) => /ms-writing-leaf/.test(entry.selector));
    expect(fill.length).toBeGreaterThan(0);
    expect(fill[fill.length - 1].value.startsWith('none')).toBe(true);
    const radius = phone('.view-actions', 'border-radius')
      .filter((entry) => /ms-writing-leaf/.test(entry.selector));
    expect(radius[radius.length - 1].value.startsWith('0')).toBe(true);
    for (const entry of [...fill, ...radius]) expect(reachesDesktop(entry)).toBe(false);
  });

  it('draws that disc as a circle, like the modal pass did for its own', () => {
    const corner = phone('.ms-sheet-more-toggle', 'corner-shape');
    expect(corner.length).toBeGreaterThan(0);
    expect(corner.every((entry) => entry.value.startsWith('round'))).toBe(true);
  });

  it('keeps hover from painting a disc into an empty slot', () => {
    /* A pill was left behind on hover. `:empty` said "a hole in the bar, not a
       disc" at (0,4,1); the hover rule matched the same hole at the same
       (0,4,1) and later in the file, so the pointer conjured one.
       The guard carries the hover with it and goes LAST — putting `:not(:empty)`
       on the hover rule itself also worked and took the last word off the
       `:has(> button:focus)` rule below it, which the cascade gate caught. */
    const hover = entriesFor('.ms-phone-bar-slot', 'background')
      .filter((entry) => entry.selector.includes(':hover'));
    expect(hover.length).toBeGreaterThan(0);
    const guard = hover.filter((entry) => entry.selector.includes(':empty:hover'));
    expect(guard).toHaveLength(1);
    expect(guard[0].value.startsWith('transparent')).toBe(true);
    // It must outrank the plain hover rule, which means coming after it.
    expect(hover.indexOf(guard[0])).toBe(hover.length - 1);
  });

  it('lines the Inspector captions up with the rows beneath them', () => {
    /* The left alignment read as odd — and it was the caption rule. The panel
       already insets everything by 16px, so another 16px put the caption at
       x=32 over content at x=16. */
    const indent = phone('.ms-dashboard-section-heading', 'padding-left');
    expect(indent.length).toBeGreaterThan(0);
    expect(indent.every((entry) => entry.value.startsWith('0'))).toBe(true);
  });
});
