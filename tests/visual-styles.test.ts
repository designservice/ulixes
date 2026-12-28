import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { styleFiles, readStyles } from '../scripts/build-styles.mjs';
import { parseStylesheet, winningDeclaration } from '../scripts/css-cascade.mjs';

const root = fileURLToPath(new URL('../styles/', import.meta.url));
const generated = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

it('assembles each visual module once without importing external files at runtime', () => {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.css')).map(file => join(root, file));
  expect([...styleFiles].sort()).toEqual(files.sort());
  for (const file of styleFiles) {
    const css = readFileSync(file, 'utf8');
    expect(parseStylesheet(css).stats.balanced, file).toBe(true);
    expect(css, file).not.toMatch(/@import\b/);
  }
  expect(generated).toBe(readStyles());
});

it('keeps the two startup fragments whole, including after rebuilding', () => {
  const fragments = (css: string) => Array.from(css.matchAll(
    /\/\* ulixes:early-start \*\/[\s\S]*?\/\* ulixes:early-end \*\//g
  ), match => match[0]);
  const parts = styleFiles.flatMap((file: string) => fragments(readFileSync(file, 'utf8')));
  expect(parts).toHaveLength(2);
  expect(fragments(generated)).toEqual(parts);
});

it('keeps even a covered picker outside the usual modal container hidden', () => {
  const cover = winningDeclaration(generated, '.ms-private-modal-covered', 'display');
  expect(cover).toMatchObject({selector: '.ms-private-modal-covered', value: 'none', important: true});
});

it('keeps preview and nested embeds at the same spacing without overriding them globally', () => {
  const rules = parseStylesheet(generated).rules.filter(rule =>
    rule.selector.includes('.internal-embed') && rule.declarations.some(d => d.property === 'margin-block'));
  expect(rules.map(rule => rule.declarations.find(d => d.property === 'margin-block'))).toMatchObject([
    { value: '12px', important: false },
    { value: '12px', important: true },
  ]);
  expect(rules[0].selector).toContain('.markdown-preview-view');
  expect(rules[1].selector).toContain('.markdown-source-view.mod-cm6 .cm-content >');
});

it('isolates the phone dock timing from the reduced-motion editor override', () => {
  const rules = parseStylesheet(generated).rules;
  const editor = 'body.is-phone .ms-writing-leaf .ms-phone-editor-bar .clickable-icon';
  const dock = 'body.is-phone .manuscript-studio-library .ms-phone-bar-search';
  const timing = rules.flatMap(rule => rule.declarations
    .filter(d => d.property === '--ms-toolbar-motion')
    .map(d => [rule.selector, rule.context, d.value, d.important]));
  expect(timing).toEqual([
    [dock, [], 'background-color 120ms ease', false],
    [editor, ['@media (prefers-reduced-motion: reduce)'], 'none', false],
  ]);
  const common = rules.find(rule => rule.selector === editor + ', ' + dock);
  expect(common?.declarations).toMatchObject([{
    property: 'transition', important: true,
    value: 'var(--ms-toolbar-motion, background-color 120ms ease, color 120ms ease, transform 80ms ease)',
  }]);
});

it('removes the extra phone goal background without flattening other forms', () => {
  const rules = parseStylesheet(generated).rules.filter(rule => rule.selector.includes('.ms-goal-prompt'));
  expect(rules).toHaveLength(1);
  expect(rules[0].selector).toMatch(/^body\.is-phone .*\.ms-single-field\.ms-goal-prompt > \.setting-item/);
  expect(rules[0].declarations).toContainEqual(expect.objectContaining({
    property: 'background', value: 'transparent', important: false,
  }));
});
