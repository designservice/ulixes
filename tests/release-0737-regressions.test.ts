import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyse, explain, winningDeclaration } from '../scripts/css-cascade.mjs';
import { scopedStyles } from './scoped-styles';
import { extractExternalLinks } from '../src/views/dashboard-view';

const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const finalMarker = '0.7.37 — authoritative resizable Ulysses workbench';
const finalStyles = styles.slice(styles.lastIndexOf(finalMarker));

/* Parse the sheet once; every helper below reads this model. A rule is only a
   contract if it WINS — "the file mentions 52px after this comment" is a fact
   about the text, and de-duplicating dead declarations changes that without
   changing a single pixel. */
const cascade = analyse(styles);
const expectScoped = scopedStyles(cascade);

type Decl = {
  value: string;
  important: boolean;
  line: number;
  selector: string;
  specificity: [number, number, number];
};

/* Every declaration competing for one (key, property), already sorted
   weakest → strongest by the cascade (importance, then specificity, then
   source order). */
const stack = (key: string, property: string): Decl[] =>
  explain(cascade, key, property)
    .filter((bucket: { key: string }) => bucket.key === key)
    .flatMap((bucket: { entries: Decl[] }) => bucket.entries);

/* The analyser prints pseudo-class state rather than inferring it, so "what
   paints a SELECTED row" is answered by narrowing the stack to the rules that
   can apply in that state and letting the cascade order pick the winner.
   :not() arguments are read as requirements the state must NOT satisfy. */
const SELECTED = /is-active|aria-current|aria-selected/u;
const stateOf = (selector: string) => {
  const excluded = Array.from(selector.matchAll(/:not\(([^()]*)\)/gu), (m) => m[1]).join(' ');
  const required = selector.replace(/:not\([^()]*\)/gu, '');
  return {
    needsHover: /:hover/u.test(required),
    needsSelected: SELECTED.test(required),
    refusesSelected: SELECTED.test(excluded),
  };
};
type State = ReturnType<typeof stateOf>;
const winnerWhen = (key: string, property: string, applies: (state: State) => boolean): Decl | null => {
  const live = stack(key, property).filter((entry) => applies(stateOf(entry.selector)));
  return live.length ? live[live.length - 1] : null;
};

/* The three states this list distinguishes. A rule with no state requirement
   applies in all of them. */
const resting = (s: State) => !s.needsHover && !s.needsSelected;
const hovered = (s: State) => !s.needsSelected;
const selected = (s: State) => !s.needsHover && !s.refusesSelected;

describe('0.7.37 authoritative Ulysses workbench', () => {
  it('keeps the current release cascade physically last', () => {
    expect(styles.lastIndexOf(finalMarker)).toBeGreaterThan(styles.lastIndexOf('0.7.35 —'));
    expect(finalStyles).not.toMatch(/\/\* 0\.7\.(?:[0-2]\d|3[0-6])\s+—/u);
  });

  it('does not lock the native Library or Sheet List dimensions', () => {
    const lockedPaneBlocks = Array.from(finalStyles.matchAll(/([^{}]+)\{([^{}]*)\}/gu))
      .filter(([, selectors]) => (
        selectors.includes('ms-library-tabs') || selectors.includes('ms-sheet-list-tabs')
      ))
      .filter(([, selectors]) => !selectors.includes('workspace-leaf-resize-handle'))
      // A 100%-relative width keeps the pane resizable; only fixed tracks lock it.
      .filter(([, , declarations]) => /(?:^|\n)\s*(?:width|flex-basis)\s*:(?!\s*calc\(100%)/u.test(declarations));
    expect(lockedPaneBlocks).toEqual([]);
    expect(finalStyles).toMatch(/workspace-leaf-resize-handle[\s\S]*?cursor:\s*col-resize;/u);
    expectScoped('body:not(.is-mobile):is(.manuscript-studio-notes-mode, .manuscript-studio-project-mode) .workspace-split > .workspace-leaf-resize-handle[data-ms-layout~="before-pane"]:is([data-ms-layout~="library-tabs"], [data-ms-layout~="sheet-tabs"])', 'cursor', 'col-resize');
  });

  it('uses one aligned sheet-list surface and no hover menu gutter', () => {
    // The later zero shorthand supersedes the earlier 8px side insets at equal specificity.
    const columnPadding = winningDeclaration(cascade, '.ms-project-sheets-column', 'padding');
    expect(columnPadding?.value).toBe('0');
    expect(columnPadding?.important).toBe(false);

    /* 0.7.37 aligned the group heading by bleeding it past the list padding
       (width: calc(100% + 24px); margin: 0 -12px). Both declarations are dead:
       a later pass re-aligned heading and rows on one SHARED inset instead, which
       is the same contract expressed the other way round — the heading box and
       the row box start on the same edge. That shared --ms-row-inset is the
       thing worth asserting. */
    const headingWidth = winningDeclaration(cascade, '.ms-sheet-group-heading', 'width');
    expect(headingWidth?.value).toBe('auto');
    expect(headingWidth?.important).toBe(false);
    /* Inline margin, not the `margin` shorthand: margin-inline is written later
       at equal specificity, so it is the longhand the browser uses. */
    expect(winningDeclaration(cascade, '.ms-sheet-group-heading', 'margin-inline')?.value)
      .toBe('var(--ms-row-inset, 10px)');
    expect(winningDeclaration(cascade, '.ms-sheet-row', 'margin-inline')?.value)
      .toBe('var(--ms-row-inset)');

    /* No hover menu gutter: neither half of the row's trailing control cluster
       is displayed, at rest or on hover, so the title and excerpt keep the full
       navigator width. */
    for (const control of ['.ms-sheet-actions', '.ms-more-button']) {
      expect(winnerWhen(control, 'display', resting)?.value).toBe('none');
      expect(winnerWhen(control, 'display', hovered)?.value).toBe('none');
    }

    /* Selection is the quiet 14% wash of the text colour, and the system blue
       never wins in any state the list distinguishes. */
    const selectedRow = winnerWhen('.ms-sheet-row', 'background', selected);
    expect(selectedRow?.value).toBe('color-mix(in srgb, var(--text-normal) 14%, transparent)');
    expect(selectedRow?.important).toBe(false);
    for (const state of [resting, hovered, selected]) {
      const paint = winnerWhen('.ms-sheet-row', 'background', state);
      expect(paint).not.toBeNull();
      expect(paint?.value).not.toContain('#0a84ff');
    }
  });

  it('keeps toolbar controls deterministic instead of painting active pills', () => {
    // Check the actual active control. The old pattern crossed into an unrelated backdrop.
    expectScoped('body.manuscript-light .ms-writing-leaf .view-actions > :is(.ms-sheet-find-toggle, .ms-dashboard-toggle).is-active', 'background', 'radial-gradient(circle closest-side at 50% 50%, var(--ms-ulysses-blue-selection, #007aff) 0 97%, rgba(0, 0, 0, 0) 100%)');
    expectScoped('body.manuscript-light .ms-writing-leaf .view-actions > :is(.ms-sheet-find-toggle, .ms-dashboard-toggle).is-active', 'border-radius', '50%');
    expect(finalStyles).toContain('back/forward is the only paired');
  });

  it('collapses a malformed imported Markdown boundary into one URL', () => {
    expect(extractExternalLinks([
      'https://www.youtube.com/watch?v=abc](',
      'https://youtube.com/watch?v=abc',
    ].join('\n'))).toEqual(['https://youtube.com/watch?v=abc']);
  });
});
