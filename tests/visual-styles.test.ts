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
    property: 'transition', important: false,
    value: 'var(--ms-toolbar-motion, background-color 120ms ease, color 120ms ease, transform 80ms ease)',
  }]);
});

it('removes the extra phone goal and keyword background without flattening other forms', () => {
  const rules = parseStylesheet(generated).rules.filter(rule => rule.selector.includes('.ms-standalone-input > .setting-item'));
  expect(rules).toHaveLength(1);
  expect(rules[0].selector).toMatch(/^body\.is-phone .*\.ms-single-field\.ms-standalone-input > \.setting-item/);
  expect(rules[0].declarations).toContainEqual(expect.objectContaining({
    property: 'background', value: 'transparent', important: false,
  }));
});

it('shares a single opaque startup background and keeps both lock colors', () => {
  const rules = parseStylesheet(generated).rules;
  const preview = rules.find(r => r.selector === 'body.ms-private-preview[inert]');
  const dark = rules.find(r => r.selector === 'body.theme-dark.ms-private-preview[inert]');
  expect(preview?.declarations).toMatchObject([{
    property: '--ms-private-preview-bg', value: '#e5e3e4', important: false,
  }, {
    property: 'margin', value: '0', important: false,
  }, {
    property: 'min-height', value: '100vh', important: false,
  }, {
    property: 'background', value: 'var(--ms-private-preview-bg)', important: false,
  }, {
    property: 'box-shadow', value: 'inset 0 0 0 100vmax var(--ms-private-preview-bg)', important: false,
  }]);
  const cover = rules.find(r => r.selector.includes('body.ms-private-preview[inert] > :is(.app-container, .titlebar)'));
  expect(cover?.selector).toContain('.ms-private-modal-covered');
  expect(cover?.declarations).toMatchObject([{property: 'display', value: 'none', important: true}]);
  expect(dark?.declarations).toMatchObject([{
    property: '--ms-private-preview-bg', value: '#242426', important: false,
  }]);
});

it('keeps the swipe return animation when the host suspends button transitions', () => {
  const motion = parseStylesheet(generated).rules.filter(r => r.declarations.some(
    d => d.property === 'animation' && d.value.includes('ms-reveal-row')));
  expect(motion).toHaveLength(1);
  expect(motion[0].context).toEqual(['@media (prefers-reduced-motion: no-preference)']);
  expect(motion[0].selector).toContain('.ms-sheet-list');
  expect(motion[0].selector).toContain('.ms-groups');
  expect(motion[0].declarations).toMatchObject([{
    property: 'animation', value: 'var(--ms-swipe-settle, ms-reveal-row) 180ms cubic-bezier(.18,.85,.25,1)', important: false,
  }]);
  for (const action of ['reveal', 'return']) {
    expect(generated).toContain('@keyframes ms-' + action + '-row { from { transform: translate3d(var(--ms-swipe-start),0,0); } }');
  }
});

it('shares dark version picker colors only between phones and Mac desktops', () => {
  const modes = ':is(.ms-version-modes,.ms-pair-modes)';
  const shared = (suffix: string) => ['body.is-phone.theme-dark', 'body.mod-macos.theme-dark:not(.is-mobile)']
    .map(host => host + ' .modal.ms-version-browser ' + suffix).join(', ');
  const rules = parseStylesheet(generated).rules;
  expect(rules.find(r => r.selector === shared(modes))?.declarations).toMatchObject([
    { property: 'background', value: '#202022', important: false },
  ]);
  const active = shared('.ms-version-panel ' + modes + ' > button[aria-pressed=true]');
  expect(rules.find(r => r.selector === active)?.declarations).toMatchObject([
    { property: 'background', value: '#6e6e73', important: false },
    { property: 'color', value: '#fff', important: false },
  ]);
});
