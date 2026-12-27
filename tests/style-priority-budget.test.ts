import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { additions, priorities } from '../scripts/check-style-priorities.mjs';

const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const sample = '.card { color: red !important; }';
const key = priorities(sample)[0].signature;
const inventory = [[1, 1, 'color', 'theme', key]];

it('only permits reviewed exceptions in the shipped stylesheet', () => {
  expect(additions(read('styles.css'), JSON.parse(read('docs/priority-inventory.json')))).toEqual([]);
});

it('permits deleting a priority without spending it elsewhere', () => {
  expect(additions('.card { color: red; }', inventory)).toEqual([]);
  expect(additions(sample.replace('.card', '.other'), inventory)).toHaveLength(1);
  expect(additions(sample.replace('color', 'background'), inventory)).toHaveLength(1);
  expect(additions('@media print { ' + sample + ' }', inventory)).toHaveLength(1);
  expect(additions(sample + sample, inventory)).toHaveLength(1);
  expect(additions(sample, [[1, 1, 'color', 'removed', key]])).toHaveLength(1);
});

it('ignores comments, whitespace and value-only changes but catches missed syntax', () => {
  expect(additions('/* !important */\n' + sample.replace('red', 'blue'), inventory)).toEqual([]);
  expect(additions('.card { color: red !important }', inventory)).toEqual([]);
  expect(() => priorities('.card { color: red !important;')).toThrow(/unparsed/);
});
