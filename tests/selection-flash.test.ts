import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Clicking one row used to flash the OLD row blue before the selection moved.
 *
 * The cause was two things happening in the wrong order. A pointerdown sets the
 * focus zone, and the focus zone decides whether the selected row is painted
 * with the soft grey or the solid blue. The selection itself only moved on
 * click. So between the two events the row that was still selected — the old
 * one — was repainted from grey to blue, and only then did the blue jump.
 *
 * These tests pin both halves: the stylesheet really does key the selection
 * colour off the focus zone (so the ordering matters), and the pointerdown
 * handler really does move the selection before it sets the zone.
 */

const root = path.resolve(__dirname, '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const mainSource = readFileSync(path.join(root, 'src/main.ts'), 'utf8');

const pointerDownHandler = (() => {
  const start = mainSource.indexOf("scope.registerDomEvent(owner, 'pointerdown'");
  const end = mainSource.indexOf("scope.registerDomEvent(owner, 'keydown'", start);
  return mainSource.slice(start, end);
})();

describe('the selected row does not flash on its way out', () => {
  it('paints the selection differently depending on the focus zone', () => {
    /* If these two ever resolve to the same colour the flash cannot happen —
       and this test becomes the reason someone can safely simplify the
       handler. While they differ, the ordering below is load-bearing. */
    /* The two rules are mutually exclusive at runtime — one needs the zone
       class, the other its absence — so neither "wins" in a flat cascade; read
       each block on its own terms. */
    const focused = [...styles.matchAll(
      /body\.manuscript-light\.ms-focus-zone-sheet-list[^{]*\.ms-sheet-row\.is-active[^{]*\{([^}]*)\}/g,
    )].map((match) => match[1]).join('\n');
    expect(focused).toContain('--ms-ulysses-blue-selection');

    const unfocused = [...styles.matchAll(
      /body\.manuscript-light:not\(\.ms-focus-zone-sheet-list\)[^{]*\.ms-sheet-row\.is-active[^{]*\{([^}]*)\}/g,
    )].map((match) => match[1]).join('\n');
    expect(unfocused).toContain('--ms-ulysses-soft-selection');
  });

  it('moves the painted selection before it changes the focus zone', () => {
    expect(pointerDownHandler).toContain('moveVisibleSheetSelection');
    expect(pointerDownHandler).toContain("setWriterFocusZone('sheet-list')");

    const move = pointerDownHandler.indexOf('moveVisibleSheetSelection');
    const zone = pointerDownHandler.indexOf("setWriterFocusZone('sheet-list')");
    expect(move).toBeGreaterThan(-1);
    expect(move).toBeLessThan(zone);
  });

  it('only claims the selection for a primary-button press on a row', () => {
    /* A right-click opens the row's menu without stealing the selection, and a
       press on the pane's empty space leaves the selection where it is. */
    expect(pointerDownHandler).toContain('event.button === 0');
    expect(pointerDownHandler).toContain(".ms-sheet-row[data-sheet-path]");
    expect(pointerDownHandler).toMatch(/if \(path\) this\.moveVisibleSheetSelection\(path\)/);
  });

  it('exposes the move on the view without a repository round-trip', () => {
    const librarySource = readFileSync(path.join(root, 'src/views/library-view.ts'), 'utf8');
    const method = librarySource.slice(
      librarySource.indexOf('moveVisibleSelection(path: string): boolean'),
      librarySource.indexOf('private activateVisibleDocument'),
    );
    expect(method).toContain('return this.activateVisibleDocument(path, false)');
    expect(method).not.toContain('await');
    expect(method).not.toContain('refresh');
  });
});
