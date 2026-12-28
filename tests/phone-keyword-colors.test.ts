import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseStylesheet } from '../scripts/css-cascade.mjs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const rules = parseStylesheet(css).rules;

it('shares only the dark phone keyword surface while preserving selected, disabled and overflow states', () => {
  const pill = rules.find(rule => rule.selector.startsWith('body.is-phone.theme-dark :is(')
    && rule.selector.includes('.ms-sheet-keyword'));
  for (const selector of ['.ms-sheet-keywords .ms-sheet-keyword', '.ms-dashboard-keywords .ms-dashboard-keyword',
    '.ms-keyword-strip button.ms-keyword-chip', '.ms-keyword-suggestions button.ms-keyword-chip']) {
    expect(pill?.selector).toContain(selector);
  }
  expect(pill?.selector).toContain(':not(.is-active,.is-selected,:disabled,[aria-disabled=true],[aria-pressed=true])');
  expect(pill?.declarations).toMatchObject([
    { property: 'background-color', value: '#48484a', important: false },
    { property: 'color', value: '#f2f2f7', important: false },
    { property: 'border-radius', value: '999px', important: false },
  ]);
  const dots = rules.find(rule => rule.selector === '.ms-sheet-keywords .ms-keyword-dots');
  expect(dots?.declarations.find(d => d.property === 'background')?.value).toContain('radial-gradient(circle, currentColor');
});

it('brightens only the keyword textarea placeholder, leaving goal inputs alone', () => {
  const hint = rules.find(rule => rule.selector ===
    'body.is-phone.theme-dark .modal.ms-phone-form .ms-single-field.ms-standalone-input textarea::placeholder');
  expect(hint?.declarations).toMatchObject([
    { property: 'color', value: '#b6b6bc', important: false },
    { property: 'opacity', value: '1', important: false },
  ]);
});
