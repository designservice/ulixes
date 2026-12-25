import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyse } from '../scripts/css-cascade.mjs';
import { reachesDesktop } from '../scripts/desktop-cascade.mjs';

/**
 * The handle could not actually be grabbed.
 *
 * The bar was a pseudo-element, and a pseudo takes no pointer of its own, so
 * there was nothing to grab even in principle — an iOS sheet drags, the reference draws
 * the handle, and the affordance was promising something that did not exist.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');

const entriesFor = (key: string, property: string): Array<{ selector: string; value: string }> =>
  analyse(styles).groups.get(`${key} {${property}}`)?.entries ?? [];

const phone = (key: string, property: string) =>
  entriesFor(key, property).filter((entry) => /\.is-phone\b/.test(entry.selector));

describe('the Inspector sheet can actually be dragged shut', () => {
  it('mounts a real node, because a pseudo-element takes no pointer', () => {
    expect(mainSource).toContain('private mountPhoneSheetHandle(');
    expect(mainSource).toMatch(/mountPhoneSheetHandle\([\s\S]{0,200}?if \(!Platform\.isPhone\) return;/);
    expect(mainSource).toContain("cls: 'ms-phone-sheet-handle'");
    // Once per sheet, however often the Inspector is raised.
    expect(mainSource).toContain("inner.querySelector('.ms-phone-sheet-handle')");
    // Labelled in both languages, like every other control.
    expect(mainSource).toMatch(/this\.t\('向下拖动关闭', 'Drag down to close'\)/);
  });

  it('paints nothing — the host still draws its own bar', () => {
    /* Two bars were on screen when the plugin drew its own over the host's.
       The strip is invisible and only catches the gesture. */
    const fill = phone('.ms-phone-sheet-handle', 'background');
    expect(fill.length).toBeGreaterThan(0);
    expect(fill.every((entry) => entry.value.startsWith('transparent'))).toBe(true);
    // A 5px bar with a 28px grab.
    const height = phone('.ms-phone-sheet-handle', 'height');
    expect(height.every((entry) => entry.value.startsWith('28px'))).toBe(true);
    // The browser must not steal the gesture for a scroll.
    const touch = phone('.ms-phone-sheet-handle', 'touch-action');
    expect(touch.every((entry) => entry.value.startsWith('none'))).toBe(true);
    for (const entry of [...fill, ...height, ...touch]) expect(reachesDesktop(entry)).toBe(false);
  });

  it('follows the finger down only, and commits past a threshold', () => {
    const gesture = mainSource.slice(
      mainSource.indexOf('private mountPhoneSheetHandle('),
      mainSource.indexOf('async toggleDashboard('),
    );
    // Downward only: an iOS sheet does not stretch upward.
    expect(gesture).toContain('Math.max(0, event.clientY - startY)');
    expect(gesture).toContain('setPointerCapture');
    // Cancel must settle too, or a lost pointer leaves the sheet mid-drag.
    expect(gesture).toContain("addEventListener('pointercancel', release)");
    expect(gesture).toMatch(/const COMMIT = \d+;/);
    /* Closing from where the finger left it: the standard slide starts at the
       top, so re-running it would snap the sheet up before dropping it. */
    expect(gesture).toContain('this.inspectorSlideHandledByDrag = true;');
    expect(mainSource).toContain('if (!draggedShut) this.slidePhoneInspector');
    /* Carried on a one-shot field rather than a parameter: two committed
       contracts locate this method by the exact text `  closeDashboard(): void`,
       and widening the signature hid it from both. */
    expect(mainSource).toContain('  closeDashboard(): void');
  });
});
