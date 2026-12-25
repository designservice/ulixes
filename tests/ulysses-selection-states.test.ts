import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Ulysses moves the strong blue to whichever pane the user last acted in:
 *
 *   source list focused -> navigator row blue/white, sheet row quiet
 *   sheet list focused  -> sheet row blue/white, navigator row bold ink
 *   editor focused      -> sheet row quiet grey/ink, navigator row bold ink
 *
 * Every one of those colours must come from a single block. The bug this guards
 * against is not a missing rule but two rules splitting one state between them,
 * which is how the list rendered a blue fill with black text and the navigator
 * rendered blue text on a blue fill.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const styles = readFileSync(path.join(root, 'styles.css'), 'utf8');
const contract = styles.slice(styles.lastIndexOf('/* Ulysses selection contract.'));

function ruleFor(selectorFragment: string): string {
  const at = contract.indexOf(selectorFragment);
  expect(at, `no rule for ${selectorFragment}`).toBeGreaterThan(-1);
  return contract.slice(at, contract.indexOf('}', at));
}

describe('Ulysses selection states', () => {
  it('gives the focused pane the blue fill with white text', () => {
    const navigator = ruleFor('body.manuscript-light.ms-focus-zone-library');
    expect(navigator).toContain('color: #fff !important');
    expect(navigator).toContain('background: var(--ms-ulysses-blue-selection) !important');

    const list = ruleFor('body.manuscript-light.ms-focus-zone-sheet-list');
    expect(list).toContain('color: #fff !important');
    expect(list).toContain('background: var(--ms-ulysses-blue-selection) !important');
  });

  it('gives the unfocused panes the same quiet fill', () => {
    const navigator = ruleFor('body.manuscript-light:not(.ms-focus-zone-library)');
    expect(navigator).toContain('color: var(--ms-ink, #1c1c1e) !important');
    expect(navigator).toContain('background: var(--ms-ulysses-soft-selection) !important');

    const list = ruleFor('body.manuscript-light:not(.ms-focus-zone-sheet-list)');
    expect(list).toContain('color: var(--ms-ink, #1c1c1e) !important');
    expect(list).toContain('background: var(--ms-ulysses-soft-selection) !important');
  });

  it('never lets the selected row itself inherit its own text colour', () => {
    // Putting the row in the inherit list cancels the colour set for its state,
    // which is exactly how the fill and the text came from different rules.
    const inherit = contract.slice(contract.indexOf('.ms-sheet-row.is-active :is('));
    const selector = inherit.slice(0, inherit.indexOf('{'));
    expect(selector).not.toMatch(/\.ms-sheet-row\.is-active\s*,/);
  });

  it('keeps navigator row geometry independent of selection', () => {
    // The inset is applied to every row, not only the active one: applying it on
    // selection made the row's content jump to the right when clicked.
    const geometry = ruleFor(':is(.ms-group-row, .ms-notes-project-row)');
    expect(geometry).toContain('margin-inline: 6px !important');
    expect(geometry).toContain('border-radius: 8px !important');
  });

  it('derives the keyword pill from the row colour rather than per-state rules', () => {
    const pill = ruleFor('.ms-sheet-keyword {');
    expect(pill).toContain('currentColor');
    expect(contract).not.toContain('.ms-sheet-row.is-active .ms-sheet-keyword');
  });
});
