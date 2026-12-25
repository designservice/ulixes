import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseStylesheet, splitSelectorList } from '../scripts/css-cascade.mjs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const rules = parseStylesheet(css).rules.map(rule => ({
  selectors: splitSelectorList(rule.selector),
  declarations: rule.declarations,
}));

// Check the exact phone selectors. Grouping only by the final class would mix
// the resting, keyboard and native drawer variants into the same state.
function values(selector: string, property: string) {
  return rules.filter(rule => rule.selectors.includes(selector))
    .flatMap(rule => rule.declarations)
    .filter(declaration => declaration.property === property)
    .map(declaration => declaration.value);
}

const library = 'body.is-phone .manuscript-studio-library';
const bar = library + ' .ms-phone-bottom-bar';
const editor = 'body.is-phone .ms-writing-leaf .ms-phone-editor-bar';

describe('phone dock', () => {
  it('keeps the input shorter than the shared search and editor targets', () => {
    expect(values('body.is-phone', '--ms-dock-target')).toEqual(['48px']);
    expect(values('body.is-phone', '--ms-dock-input')).toEqual(['44px']);
    expect(values(bar + ' .ms-phone-bar-search', 'height')).toEqual(['var(--ms-dock-target)']);
    expect(values(editor + ' .ms-phone-bar-capsule', 'height')).toEqual(['var(--ms-dock-target)']);
    expect(values(library + ' .ms-phone-bar-search-input', 'height')).toEqual(['var(--ms-dock-input)']);
  });

  it('leaves the space between buttons free for touches on the content', () => {
    for (const container of [bar, editor]) {
      expect(values(container, 'pointer-events')).toEqual(['none']);
      expect(values(container + ' > *', 'pointer-events')).toEqual(['auto']);
    }
  });

  it('lifts search once and hides the editor dock during keyboard and find transitions', () => {
    expect(values(bar + '.is-searching', 'bottom')).toEqual(['var(--ms-search-lift, 0px)']);
    expect(values('body.is-phone.ms-phone-keyboard-open', '--ms-phone-dock-inset')).toEqual(['12px']);
    for (const state of ['.ms-writing-leaf.ms-find-open', '.ms-writing-leaf.ms-find-closing']) {
      expect(values('body.is-phone ' + state + ' .ms-phone-editor-bar', 'display')).toContain('none');
    }
    expect(values('body.is-phone.ms-phone-keyboard-open .ms-writing-leaf .ms-phone-editor-bar', 'display'))
      .toContain('none');
  });
});
