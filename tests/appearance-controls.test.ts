import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { MockElement } from 'obsidian';
import { parseStylesheet } from '../scripts/css-cascade.mjs';
import { APPEARANCE_COLORS } from '../src/modals/folder-appearance-modal';
import { appearanceTint, mountColorPalette } from '../src/modals/appearance-controls';

afterEach(() => vi.restoreAllMocks());

it('uses the same palette in both layouts and keeps automatic separate from a custom tint', () => {
  const create = MockElement.prototype.createEl;
  vi.spyOn(MockElement.prototype, 'createEl').mockImplementation(function (this: MockElement, tag, options) {
    const el = create.call(this, tag, options);
    Object.assign(el.style, { setProperty(key: string, value: string) { el.style[key] = value; } });
    return el;
  });
  for (const layout of ['compact', 'desktop'] as const) {
    const host = new MockElement();
    const choose = vi.fn();
    mountColorPalette(host as unknown as HTMLElement, APPEARANCE_COLORS, (_, english) => english, '#ff3b30', layout, choose);
    const buttons = host.children[0]!.children;
    expect(buttons.map(b => [b.attributes.get('aria-label'), b.style['--ms-swatch']]))
      .toEqual(APPEARANCE_COLORS.map(c => [c.englishLabel, c.value ?? 'transparent']));
    expect(buttons.filter(b => b.hasClass('is-selected'))).toEqual([buttons[1]]);
    buttons[0]!.trigger('click');
    expect(choose).toHaveBeenCalledExactlyOnceWith(null);
    if (layout === 'desktop') {
      expect(host.children[0]!.children[0]).toBe(buttons[0]);
      expect(buttons.filter(b => b.hasClass('is-selected'))).toEqual([buttons[0]]);
    }
  }
  expect(appearanceTint(null, '#123456')).toBe('#123456');
  expect(appearanceTint('#ff3b30', '#123456')).toBe('#ff3b30');
  expect(appearanceTint(null)).toBe('var(--text-normal)');
});

it('keeps the compact appearance rules together and phone sizing local to the picker', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const start = css.indexOf('/* AppearanceBand |');
  const end = css.indexOf('/* End AppearanceBand */');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const outside = parseStylesheet(css.slice(0, start) + css.slice(end)).rules;
  expect(outside.filter(rule => rule.selector.includes('.ms-appearance-band'))).toEqual([]);
  const rules = parseStylesheet(css.slice(start, end)).rules;
  const sizing = rules.filter(rule => rule.declarations.some(d => d.property === '--ms-appearance-target'));
  expect(sizing.map(rule => rule.selector)).toEqual(['body.is-phone .modal .ms-create-with-appearance']);
  const targets = rules.find(rule => rule.selector.includes('button.ms-color-swatch')
    && rule.selector.includes('.ms-icon-choice'));
  for (const prop of ['width', 'height', 'min-width', 'min-height']) {
    expect(targets?.declarations.find(d => d.property === prop)?.value).toBe('var(--ms-appearance-target)');
  }
});
