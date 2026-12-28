import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { componentSelector } from './scoped-styles';
import { parseStylesheet, splitSelectorList } from '../scripts/css-cascade.mjs';

const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const { rules } = parseStylesheet(styles);
const hover = rules.filter(rule => rule.declarations.some(
  d => d.property === '--ms-toolbar-hover' || d.value.includes('var(--ms-toolbar-hover)') ||
    (d.property === '--ms-toolbar-face' && rule.selector.includes('.mod-macos')),
));

describe('Mac toolbar pointer feedback', () => {
  it('limits tinting to usable Mac controls and keeps their other states independent', () => {
    expect(hover).toHaveLength(6);
    for (const { context, selector, declarations } of hover) {
      expect(context).toEqual(['@media (hover: hover) and (pointer: fine)']);
      for (const part of splitSelectorList(selector)) {
        expect(componentSelector(part)).toMatch(/^body\.mod-macos\.manuscript-light(?:\.theme-dark)?:not\(\.is-mobile\)/);
        if (declarations.every(d => d.property === '--ms-toolbar-hover')) continue;
        expect(part).toContain(':enabled:hover');
        for (const state of [':active', ':focus-visible', '.is-disabled', '.is-active', '[aria-disabled=true]', '[aria-pressed=true]']) {
          expect(part.slice(part.lastIndexOf(':not('))).toContain(state);
        }
      }
    }
  });

  it('tints only the glass on round buttons and one command per capsule', () => {
    const round = hover.find(r => r.selector.includes('.ms-dashboard-toolbar'));
    for (const token of ['.ms-sheet-list-toolbar', '.ms-quick-search-button', '.ms-sheet-export-toggle',
      '.ms-hide-interface-toggle', '.ms-dashboard-toggle', '.ms-dashboard-close']) {
      expect(round.selector).toContain(token);
    }
    const [face, key] = splitSelectorList(round.selector);
    expect(face).toMatch(/::before$/);
    expect(key).toContain('.ms-format-bar > button');
    expect(round.declarations).toContainEqual(expect.objectContaining({property: 'background', value: 'linear-gradient(var(--ms-toolbar-hover) 0 0), var(--ms-toolbar-face)', important: false}));
    const history = hover.find(r => r.selector.includes('.ms-visit-nav > button'));
    expect(history.selector).toMatch(/::before$/);
    expect(history.declarations).toContainEqual(expect.objectContaining({property: 'pointer-events', value: 'none'}));
    const format = hover.find(r => r.selector.includes('.ms-format-bar > button'));
    expect(format.declarations).toContainEqual(expect.objectContaining({
      property: '--ms-toolbar-face', value: 'transparent',
    }));
  });
});
