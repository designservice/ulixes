import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * the find bar sits at the foot of the screen, above the keyboard.
 *
 * The reference floats three pieces over the manuscript — a filled accent ✓ at
 * the left, the field, a Previous/Next capsule at the right — in exactly the
 * places the phone editor bar keeps its own disc and capsule. Ours was a strip
 * docked under the nav, which puts the field as far from the keyboard as the
 * screen allows.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

const phone = (key: string, property: string) =>
  entriesFor(key, property).filter((entry) => /\.is-phone\b/.test(entry.selector));

describe('the phone find bar rides the keyboard', () => {
  it('does NOT move itself to the foot — that regressed on hardware', () => {
    /* On a real device, opening find and raising the keyboard made the find controls disappear.
       Anchoring the bar to `--keyboard-height` reads correctly in the emulator,
       where that variable is always 0, and this environment has no software
       keyboard to prove the other half. The positioning is out until it can be
       verified on hardware; everything below is independent of it. */
    expect(phone('.document-search-container', 'position')).toHaveLength(0);
    expect(phone('.document-search-container', 'bottom')).toHaveLength(0);
    const chrome = phone('.document-search-container', 'background');
    expect(chrome.length).toBeGreaterThan(0);
    for (const entry of chrome) expect(reachesDesktop(entry)).toBe(false);
  });

  it('puts the commit first and fills it, the way the reference does', () => {
    const order = phone('.document-search-close-button', 'order');
    expect(order.length).toBeGreaterThan(0);
    expect(order.every((entry) => entry.value.startsWith('-1'))).toBe(true);
    const fill = phone('.document-search-close-button', 'background');
    expect(fill.every((entry) => entry.value.includes('--interactive-accent'))).toBe(true);
    // A disc, not the app-wide squircle.
    const corner = phone('.document-search-close-button', 'corner-shape');
    expect(corner.every((entry) => entry.value.startsWith('round'))).toBe(true);
    /* CSS cannot swap a glyph, so the host's ✕ becomes the reference's ✓ in
       the source — and says so in both languages. */
    expect(mainSource).toContain('private dressPhoneFindBar(');
    expect(mainSource).toMatch(/dressPhoneFindBar\([\s\S]{0,200}?if \(!Platform\.isPhone\) return;/);
    expect(mainSource).toContain("setIcon(close, 'f7-check')");
    expect(mainSource).toMatch(/this\.t\('完成查找', 'Done searching'\)/);
  });

  it('gathers Previous and Next into one capsule on the same baseline', () => {
    const height = phone('.document-search-buttons', 'height');
    expect(height.length).toBeGreaterThan(0);
    expect(height.every((entry) => entry.value.startsWith('44px'))).toBe(true);
    const raised = phone('.document-search-buttons', 'background');
    expect(raised.every((entry) => entry.value.includes('--raised-background'))).toBe(true);
  });

  it('stands the editor bar down while Find is up', () => {
    /* On a real device with the keyboard up, the bar's two pieces sit on
       top of the find row. The bar is positioned against its leaf and the
       keyboard shrinks that leaf, so "the bottom" climbs the screen with it.
       This does not chase where the bar went — the reference shows ✓, the
       field and Previous/Next during a search and no bottom bar at all, so the
       bar stands down. That removes the overlap whatever the keyboard does,
       and needs no measurement this emulator cannot make. */
    const hidden = phone('.ms-phone-editor-bar', 'display')
      .filter((entry) => entry.selector.includes('ms-find-open'));
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden.every((entry) => entry.value.startsWith('none'))).toBe(true);
    for (const entry of hidden) expect(reachesDesktop(entry)).toBe(false);
  });
});

it('keeps native Find untouched and never animates the editor layout', () => {
  const show = mainSource.slice(mainSource.indexOf('private openPhoneFindBar('),
    mainSource.indexOf('private scheduleWritingLeafClassSync('));
  expect(show).toContain("!bar.closest('.ms-writing-leaf')");
  expect(show).not.toMatch(/scrollHeight|height:|ms-clip-transition/);
});
