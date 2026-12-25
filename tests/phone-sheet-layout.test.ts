import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseStylesheet, splitSelectorList } from '../scripts/css-cascade.mjs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const rules = parseStylesheet(css).rules.map(rule => ({
  selectors: splitSelectorList(rule.selector),
  declarations: rule.declarations,
}));
function values(selector: string, property: string) {
  return rules.filter(rule => rule.selectors.includes(selector))
    .flatMap(rule => rule.declarations)
    .filter(d => d.property === property)
    .map(d => d.value);
}

const library = 'body.is-phone .manuscript-studio-library';
const screen = library + ' .ms-phone-screen';
const inspector = 'body.is-phone .modal.ms-phone-inspector .ms-dashboard-panel';

describe('phone sheet list and Inspector', () => {
  it('allocates one fewer line of text when keywords are visible', () => {
    const previews = ':is(.ms-sheet-preview, .ms-sheet-body-preview)';
    const property = '-webkit-line-clamp';
    expect(values(screen + ' ' + previews, property)).toEqual(['3']);
    expect(values(screen + ' .ms-sheet-row[data-ms-keywords] ' + previews, property)).toEqual(['2']);
    expect(values(screen + ' .ms-sheet-row .ms-sheet-body-preview', property)).toEqual(['4']);
    expect(values(screen + ' .ms-sheet-row[data-ms-keywords] .ms-sheet-body-preview', property)).toEqual(['3']);
  });

  it('fits two unpadded actions within each gesture reveal distance', () => {
    // phone-library-actions reserves three 10px gaps around two actions.
    for (const [list, distance] of [['.ms-groups', 186], ['.ms-sheet-list', 130]] as const) {
      const action = library + ' ' + list + ' .ms-swipe-tray > button.ms-swipe-action';
      expect(values(action, 'padding')).toEqual(['0']);
      expect(values(action, 'width')).toEqual([((distance - 30) / 2) + 'px']);
    }
  });

  it('keeps flag controls filled and nested outline buttons within the row', () => {
    expect(values(inspector + ' .ms-inspector-flags > button', 'background')).toEqual(['var(--ms-block)']);
    const jump = inspector + ' :is(.ms-dashboard-outline,.ms-dashboard-links) > li > button';
    expect(values(jump, 'box-sizing')).toEqual(['border-box']);
    expect(values(jump, 'gap')).toEqual(['11px']);
    expect(values(jump, 'height')).toEqual(['44px']);
  });
});
