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
